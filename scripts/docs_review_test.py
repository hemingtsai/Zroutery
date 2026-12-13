#!/usr/bin/env python3
"""Exercise the real docs-review CLI against disposable ledgers only."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from docs_ledger_lock import locked_ledger

SCRIPT = Path(__file__).with_name("docs_review.py").resolve()
REVIEW_SCRIPT = Path(__file__).with_name("docs_review.py").resolve()
VERIFIED_SCRIPT = Path(__file__).with_name("docs_verified.py").resolve()
if "--script" in sys.argv:
    position = sys.argv.index("--script")
    SCRIPT = Path(sys.argv[position + 1]).resolve()
    del sys.argv[position : position + 2]

REVIEWER = "writer-regression-reader"
NOTE = 'agent=fixture; model=stdlib; session=writer-test; literal=},]\\"雪'
SENTENCES = [
    'The first value is 32 (`src/sample.rs::value`), with braces { and }.',
    'The second value is 64 (`src/sample.rs::limit`), with commas , and ].',
    'The third value is 96 (`src/sample.rs::other`), with Unicode 雪 and \\.',
]


class ReviewWriterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="zr-review-writer-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / "docs").mkdir()
        self.ledger = self.root / "docs/verified.json"
        for doc in ("docs/a.md", "docs/b.md", "docs/雪.md"):
            (self.root / doc).write_bytes(("\n".join(SENTENCES) + "\n").encode("utf-8"))

    def shared_writer_root(self, name: str) -> Path:
        root = self.root / name
        docs = root / "docs"
        docs.mkdir(parents=True)
        (root / "src").mkdir()
        (docs / "docs.manifest.json").write_text(
            json.dumps({"docs": [{"path": "docs/guide.md"}]}), encoding="utf-8"
        )
        (docs / "guide.md").write_text("\n".join(SENTENCES) + "\n", encoding="utf-8")
        (root / "src/sample.rs").write_text(
            "pub fn value() -> u8 { 32 }\n"
            "pub fn limit() -> u8 { 64 }\n"
            "pub fn other() -> u8 { 96 }\n",
            encoding="utf-8",
        )
        (docs / "verified.json").write_text('{"docs/guide.md":{}}\n', encoding="utf-8")
        return root

    def verified_cli(self, root: Path, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, "-B", str(VERIFIED_SCRIPT), "--root", str(root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )

    def run_interleaving(
        self, root: Path, primary: str, secondary: list[str]
    ) -> tuple[subprocess.CompletedProcess, dict]:
        scheduler = (
            "import json,runpy,subprocess,sys\n"
            "from pathlib import Path\n"
            "script=Path(sys.argv[1]).resolve(); root=Path(sys.argv[2]); "
            "primary=sys.argv[3]; secondary=json.loads(sys.argv[4]); events=Path(sys.argv[5])\n"
            "lock_script=script.with_name('docs_ledger_lock.py')\n"
            "lines=lock_script.read_text(encoding='utf-8').splitlines()\n"
            "hook_line=next(i for i,line in enumerate(lines,1) if line.strip()=='_commit_ledger(self.path, content)')\n"
            "fired=False; result=None; before=None; after=None\n"
            "def trace(frame,event,arg):\n"
            " global fired,result,before,after\n"
            " if event=='line' and not fired and frame.f_lineno==hook_line and Path(frame.f_code.co_filename).resolve()==lock_script:\n"
            "  fired=True; before=(root/'docs/verified.json').read_bytes().hex()\n"
            "  result=subprocess.run(secondary,capture_output=True,text=True,encoding='utf-8')\n"
            "  after=(root/'docs/verified.json').read_bytes().hex()\n"
            " return trace\n"
            "if primary=='record':\n"
            " sys.argv=[str(script),'--root',str(root),'--record','scheduler-reader','--note',"
            "'agent=fixture; model=stdlib; session=rw1-protocol; approval=none','--doc','docs/guide.md']\n"
            "else:\n"
            " sys.argv=[str(script),'--root',str(root),'--write']\n"
            "code=1\n"
            "sys.settrace(trace)\n"
            "try:\n"
            " runpy.run_path(str(script),run_name='__main__'); code=0\n"
            "except SystemExit as error:\n"
            " code=error.code if isinstance(error.code,int) else 1\n"
            "finally:\n"
            " sys.settrace(None)\n"
            "events.write_text(json.dumps({'hook_fired':fired,'primary':primary,'hook_line':hook_line,"
            "'hook_source':lines[hook_line-1],'before_secondary_hex':before,'after_secondary_hex':after,'secondary':"
            "None if result is None else {'argv':secondary,'exit':result.returncode,'stdout':result.stdout,'stderr':result.stderr}},indent=2)+'\\n',encoding='utf-8')\n"
            "if not fired: sys.exit(91)\n"
            "sys.exit(code)\n"
        )
        events = self.root / f"{root.name}-{primary}-interleaving.json"
        if primary == "record":
            script = REVIEW_SCRIPT
        else:
            script = VERIFIED_SCRIPT
        result = subprocess.run(
            [sys.executable, "-B", "-c", scheduler, str(script), str(root), primary, json.dumps(secondary), str(events)],
            cwd=Path(__file__).resolve().parents[1],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        return result, json.loads(events.read_text(encoding="utf-8")) if events.exists() else {}

    def cli(self, *args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--root", str(self.root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
        )

    def record(self, *docs: str, note: str = NOTE) -> subprocess.CompletedProcess:
        args = ["--record", REVIEWER, "--note", note]
        for doc in docs:
            args.extend(["--doc", doc])
        return self.cli(*args)

    def samples(self, doc: str) -> list[str]:
        return sorted(SENTENCES, key=lambda sentence: hashlib.sha256(f"{doc}\n{sentence}".encode()).hexdigest())

    def metadata(self, doc: str) -> dict:
        return {
            "reviewed_by": REVIEWER,
            "reviewed_at": dt.date.today().isoformat(),
            "reviewed_note": NOTE,
            "reviewed_sha": "sha256:" + hashlib.sha256((self.root / doc).read_bytes()).hexdigest(),
            "sample": self.samples(doc),
        }

    def raw_entry(self, doc: str, newline: bytes = b"\r\n") -> bytes:
        # Deliberately mixed whitespace, escaped key, Unicode and nested JSON.
        # Expected bytes are assembled independently of the production locator.
        values = self.metadata(doc)
        sample_raw = ("[ " + " ,  ".join(json.dumps(s, ensure_ascii=False) for s in values["sample"]) + " ]").encode()
        return (
            b'{ "sources" : { "src/\\u96ea.rs" : "sha256:}\\\",[\\\\" },'
            + newline
            + b' "commands" : [ "python3 -B \\\"},]\\\"", "literal \\u96ea" ],'
            + newline
            + b' "note" : '
            + json.dumps("preserve " + doc).encode()
            + b', "reviewed_commit" : "abc123", "verified_at" : "2026-12-05",'
            + newline
            + b' "reviewed_\\u0062y" : "old-reader", "reviewed_at" : "2000-01-01",'
            + newline
            + b' "reviewed_note" : "old-note", "reviewed_sha" : "sha256:old", "sample" : '
            + sample_raw
            + b" }"
        )

    def expected_entry(self, raw: bytes, doc: str) -> bytes:
        values = self.metadata(doc)
        for key, old in (
            ("reviewed_by", b'"old-reader"'),
            ("reviewed_at", b'"2000-01-01"'),
            ("reviewed_note", b'"old-note"'),
            ("reviewed_sha", b'"sha256:old"'),
        ):
            self.assertEqual(raw.count(old), 1)
            raw = raw.replace(old, json.dumps(values[key]).encode(), 1)
        return raw

    def test_single_doc_preserves_every_other_byte_and_equal_sample(self) -> None:
        for newline in (b"\n", b"\r\n", b"\r"):
            with self.subTest(newline=newline):
                a = self.raw_entry("docs/a.md", newline)
                b = self.raw_entry("docs/b.md", newline)
                before = b' { "docs/a.md" : ' + a + b', \t"docs/b.md":' + b + b" }" + newline
                self.ledger.write_bytes(before)
                result = self.record("docs/a.md")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.ledger.read_bytes(), before.replace(a, self.expected_entry(a, "docs/a.md"), 1))

    def test_multiple_docs_unicode_escaped_keys_and_duplicate_selection(self) -> None:
        a, b, snow = (self.raw_entry(doc) for doc in ("docs/a.md", "docs/b.md", "docs/雪.md"))
        before = b'{"docs/a.md":' + a + b',"docs/b.md":' + b + b',"docs/\\u96ea.md":' + snow + b"}\r\n"
        self.ledger.write_bytes(before)
        result = self.record("docs/雪.md", "docs/a.md", "docs/雪.md")
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = before.replace(a, self.expected_entry(a, "docs/a.md"), 1)
        expected = expected.replace(snow, self.expected_entry(snow, "docs/雪.md"), 1)
        self.assertEqual(self.ledger.read_bytes(), expected)
        self.assertIn("3 document(s)", result.stdout)

    def test_equal_metadata_is_a_byte_for_byte_noop(self) -> None:
        entry = self.expected_entry(self.raw_entry("docs/a.md"), "docs/a.md")
        before = b'{ "docs/a.md" : ' + entry + b" }\r\n"
        self.ledger.write_bytes(before)
        self.assertEqual(self.record("docs/a.md").returncode, 0)
        self.assertEqual(self.ledger.read_bytes(), before)

    def test_equal_metadata_does_not_open_the_ledger_for_writing(self) -> None:
        entry = self.expected_entry(self.raw_entry("docs/a.md"), "docs/a.md")
        before = b'{ "docs/a.md" : ' + entry + b" }\r\n"
        self.ledger.write_bytes(before)
        code = (
            "import importlib.util,pathlib,sys; from unittest.mock import patch; "
            "s=importlib.util.spec_from_file_location('review',sys.argv[1]); "
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            "guard=patch.object(pathlib.Path,'write_bytes',side_effect=AssertionError('unexpected write')); "
            "guard.start(); "
            "sys.exit(m.record(pathlib.Path(sys.argv[2]),sys.argv[3],['docs/a.md'],sys.argv[4]))"
        )
        before_mtime = self.ledger.stat().st_mtime_ns
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, str(SCRIPT), str(self.root), REVIEWER, NOTE],
            capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.ledger.read_bytes(), before)
        self.assertEqual(self.ledger.stat().st_mtime_ns, before_mtime)

    def test_ledger_change_during_preparation_is_preserved_and_refused(self) -> None:
        before = b'{"docs/a.md":{}}\r\n'
        changed = b'{"docs/a.md":{"note":"another writer"}}\r\n'
        self.ledger.write_bytes(before)
        # Inject a deterministic change after real sampling, not a timing race.
        # The only writer exercised for review metadata is the official record.
        code = (
            "import importlib.util,pathlib,sys\n"
            "from unittest.mock import patch\n"
            "s=importlib.util.spec_from_file_location('review',sys.argv[1])\n"
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\n"
            "root=pathlib.Path(sys.argv[2]); original_sample=m.sample\n"
            "def sample_with_change(root,doc):\n"
            "    value=original_sample(root,doc)\n"
            "    (root/'docs/verified.json').write_bytes(bytes.fromhex(sys.argv[5]))\n"
            "    return value\n"
            "with patch.object(m,'sample',sample_with_change):\n"
            "    sys.exit(m.record(root,sys.argv[3],['docs/a.md'],sys.argv[4]))\n"
        )
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, str(SCRIPT), str(self.root), REVIEWER, NOTE, changed.hex()],
            capture_output=True,
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(b"ledger changed while preparing review", result.stderr)
        self.assertEqual(self.ledger.read_bytes(), changed)

    def test_supported_review_writer_excludes_refresh_for_entire_transaction(self) -> None:
        root = self.shared_writer_root("review-then-refresh")
        ledger = root / "docs/verified.json"
        secondary = [sys.executable, "-B", str(VERIFIED_SCRIPT), "--root", str(root), "--write"]
        result, trace = self.run_interleaving(root, "record", secondary)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(trace["hook_fired"], trace)
        self.assertEqual(trace["secondary"]["exit"], 1, trace)
        self.assertIn("ledger is busy", trace["secondary"]["stderr"])
        self.assertEqual(trace["before_secondary_hex"], trace["after_secondary_hex"])
        data = json.loads(ledger.read_bytes())
        self.assertEqual(data["docs/guide.md"]["reviewed_by"], "scheduler-reader")
        self.assertNotIn("sources", data["docs/guide.md"])
        followup = self.verified_cli(root, "--write")
        self.assertEqual(followup.returncode, 0, followup.stderr)
        final = json.loads(ledger.read_bytes())["docs/guide.md"]
        self.assertEqual(final["reviewed_by"], "scheduler-reader")
        self.assertEqual(final["sources"]["src/sample.rs"],
                         "sha256:" + hashlib.sha256((root / "src/sample.rs").read_bytes().replace(b"\r\n", b"\n")).hexdigest())

    def test_supported_refresh_writer_excludes_review_and_commits_both_freshly(self) -> None:
        root = self.shared_writer_root("refresh-then-review")
        ledger = root / "docs/verified.json"
        secondary = [
            sys.executable, "-B", str(REVIEW_SCRIPT), "--root", str(root),
            "--record", "refresh-scheduler-reader", "--note",
            "agent=fixture; model=stdlib; session=rw1-protocol; approval=none",
            "--doc", "docs/guide.md",
        ]
        result, trace = self.run_interleaving(root, "write", secondary)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(trace["hook_fired"], trace)
        self.assertEqual(trace["secondary"]["exit"], 1, trace)
        self.assertIn("ledger is busy", trace["secondary"]["stderr"])
        self.assertEqual(trace["before_secondary_hex"], trace["after_secondary_hex"])
        refreshed = json.loads(ledger.read_bytes())
        self.assertIn("sources", refreshed["docs/guide.md"])
        self.assertNotIn("reviewed_by", refreshed["docs/guide.md"])
        followup = self.verified_cli(root, "--write")
        self.assertEqual(followup.returncode, 0, followup.stderr)
        rerecorded = self.cli("--root", str(root), "--record", "refresh-scheduler-reader", "--note",
                              "agent=fixture; model=stdlib; session=rw1-protocol; approval=none", "--doc", "docs/guide.md")
        self.assertEqual(rerecorded.returncode, 0, rerecorded.stderr)
        final = json.loads(ledger.read_bytes())["docs/guide.md"]
        self.assertEqual(final["reviewed_by"], "refresh-scheduler-reader")
        self.assertEqual(final["sources"]["src/sample.rs"], refreshed["docs/guide.md"]["sources"]["src/sample.rs"])

    def test_supported_record_writer_excludes_record_after_final_compare(self) -> None:
        root = self.shared_writer_root("review-then-review")
        ledger = root / "docs/verified.json"
        (root / "docs/other.md").write_text("\n".join(SENTENCES) + "\n", encoding="utf-8")
        ledger.write_bytes(b'{"docs/guide.md":{},"docs/other.md":{"note":"preserve"}}\r\n')
        secondary = [sys.executable, "-B", str(REVIEW_SCRIPT), "--root", str(root),
                     "--record", "second-scheduler-reader", "--note", NOTE, "--doc", "docs/other.md"]
        result, trace = self.run_interleaving(root, "record", secondary)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(trace["hook_fired"], trace)
        self.assertEqual(trace["secondary"]["exit"], 1, trace)
        self.assertIn("ledger is busy", trace["secondary"]["stderr"])
        self.assertEqual(trace["before_secondary_hex"], trace["after_secondary_hex"])
        self.assertEqual(json.loads(ledger.read_bytes())["docs/guide.md"]["reviewed_by"], "scheduler-reader")
        followup = subprocess.run(secondary, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(followup.returncode, 0, followup.stderr)
        data = json.loads(ledger.read_bytes())
        self.assertEqual(data["docs/guide.md"]["reviewed_by"], "scheduler-reader")
        self.assertEqual(data["docs/other.md"]["reviewed_by"], "second-scheduler-reader")
        self.assertEqual(data["docs/other.md"]["note"], "preserve")

    def test_busy_rejection_keeps_ledger_and_no_lock_artifacts(self) -> None:
        root = self.shared_writer_root("busy-refusal")
        ledger = root / "docs/verified.json"
        before = ledger.read_bytes()
        with locked_ledger(ledger):
            result = self.cli("--root", str(root), "--record", REVIEWER, "--note", NOTE, "--doc", "docs/guide.md")
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertIn("ledger is busy", result.stderr)
        self.assertEqual(ledger.read_bytes(), before)
        self.assertEqual(sorted(p.name for p in (root / "docs").iterdir()), ["docs.manifest.json", "guide.md", "verified.json"])

    def test_canonical_path_aliases_share_the_same_lock(self) -> None:
        root = self.shared_writer_root("path-aliases")
        ledger = root / "docs/verified.json"
        aliases = [str(root / "docs/.."), os.path.relpath(root, self.root)]
        if os.name == "nt":
            aliases.append(str(root).swapcase())
        before = ledger.read_bytes()
        with locked_ledger(ledger):
            for alias in aliases:
                with self.subTest(alias=alias):
                    result = subprocess.run(
                        [sys.executable, "-B", str(VERIFIED_SCRIPT), "--root", alias, "--write"],
                        cwd=self.root, capture_output=True, text=True, encoding="utf-8",
                    )
                    self.assertEqual(result.returncode, 1, result.stderr)
                    self.assertIn("ledger is busy", result.stderr)
                    self.assertEqual(ledger.read_bytes(), before)
        self.assertEqual(self.verified_cli(root, "--write").returncode, 0)

    def test_nested_transaction_is_busy_and_inactive_session_is_refused(self) -> None:
        from docs_ledger_lock import LedgerBusyError, LedgerLockError
        with locked_ledger(self.ledger) as session:
            with self.assertRaises(LedgerBusyError):
                with locked_ledger(self.ledger):
                    self.fail("nested transaction acquired")
        with self.assertRaises(LedgerLockError):
            session.read_bytes()

    def test_interruption_during_local_registration_allows_same_process_reacquire(self) -> None:
        code = r'''
import json,os,pathlib,sys
sys.path.insert(0,sys.argv[1])
import docs_ledger_lock as m
ledger=pathlib.Path(sys.argv[2]); source=pathlib.Path(m.__file__).resolve()
lines=source.read_text(encoding='utf-8').splitlines()
registration=next(i for i,line in enumerate(lines,1) if line.strip() in ('_HELD.add(identity)','_HELD[identity] = owner'))
first_guard=next(i for i,line in enumerate(lines,1) if line.strip()=='with _HELD_GUARD:')
after=next(i for i in range(registration+1,len(lines)+1) if lines[i-1].strip())
identity=os.path.normcase(str(ledger.resolve())); observations=[]
for stage,target in [('before-guard',first_guard),('before-registration',registration),('after-registration',after)]:
 for error_type in (KeyboardInterrupt,RuntimeError,SystemExit):
  state={'fired':False,'entered':False,'caught':False}
  def trace(frame,event,arg):
   if not state['fired'] and event=='line' and frame.f_code.co_name=='locked_ledger' and pathlib.Path(frame.f_code.co_filename).resolve()==source and frame.f_lineno==target:
    state['fired']=True
    raise error_type('deterministic registration interruption')
   return trace
  sys.settrace(trace)
  try:
   with m.locked_ledger(ledger): state['entered']=True
  except BaseException as error:
   assert type(error) is error_type,type(error)
   state['caught']=True
  finally:
   sys.settrace(None)
  try:
   with m.locked_ledger(ledger): pass
   followup='acquired'
  except m.LedgerBusyError:
   followup='local-busy'
  row={'stage':stage,'error':error_type.__name__,'registration_line':registration,'interrupted_line':target,**state,'same_process_followup':followup,'held_identity_remains':identity in m._HELD}
  observations.append(row); print(json.dumps(row),flush=True)
  assert state['fired'] and state['caught'] and not state['entered'],row
  assert followup=='acquired' and identity not in m._HELD,row
  with m.locked_ledger(ledger): pass
  assert identity not in m._HELD
'''
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, str(SCRIPT.parent), str(self.ledger)], capture_output=True
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        observations = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual(len(observations), 9)
        self.assertTrue(all(row["same_process_followup"] == "acquired" for row in observations))

    def test_nested_busy_and_interrupted_attempt_preserve_current_owner_token(self) -> None:
        import docs_ledger_lock as module
        identity = os.path.normcase(str(self.ledger.resolve()))
        source = Path(module.__file__).resolve()
        lines = source.read_text(encoding="utf-8").splitlines()
        target = next(i for i, line in enumerate(lines, 1) if line.strip() == "if identity in _HELD:")
        with module.locked_ledger(self.ledger):
            owner = module._HELD[identity]
            for _ in range(2):
                with self.assertRaises(module.LedgerBusyError):
                    with module.locked_ledger(self.ledger):
                        self.fail("busy attempt entered")
                self.assertIs(module._HELD[identity], owner)
            fired = False

            def trace(frame, event, arg):
                nonlocal fired
                if (not fired and event == "line" and frame.f_code.co_name == "locked_ledger"
                        and Path(frame.f_code.co_filename).resolve() == source and frame.f_lineno == target):
                    fired = True
                    raise KeyboardInterrupt("interrupt nested attempt before registration")
                return trace

            sys.settrace(trace)
            try:
                with self.assertRaises(KeyboardInterrupt):
                    with module.locked_ledger(self.ledger):
                        self.fail("interrupted nested attempt entered")
            finally:
                sys.settrace(None)
            self.assertTrue(fired)
            self.assertIs(module._HELD[identity], owner)
            with self.assertRaises(module.LedgerBusyError):
                with module.locked_ledger(self.ledger):
                    self.fail("owner reservation was removed")
        self.assertNotIn(identity, module._HELD)
        with module.locked_ledger(self.ledger):
            pass

    def test_other_thread_busy_attempt_preserves_owner_and_later_acquires(self) -> None:
        import docs_ledger_lock as module
        import threading
        identity = os.path.normcase(str(self.ledger.resolve()))
        outcomes = []

        def attempt():
            try:
                with module.locked_ledger(self.ledger):
                    outcomes.append("acquired")
            except module.LedgerBusyError:
                outcomes.append("busy")
            except BaseException as error:
                outcomes.append(type(error).__name__)

        with module.locked_ledger(self.ledger):
            owner = module._HELD[identity]
            thread = threading.Thread(target=attempt)
            thread.start()
            thread.join(5)
            self.assertFalse(thread.is_alive(), "busy contender failed to finish within five seconds")
            self.assertEqual(outcomes, ["busy"])
            self.assertIs(module._HELD[identity], owner)
        thread = threading.Thread(target=attempt)
        thread.start()
        thread.join(5)
        self.assertFalse(thread.is_alive(), "later contender failed to finish within five seconds")
        self.assertEqual(outcomes, ["busy", "acquired"])
        self.assertNotIn(identity, module._HELD)

    def test_normal_process_exit_releases_the_lock(self) -> None:
        root = self.shared_writer_root("normal-process-exit")
        code = (
            "import pathlib,sys; sys.path.insert(0,sys.argv[1]); "
            "from docs_ledger_lock import locked_ledger; "
            "context=locked_ledger(pathlib.Path(sys.argv[2])); context.__enter__()"
        )
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, str(Path(__file__).resolve().parent), str(root / "docs/verified.json")],
            capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.verified_cli(root, "--write").returncode, 0)

    def test_exception_releases_exclusion_and_atomic_commit_cleans_temporary(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "sentinel"):
            with locked_ledger(self.ledger):
                raise RuntimeError("sentinel")
        with locked_ledger(self.ledger):
            pass

        before = b"{\"docs/a.md\": {}}\r\n"
        self.ledger.write_bytes(before)
        self.assertTrue(locked_ledger)
        original = os.fsync

        def fail_file_fsync(fd: int) -> None:
            if os.fstat(fd).st_mode & 0o170000 == 0o100000:
                raise OSError("injected temporary-file fsync failure")
            original(fd)

        with mock.patch("docs_ledger_lock.os.fsync", side_effect=fail_file_fsync):
            with locked_ledger(self.ledger) as ledger:
                ledger.read_bytes()
                with self.assertRaisesRegex(OSError, "injected temporary-file"):
                    ledger.commit_bytes(b"{\"docs/a.md\": {\"note\": \"new\"}}\n")
        self.assertEqual(self.ledger.read_bytes(), before)
        self.assertEqual(list(self.ledger.parent.glob(f".{self.ledger.name}.*.tmp")), [])
        with locked_ledger(self.ledger) as ledger:
            ledger.read_bytes()
            ledger.commit_bytes(b"{\"docs/a.md\": {\"note\": \"committed\"}}\n")
        self.assertEqual(json.loads(self.ledger.read_bytes())["docs/a.md"]["note"], "committed")

    def test_forked_supported_writer_lock_is_released_on_process_exit(self) -> None:
        root = self.shared_writer_root("process-exit-lock")
        ledger = root / "docs/verified.json"
        code = (
            "import os,pathlib,sys; sys.path.insert(0,sys.argv[1]); "
            "from docs_ledger_lock import locked_ledger; "
            "context=locked_ledger(pathlib.Path(sys.argv[2])); context.__enter__(); os._exit(23)"
        )
        crashed = subprocess.run(
            [sys.executable, "-B", "-c", code, str(Path(__file__).resolve().parent), str(ledger)],
            capture_output=True,
        )
        self.assertEqual(crashed.returncode, 23, crashed.stderr)
        result = self.verified_cli(root, "--write")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_missing_fields_append_without_reformatting_existing_content(self) -> None:
        for entry in (b"{}", b"{ \r\n }", b'{"sources" : {} , "commands" : [ ] \r\n}'):
            with self.subTest(entry=entry):
                self.ledger.write_bytes(b'{ "docs/a.md": ' + entry + b" }\r\n")
                result = self.record("docs/a.md")
                self.assertEqual(result.returncode, 0, result.stderr)
                after = self.ledger.read_bytes()
                self.assertEqual(json.loads(after)["docs/a.md"], {**json.loads(entry), **self.metadata("docs/a.md")})
                # Remove only the new member insertion; all old bytes must remain.
                start = after.index(b'"reviewed_by"')
                sample_start = after.index(b'"sample"', start)
                value_start = after.index(b":", sample_start) + 1
                while after[value_start : value_start + 1] in (b" ", b"\t", b"\r", b"\n"):
                    value_start += 1
                sample_text = after[value_start:].decode("utf-8")
                _, sample_end = json.JSONDecoder().raw_decode(sample_text)
                end = value_start + len(sample_text[:sample_end].encode("utf-8"))
                insertion_start = start - (2 if json.loads(entry) else 0)
                self.assertEqual(after[:insertion_start] + after[end:], b'{ "docs/a.md": ' + entry + b" }\r\n")

    def test_omitted_note_retains_existing_note(self) -> None:
        self.ledger.write_bytes(b'{"docs/a.md":' + self.raw_entry("docs/a.md") + b"}")
        # The Python API accepts note=None; CLI still requires a note. Exercise
        # the official function in a fresh interpreter, with no replacement writer.
        code = (
            "import importlib.util,sys,pathlib; "
            "s=importlib.util.spec_from_file_location('review',sys.argv[1]); "
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
            "sys.exit(m.record(pathlib.Path(sys.argv[2]),sys.argv[3],['docs/a.md']))"
        )
        result = subprocess.run([sys.executable, "-B", "-c", code, str(SCRIPT), str(self.root), REVIEWER], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.ledger.read_bytes())["docs/a.md"]["reviewed_note"], "old-note")

    def test_all_and_plan_check_content_and_sample_semantics(self) -> None:
        self.ledger.write_bytes(b'{"docs/a.md":{},"docs/b.md":{}}\n')
        result = self.cli("--record", REVIEWER, "--note", NOTE, "--all")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.cli("--check").returncode, 0)
        plan = self.cli("--plan")
        self.assertEqual(plan.returncode, 0, plan.stderr)
        self.assertEqual(json.loads(plan.stdout), {doc: self.samples(doc) for doc in ("docs/a.md", "docs/b.md")})
        (self.root / "docs/a.md").write_text("Changed content.\n", encoding="utf-8")
        checked = self.cli("--check")
        self.assertEqual(checked.returncode, 1)
        self.assertIn("document changed since its review", checked.stderr)
        self.assertIn("sample sentence is no longer", checked.stderr)

    def test_re_record_updates_changed_sample(self) -> None:
        self.ledger.write_bytes(b'{"docs/a.md":{}}')
        self.assertEqual(self.record("docs/a.md").returncode, 0)
        previous = json.loads(self.ledger.read_bytes())["docs/a.md"]["sample"]
        changed = ["A newly added value is 128 (`src/sample.rs::new_value`).", *SENTENCES[1:]]
        (self.root / "docs/a.md").write_bytes(("\n".join(changed) + "\n").encode())
        plan = json.loads(self.cli("--plan").stdout)["docs/a.md"]
        self.assertNotEqual(plan, previous)
        self.assertEqual(self.record("docs/a.md").returncode, 0)
        self.assertEqual(json.loads(self.ledger.read_bytes())["docs/a.md"]["sample"], plan)
        self.assertEqual(self.cli("--check").returncode, 0)

    def test_partial_metadata_and_last_member_replacement_with_append(self) -> None:
        before = b'{"docs/a.md":{"sources":{}, "reviewed_by" : "old-reader" \r\n}}'
        self.ledger.write_bytes(before)
        result = self.record("docs/a.md")
        self.assertEqual(result.returncode, 0, result.stderr)
        after = self.ledger.read_bytes()
        self.assertTrue(after.startswith(b'{"docs/a.md":{"sources":{}, "reviewed_by" : '))
        self.assertTrue(after.endswith(b" \r\n}}"))
        self.assertEqual(json.loads(after)["docs/a.md"], {"sources": {}, **self.metadata("docs/a.md")})

    def test_check_still_validates_review_date_and_sample_cardinality(self) -> None:
        self.ledger.write_bytes(json.dumps({"docs/a.md": self.metadata("docs/a.md")}).encode())
        self.assertEqual(self.cli("--check").returncode, 0)
        entry = self.metadata("docs/a.md")
        entry["reviewed_at"] = "not-a-date"
        entry["sample"] = SENTENCES[:2]
        self.ledger.write_bytes(json.dumps({"docs/a.md": entry}).encode())
        result = self.cli("--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("reviewed_at is not YYYY-MM-DD", result.stderr)
        self.assertIn("sample must contain 3-5 sentences", result.stderr)

    def test_unknown_doc_and_missing_document_do_not_partially_write(self) -> None:
        for args in (("docs/a.md", "docs/unknown.md"), ("docs/a.md", "docs/missing.md")):
            with self.subTest(args=args):
                before = b'{"docs/a.md":{},"docs/missing.md":{}}\r\n'
                self.ledger.write_bytes(before)
                result = self.record(*args)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.ledger.read_bytes(), before)

    def test_cli_requires_note_and_selection(self) -> None:
        before = b'{"docs/a.md":{}}\r\n'
        self.ledger.write_bytes(before)
        for args in (("--record", REVIEWER, "--doc", "docs/a.md"), ("--record", REVIEWER, "--note", NOTE)):
            with self.subTest(args=args):
                result = self.cli(*args)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(self.ledger.read_bytes(), before)

    def test_ambiguous_invalid_and_unknown_schema_fail_closed(self) -> None:
        cases = [
            b'{"docs/a.md":{},"docs/a.md":{}}',
            b'{"docs/a.md":{"reviewed_by":"a","reviewed_\\u0062y":"b"}}',
            b'{"docs/a.md":{"sources":{"x":"a","\\u0078":"b"}}}',
            b'{"docs/a.md":{},"docs/b.md":{"sources":{"x":"a","x":"b"}}}',
            b'{"docs/a.md":{},"docs/b.md":{"unknown":"future"}}',
            b'{"docs/a.md":{"future":{"nested":["},]",{"x":1}]}}}',
            b'{"docs/a.md":{"sources":[]}}',
            b'{"docs/a.md":{"sources":{"x":4}}}',
            b'{"docs/a.md":{"commands":"command"}}',
            b'{"docs/a.md":{"sample":[{}]}}',
            b'{"docs/a.md":{"reviewed_note":null}}',
            b'{"docs/a.md":{"verified_at":1}}',
            b'{"docs/a.md":{"note":NaN}}',
            b'{"docs/a.md":{"note":Infinity}}',
            b'{"docs/a.md":[]}',
            b'[]',
            b'{"docs/a.md":{},}',
            b'{"docs/a.md":{}} trailing',
            b'{"docs/a.md":{"note":"unterminated}}',
            b'{"docs/a.md":{"note":"\xff"}}',
            # Existing plan/check/record do not accept UTF-8 BOM. Refuse it
            # without normalizing or dropping the original bytes.
            b'\xef\xbb\xbf{"docs/a.md":{}}',
        ]
        for before in cases:
            with self.subTest(before=before):
                self.ledger.write_bytes(before)
                result = self.record("docs/a.md")
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertEqual(self.ledger.read_bytes(), before)

    def test_last_author_identity_is_still_rejected_by_check(self) -> None:
        repo = Path(__file__).resolve().parents[1]
        git_dir = subprocess.run(["git", "rev-parse", "--absolute-git-dir"], cwd=repo, capture_output=True, text=True)
        self.assertEqual(git_dir.returncode, 0, git_dir.stderr)
        last = subprocess.run(["git", "log", "-1", "--format=%an", "--", "AGENTS.md"], cwd=repo, capture_output=True, text=True)
        self.assertEqual(last.returncode, 0, last.stderr)
        self.assertTrue(last.stdout.strip())
        (self.root / "AGENTS.md").write_bytes(("\n".join(SENTENCES) + "\n").encode())
        self.ledger.write_bytes(b'{"AGENTS.md":{}}')
        env = {**os.environ, "GIT_DIR": git_dir.stdout.strip(), "GIT_WORK_TREE": str(self.root), "GIT_OPTIONAL_LOCKS": "0"}
        result = self.cli("--record", last.stdout.strip(), "--note", NOTE, "--doc", "AGENTS.md", env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        checked = self.cli("--check", env=env)
        self.assertEqual(checked.returncode, 1)
        self.assertIn("reviewed_by equals the last author", checked.stderr)


if __name__ == "__main__":
    unittest.main()
