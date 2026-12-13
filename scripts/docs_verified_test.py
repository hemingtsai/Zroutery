#!/usr/bin/env python3
"""Regression checks for refresh transactions on disposable ledgers."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("docs_verified.py").resolve()


class VerifiedWriterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="zr-verified-writer-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / "docs").mkdir()
        (self.root / "src").mkdir()
        (self.root / "src/sample.rs").write_bytes(b"pub fn value() -> u8 { 32 }\r\n")
        (self.root / "docs/guide.md").write_text("The value is 32 (`src/sample.rs::value`).\n", encoding="utf-8")
        (self.root / "docs/docs.manifest.json").write_text(
            json.dumps({"docs": [{"path": "docs/guide.md"}]}), encoding="utf-8"
        )
        self.ledger = self.root / "docs/verified.json"

    def cli(self) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--root", str(self.root), "--write"], capture_output=True
        )

    def test_noop_preserves_raw_bytes_mtime_and_creates_no_artifacts(self) -> None:
        digest = "sha256:" + hashlib.sha256((self.root / "src/sample.rs").read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        before = (' { "docs/guide.md" : {"sources" : {"src/sample.rs" : "' + digest + '"},\r\n'
                  ' "verified_at" : "' + dt.date.today().isoformat() + '", "note" : "\\u96ea" } }\r\n').encode()
        self.ledger.write_bytes(before)
        mtime = self.ledger.stat().st_mtime_ns
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.ledger.read_bytes(), before)
        self.assertEqual(self.ledger.stat().st_mtime_ns, mtime)
        self.assertEqual(sorted(p.name for p in self.ledger.parent.iterdir()), ["docs.manifest.json", "guide.md", "verified.json"])

    def test_refresh_retains_review_metadata_and_existing_refresh_rules(self) -> None:
        metadata = {"reviewed_by": "other-session", "reviewed_at": "2026-12-05", "reviewed_note": "keep",
                    "reviewed_sha": "sha256:covered", "sample": ["one", "two", "three"], "commands": ["keep"],
                    "note": "keep", "reviewed_commit": "abcdef"}
        self.ledger.write_text(json.dumps({"docs/guide.md": metadata, "removed.md": {"note": "drop"}}), encoding="utf-8")
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(self.ledger.read_bytes())
        self.assertEqual(list(data), ["docs/guide.md"])
        self.assertEqual({k: data["docs/guide.md"][k] for k in metadata}, metadata)
        self.assertEqual(data["docs/guide.md"]["verified_at"], dt.date.today().isoformat())
        self.assertEqual(set(data["docs/guide.md"]["sources"]), {"src/sample.rs"})

    def test_exception_before_commit_preserves_ledger_and_releases_lock(self) -> None:
        before = b'{"docs/guide.md":{}}\r\n'
        self.ledger.write_bytes(before)
        (self.root / "docs/docs.manifest.json").write_bytes(b"invalid manifest")
        failed = self.cli()
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertIn(b"cannot safely update ledger", failed.stderr)
        self.assertEqual(self.ledger.read_bytes(), before)
        (self.root / "docs/docs.manifest.json").write_text(
            json.dumps({"docs": [{"path": "docs/guide.md"}]}), encoding="utf-8"
        )
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_missing_ledger_creation_and_bad_json_refusal(self) -> None:
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("sources", json.loads(self.ledger.read_bytes())["docs/guide.md"])
        before = b'{"docs/guide.md":{},}\r\n'
        self.ledger.write_bytes(before)
        result = self.cli()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(self.ledger.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
