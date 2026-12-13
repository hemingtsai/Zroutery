#!/usr/bin/env python3
"""Focused stdlib tests; no Rust/UI/browser processes or installed libraries."""

from __future__ import annotations

import copy
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from datetime import date
from unittest.mock import patch

import godfile_report as report


class MetricsTest(unittest.TestCase):
    def test_rust_test_items_and_literals(self):
        text = '''// header
pub fn run() {
    let raw = r##" } fn fake() { /* test */ "##;
    let c = '}';
}
#[cfg(test)]
mod tests {
    #[test]
    fn works() { assert!(true); }
}
pub fn after() {}
'''
        row = report.measure("crates/demo/src/lib.rs", text.encode())
        self.assertEqual(row["total_lines"], 11)
        self.assertEqual(row["test_code_lines"], 5)
        self.assertEqual(row["production_code_lines"], 5)
        self.assertEqual([(f["name"], f["test"]) for f in row["functions"]],
                         [("run", False), ("works", True), ("after", False)])
        self.assertEqual(row["functions"][0]["lines"], 4)

    def test_cfg_all_and_any_remain_distinct(self):
        row = report.measure("crates/demo/src/a.rs", b'''#[cfg(all(test, feature = "a"))]
mod tests { fn a() {} }
#[cfg(any(test, feature = "a"))]
fn production() {}
''')
        self.assertEqual(row["test_code_lines"], 2)
        self.assertEqual(row["production_code_lines"], 2)

    def test_nested_comments_and_rust_lifetimes(self):
        row = report.measure("crates/demo/src/a.rs", b'''/* a /* nested */ outer
 fn fake() {} */
fn borrow<'a>(s: &'a str) -> &'a str { s }
''')
        self.assertEqual(row["code_lines"], 1)
        self.assertEqual([f["name"] for f in row["functions"]], ["borrow"])

    def test_python_ast_and_test_path(self):
        row = report.measure("scripts/example_test.py", b'''import os
from pathlib import Path
# def fake():
class TestIt:
    def works(self):
        return "def pretend(): {"
''')
        self.assertEqual(row["role"], "test-infrastructure")
        self.assertEqual(row["production_code_lines"], 0)
        self.assertEqual(row["test_code_lines"], 5)
        self.assertEqual(row["top_level_declarations_estimate"], 1)
        self.assertEqual(row["dependencies"], ["os", "pathlib"])
        self.assertEqual(row["functions"][0]["lines"], 2)

    def test_typescript_named_functions_and_arrows(self):
        row = report.measure("ui/src/page.tsx", b'''import { a } from "./api";
export function Page() {
  const text = "} function fake() {";
  return <div>{text}</div>;
}
export const hook = () => {
  return 1;
};
''')
        self.assertEqual([f["name"] for f in row["functions"]], ["Page", "hook"])
        self.assertEqual(row["dependencies"], ["<module-specifier>"])
        self.assertEqual(row["dependency_count_estimate"], 1)
        self.assertEqual(row["functions"][0]["lines"], 4)

    def test_line_endings_dont_change_metrics_or_hashes(self):
        text = b"// a\nfn a() {}\n"
        self.assertEqual(report.measure("crates/demo/src/a.rs", text),
                         report.measure("crates/demo/src/a.rs", text.replace(b"\n", b"\r\n")))

    def test_destructured_arguments_do_not_end_function_span(self):
        row = report.measure("ui/src/page.tsx", b'''export default function Page({ value }: { value: string }) {
  return <span>{value}</span>;
}
''')
        self.assertEqual(row["functions"], [{"name": "Page", "line": 1, "lines": 3, "test": False}])

    def test_fake_imports_in_comments_and_strings_are_not_dependencies(self):
        row = report.measure("ui/src/page.ts", b'''// import { a } from "fake-comment";
const sample = `import { a } from "fake-template";`;
import "side-effect";
export { value } from "actual";
''')
        self.assertEqual(row["dependencies"], ["<module-specifier>"])
        self.assertEqual(row["dependency_count_estimate"], 2)

    def test_test_candidates_are_explicitly_only_candidates(self):
        row = report.measure("crates/core/src/journal.rs", b"fn a() {}")
        paths = [row["path"], "crates/core/tests/journal_test.rs", "crates/other/tests/journal_test.rs"]
        self.assertEqual(report.associations(row, paths), ["crates/core/tests/journal_test.rs"])


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.row = report.measure("crates/demo/src/a.rs", b"use one::Item;\nuse two::Item;\nfn a() {}\n")
        self.policy = {"calibration": {"languages": {"rust": {"production_p90": 1, "dependency_p90": 1, "function_p95": 1}}},
                       "reviews": {self.row["path"]: {"responsibilities": ["contract", "storage"], "status": "pending"}}}

    def test_high_requires_multiple_responsibilities_and_dependencies(self):
        self.assertEqual(report.classify(copy.deepcopy(self.row), self.policy)["level"], "HIGH")
        self.policy["reviews"] = {}
        self.assertEqual(report.classify(copy.deepcopy(self.row), self.policy)["level"], "WARN")
        self.policy["calibration"]["languages"]["rust"]["production_p90"] = 3
        self.assertEqual(report.classify(copy.deepcopy(self.row), self.policy)["level"], "INFO")

    def test_pending_exemption_cannot_hide_high(self):
        self.policy["reviews"][self.row["path"]]["exemption"] = {"status": "pending-owner-confirmation", "reason": "test heavy"}
        row = report.classify(copy.deepcopy(self.row), self.policy)
        self.assertEqual(row["level"], "HIGH")
        self.assertTrue(any("pending owner" in reason for reason in row["reasons"]))

    def test_exemption_requires_review_and_exact_source(self):
        exemption = {"status": "confirmed", "owner": "backend", "reviewer": "independent-test-reviewer",
                     "evidence": ["fixture only"], "reason": "one cohesive contract", "source_sha256": self.row["source_sha256"],
                     "expires_on": "2026-12-05"}
        self.policy["reviews"][self.row["path"]]["exemption"] = exemption
        self.assertEqual(report.classify(copy.deepcopy(self.row), self.policy, date(2026, 12, 5))["level"], "EXEMPT")
        for field in ("owner", "reviewer", "reason", "evidence", "source_sha256", "expires_on"):
            with self.subTest(missing=field):
                incomplete = copy.deepcopy(self.policy)
                del incomplete["reviews"][self.row["path"]]["exemption"][field]
                self.assertEqual(report.classify(copy.deepcopy(self.row), incomplete, date(2026, 12, 5))["level"], "HIGH")
        exemption["source_sha256"] = "sha256:changed"
        self.assertEqual(report.classify(copy.deepcopy(self.row), self.policy, date(2026, 12, 5))["level"], "HIGH")

    def test_calibration_is_nearest_rank_and_does_not_use_test_files(self):
        test = report.measure("crates/demo/tests/a_test.rs", b"fn test_a() {}\n")
        calibration = report.calibrate([self.row, test], "base", "tree")
        self.assertEqual(calibration["languages"]["rust"]["files"], 1)
        self.assertEqual(calibration["languages"]["rust"]["production_p90"], 3)
        self.assertEqual(calibration["languages"]["rust"]["dependency_p90"], 2)

    def test_changed_responsibility_evidence_stays_visible(self):
        entry = self.policy["reviews"][self.row["path"]]
        entry.update(source_sha256="sha256:old-source", owner="backend")
        row = report.classify(copy.deepcopy(self.row), self.policy)
        self.assertEqual(row["level"], "HIGH")
        self.assertEqual(row["responsibilities"], ["contract", "storage"])
        self.assertEqual(row["responsibility_status"], "pending")
        self.assertEqual(row["owner_status"], "assigned-role")
        self.assertIn("responsibility evidence changed since baseline; owner re-review required", row["reasons"])

    def test_supplied_policy_accepts_only_report_rules_and_keeps_cues_frozen(self):
        policy = json.loads(report.POLICY.read_text(encoding="utf-8"))
        report.validate_policy(policy)
        self.assertEqual(policy["status"], "accepted-report-only")
        self.assertEqual(policy["calibration"]["status"], "accepted-frozen-review-cues")
        self.assertEqual(policy["calibration"]["head"], "15c5b958d2ef45c45e7b25895e26c2370af76e20")
        self.assertEqual(policy["calibration"]["languages"], {
            "rust": {"files": 393, "production_p90": 531, "dependency_p90": 14, "function_p95": 74},
            "typescript": {"files": 110, "production_p90": 469, "dependency_p90": 8, "function_p95": 189},
            "python": {"files": 22, "production_p90": 341, "dependency_p90": 10, "function_p95": 63},
            "javascript": {"files": 4, "production_p90": 66, "dependency_p90": 1, "function_p95": 15},
            "css": {"files": 2, "production_p90": 2366, "dependency_p90": 0, "function_p95": 0},
        })
        self.assertEqual(policy["review_provenance"]["status"], "accepted-report-only")
        self.assertTrue(all(entry["status"] == "pending-owner-confirmation" and "reviewer" not in entry
                            for entry in policy["reviews"].values()))
        exemptions = {path: entry["exemption"] for path, entry in policy["reviews"].items() if "exemption" in entry}
        self.assertEqual(set(exemptions), {
            "crates/zroutery-core/src/failure.rs", "crates/zroutery-core/src/ir/mod.rs",
            "crates/zroutery-core/src/ml/decision_contract.rs", "crates/zroutery-core/src/ml/decision_engine.rs",
            "src-tauri/src/checkin/cdp.rs", "src-tauri/src/lib.rs",
            "ui/src/i18n/en.ts", "ui/src/i18n/zh.ts", "ui/src/i18n.zhTW.ts",
        })
        self.assertTrue(all(entry["status"] == "not-exempt" and "reviewer" not in entry for entry in exemptions.values()))
        self.assertTrue(all(rule["reason"] for rule in policy["exclusions"]))

    def test_supplied_routes_assign_existing_roles_without_signing_reviews(self):
        policy = json.loads(report.POLICY.read_text(encoding="utf-8"))
        reviews = policy["reviews"]
        frontend = {"scripts/ui_interaction_test.py", "ui/mock-bridge.ts", "ui/src/api.ts",
                    "ui/src/pages/Activity.tsx", "ui/src/industrial.css", "ui/src/i18n/en.ts",
                    "ui/src/i18n/zh.ts", "ui/src/i18n.zhTW.ts"}
        self.assertEqual(len(reviews), 25)
        self.assertEqual({path for path, entry in reviews.items() if entry["owner"] == "frontend"}, frontend)
        backend = {path for path, entry in reviews.items() if entry["owner"] == "backend"}
        self.assertEqual(len(backend), 17)
        self.assertEqual(backend, set(reviews) - frontend)
        self.assertTrue(all(path.startswith(("crates/", "src-tauri/")) for path in backend))
        for path, entry in reviews.items():
            with self.subTest(path=path):
                source = b"fn a() {}\n" if path.endswith(".rs") else b""
                row = report.measure(path, source)
                row["owner_candidate"] = "docs"  # An explicit route must override inference.
                classified = report.classify(row, policy, date(2026, 12, 12))
                self.assertEqual(classified["owner_candidate"], entry["owner"])
                self.assertEqual(classified["owner_status"], "assigned-role")
                self.assertEqual(classified["responsibility_status"], "pending-owner-confirmation")

    def test_explicit_non_exemption_retains_each_underlying_level(self):
        entry = self.policy["reviews"][self.row["path"]]
        entry["exemption"] = {"status": "not-exempt", "owner": "backend", "reviewer": "synthetic-reviewer",
                              "reason": "synthetic only", "evidence": ["synthetic only"],
                              "source_sha256": self.row["source_sha256"], "expires_on": "2099-01-01"}
        for labels, production_p90, expected in [(["contract", "storage"], 1, "HIGH"),
                                                (["contract"], 1, "WARN"), (["contract"], 3, "INFO")]:
            with self.subTest(expected=expected):
                entry["responsibilities"] = labels
                self.policy["calibration"]["languages"]["rust"]["production_p90"] = production_p90
                row = report.classify(copy.deepcopy(self.row), self.policy)
                self.assertEqual(row["level"], expected)
                self.assertIn("exemption not granted; underlying risk retained", row["reasons"])
                rendered = report.render({"head": "fixture", "inventory": "tracked", "summary": {"files": 1, "levels": {expected: 1}},
                                          "errors": [], "excluded": [], "files": [row], "limitations": []})
                self.assertIn("exemption not granted; underlying risk retained", rendered)

    def test_invalid_owner_route_is_a_policy_error(self):
        self.policy.update(roots=["crates/"], exclusions=[])
        for owner in ("", "new-role", 1, ["backend"]):
            with self.subTest(owner=owner):
                self.policy["reviews"][self.row["path"]]["owner"] = owner
                with self.assertRaisesRegex(ValueError, "review owner role"):
                    report.validate_policy(self.policy)

    def test_text_report_keeps_pending_exemption_reason_visible(self):
        self.policy["reviews"][self.row["path"]]["exemption"] = {"status": "pending-owner-confirmation"}
        row = report.classify(copy.deepcopy(self.row), self.policy)
        rendered = report.render({"head": "fixture", "inventory": "tracked", "summary": {"files": 1, "levels": {"HIGH": 1}},
                                  "errors": [], "excluded": [], "files": [row], "limitations": []})
        self.assertIn("exemption pending owner confirmation", rendered)
        self.assertIn("contract; storage", rendered)


class InventoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="godfile-test-", dir=os.environ.get("TEMP"))
        self.root = Path(self.tmp.name)
        self.env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        self.git("init", "-q")
        self.policy = {"roots": ["ui/", "crates/", "scripts/"], "exclusions": [
            {"pattern": "scripts/theme_sources/snapshots/*", "reason": "pinned upstream"}],
            "calibration": {}, "reviews": {}}

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, env=self.env, capture_output=True, check=True)

    def write(self, path, text):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def fixture(self):
        self.write("ui/src/z.ts", "export function z() {}\n")
        self.write("ui/src/a.ts", "export function a() {}\n")
        self.write("ui/src/.visible.ts", "export const visible = 1;\n")
        self.write("scripts/theme_sources/snapshots/vendor.ts", "export const upstream = 1;\n")
        self.write("docs/reference.ts", "export const spec = 1;\n")
        self.write(".gitignore", "ui/node_modules/\n")
        self.git("add", ".")
        # No fixture commits, author/config overrides or repo index writes.

    def test_inventory_is_sorted_tracks_hidden_and_explains_exclusions(self):
        self.fixture()
        self.write("ui/node_modules/dep.ts", "export const dep = 1;\n")
        self.write("ui/src/new.ts", "export const fresh = 1;\n")
        paths, excluded = report.inventory(self.root, self.policy)
        self.assertEqual(paths, ["ui/src/.visible.ts", "ui/src/a.ts", "ui/src/z.ts"])
        self.assertEqual([e["path"] for e in excluded], ["docs/reference.ts", "scripts/theme_sources/snapshots/vendor.ts"])
        visible, _ = report.inventory(self.root, self.policy, True)
        self.assertIn("ui/src/new.ts", visible)
        self.assertNotIn("ui/node_modules/dep.ts", visible)

    def test_inventory_ignores_another_worktrees_git_environment(self):
        self.fixture()
        with patch.dict(os.environ, {"GIT_DIR": "missing-git-dir", "GIT_WORK_TREE": "missing-tree", "GIT_INDEX_FILE": "missing-index"}):
            paths, _ = report.inventory(self.root, self.policy)
        self.assertEqual(paths, ["ui/src/.visible.ts", "ui/src/a.ts", "ui/src/z.ts"])

    def test_findings_exit_zero_and_output_cannot_overwrite_source(self):
        self.fixture()
        policy_path = self.root / "policy.json"
        policy_path.write_text(json.dumps(self.policy), encoding="utf-8")
        command = ["--root", str(self.root), "--policy", str(policy_path), "--format", "json"]
        actual_git = report.git

        def fixture_git(root, *args):
            if args[0] == "rev-parse":
                return b"fixture-head\n" if args[1] == "HEAD" else b"fixture-tree\n"
            return actual_git(root, *args)

        with patch.object(report, "git", side_effect=fixture_git):
            first, second = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(first):
                self.assertEqual(report.main(command), 0)
            with contextlib.redirect_stdout(second):
                self.assertEqual(report.main(command), 0)
            self.assertEqual(first.getvalue(), second.getvalue())
            self.assertEqual(json.loads(first.getvalue())["mode"], "report-only")
            self.assertEqual(json.loads(first.getvalue())["content_source"], "working-tree")
            before = (self.root / "ui/src/a.ts").read_bytes()
            with contextlib.redirect_stderr(io.StringIO()):
                result = report.main(command + ["--output", str(self.root / "ui/src/a.ts")])
            self.assertEqual(result, 2)
            self.assertEqual(before, (self.root / "ui/src/a.ts").read_bytes())

    def test_high_findings_do_not_fail_cli_but_scan_errors_do(self):
        self.fixture()
        self.write("crates/demo/src/a.rs", "use a::A;\nfn a() {}\n")
        self.git("add", "crates/demo/src/a.rs")
        self.policy["reviews"] = {"crates/demo/src/a.rs": {"responsibilities": ["contract", "store"]}}
        self.policy["calibration"] = {"languages": {"rust": {"dependency_p90": 0}}}
        policy_path = self.root / "policy.json"
        policy_path.write_text(json.dumps(self.policy), encoding="utf-8")
        actual_git = report.git

        def fixture_git(root, *args):
            return b"fixture\n" if args[0] == "rev-parse" else actual_git(root, *args)

        with patch.object(report, "git", side_effect=fixture_git):
            with contextlib.redirect_stdout(io.StringIO()) as output:
                status = report.main(["--root", str(self.root), "--policy", str(policy_path), "--format", "json"])
            self.assertEqual(status, 0)
            result = json.loads(output.getvalue())
            self.assertEqual(result["summary"]["levels"]["HIGH"], 1)
            (self.root / "crates/demo/src/a.rs").unlink()
            with contextlib.redirect_stdout(io.StringIO()) as output:
                status = report.main(["--root", str(self.root), "--policy", str(policy_path), "--format", "json"])
            self.assertEqual(status, 2)
            self.assertEqual(json.loads(output.getvalue())["errors"],
                             [{"path": "crates/demo/src/a.rs", "error": "FileNotFoundError"}])


class ReviewRegressionTest(unittest.TestCase):
    """Independent R1-R7 counterexamples, all source values synthetic."""

    setUp = InventoryTest.setUp
    tearDown = InventoryTest.tearDown
    git = InventoryTest.git
    write = InventoryTest.write

    def actual_cli(self, label, policy=None, extra=()):
        policy_path = self.root / (label + ".policy.json")
        policy_path.write_text(json.dumps(self.policy if policy is None else policy), encoding="utf-8")
        wrapper = "import importlib.util,sys; s=importlib.util.spec_from_file_location('target',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); original=m.git; m.git=lambda root,*args: b'fixture\\n' if args[0]=='rev-parse' else original(root,*args); sys.exit(m.main(sys.argv[2:]))"
        command = [sys.executable, "-B", "-c", wrapper, str(Path(report.__file__)), "--root", str(self.root),
                   "--policy", str(policy_path), "--format", "json", "--as-of", "2026-12-05", *extra]
        return subprocess.run(command, capture_output=True, env=self.env, text=True, encoding="utf-8")

    def test_r1_exported_literals_never_enter_actual_cli_report(self):
        sentinel = "SYNTHETIC_SOURCE_LITERAL_REVIEW_ONLY"
        self.write("ui/src/config.ts", 'export const configuration = { note: "from \'' + sentinel + '\'" };\n')
        self.git("add", ".")
        p = self.actual_cli("literal")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn(sentinel, p.stdout + p.stderr)
        self.assertEqual(json.loads(p.stdout)["files"][0]["dependency_count_estimate"], 0)

    def test_r1_genuine_specifiers_are_counted_without_literal_values(self):
        text = '''import x from "https://synthetic.invalid/path?token=SYNTHETIC_MODULE_CREDENTIAL";
export { value } from "./normal";
import("data:text/javascript,SYNTHETIC_DATA_BODY");
const module = require("user:SYNTHETIC_PASSWORD@synthetic.invalid");
import "./normal";
'''
        self.write("ui/src/modules.ts", text)
        self.git("add", ".")
        p = self.actual_cli("specifier")
        self.assertEqual(p.returncode, 0, p.stderr)
        row = json.loads(p.stdout)["files"][0]
        self.assertEqual(row["dependency_count_estimate"], 4)
        self.assertEqual(row["dependencies"], ["<module-specifier>"])
        for value in ["SYNTHETIC_MODULE_CREDENTIAL", "SYNTHETIC_DATA_BODY", "SYNTHETIC_PASSWORD", "./normal", "synthetic.invalid"]:
            self.assertNotIn(value, p.stdout + p.stderr)

    def test_r1_from_token_and_module_position_must_be_real_syntax(self):
        row = report.measure("ui/src/a.ts", b'''export const value = "from 'SYNTHETIC_A'";
export function message() { return "from 'SYNTHETIC_B'"; }
const quoted = "require('SYNTHETIC_C')";
// export { value } from "SYNTHETIC_D";
import type { A } from "./actual";
export * as api from "./actual2";
''')
        self.assertEqual(row["dependency_count_estimate"], 2)
        self.assertNotIn("SYNTHETIC", json.dumps(row))

    def test_r2_missing_invalid_and_expired_expiry_keep_underlying_high(self):
        row = report.measure("crates/demo/src/a.rs", b"use one::A;\nuse two::B;\nfn a() {}\n")
        policy = {"calibration":{"languages":{"rust":{"dependency_p90":1}}},
                  "reviews":{row["path"]:{"responsibilities":["contract","store"]}}}
        entry = {"status":"confirmed", "owner":"synthetic-fixture-owner", "reviewer":"synthetic-fixture-reviewer",
                 "reason":"synthetic only", "evidence":["synthetic only"], "source_sha256":row["source_sha256"]}
        policy["reviews"][row["path"]]["exemption"] = entry
        for expiry in [None, "2000-01-01", "2026-02-30", "20261205", "not-a-date", 20261205]:
            with self.subTest(expiry=expiry):
                entry.pop("expires_on", None)
                if expiry is not None:
                    entry["expires_on"] = expiry
                entry.update(expires="2099-01-01", expires_at="2099-01-01", review_by="2099-01-01")
                self.assertEqual(report.classify(copy.deepcopy(row), policy, date(2026,12,5))["level"], "HIGH")
        entry["expires_on"] = "2026-12-05"
        self.assertEqual(report.classify(copy.deepcopy(row), policy, date(2026,12,5))["level"], "EXEMPT")
        self.assertEqual(report.classify(copy.deepcopy(row), policy, date(2026,12,6))["level"], "HIGH")

    def test_r3_nul_binary_is_an_input_error_in_real_cli(self):
        for suffix in ["rs", "ts", "css", "py"]:
            self.write("ui/src/binary." + suffix, "placeholder")
            (self.root/("ui/src/binary."+suffix)).write_bytes(b"\0\1\2\0\n")
        self.git("add", ".")
        p = self.actual_cli("binary")
        self.assertEqual(p.returncode, 2, p.stderr)
        value = json.loads(p.stdout)
        self.assertEqual(value["files"], [])
        self.assertEqual(len(value["errors"]), 4)
        self.assertTrue(all(error["error"]=="BinaryInputError" for error in value["errors"]))

    def test_r4_uppercase_suffix_preserves_path_in_inventory_and_cli(self):
        self.write("ui/src/UPPER.TS", "export const upper = 1;\n")
        self.git("add", ".")
        tracked, _ = report.inventory(self.root, self.policy)
        self.assertEqual(tracked, ["ui/src/UPPER.TS"])
        self.write("ui/src/visible.TSX", "export const visible = 1;\n")
        visible, _ = report.inventory(self.root, self.policy, True)
        self.assertIn("ui/src/visible.TSX", visible)
        p = self.actual_cli("uppercase")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout)["files"][0]["path"], "ui/src/UPPER.TS")
        self.assertEqual(json.loads(p.stdout)["files"][0]["language"], "typescript")

    def test_r5_malformed_policy_is_precise_cli_exit_two(self):
        self.write("ui/src/a.ts", "export const a = 1;\n")
        self.git("add", ".")
        cases = [[], {"roots":1,"exclusions":[]}, {"roots":[],"exclusions":[]},
                 {"roots":["ui/"],"exclusions":[{"pattern":"*","reason":""}]},
                 {"roots":["ui/"],"exclusions":{},"reviews":{}},
                 {"roots":["ui/"],"exclusions":[],"reviews":{"ui/src/a.ts":[]}},
                 {"roots":["ui/"],"exclusions":[],"reviews":{"ui/src/a.ts":{"responsibilities":1}}},
                 {"roots":["ui/"],"exclusions":[],"calibration":{"languages":{"typescript":{"production_p90":"1"}}}}]
        for index, policy in enumerate(cases):
            with self.subTest(index=index):
                p = self.actual_cli("bad"+str(index), policy)
                self.assertEqual(p.returncode, 2)
                self.assertIn("invalid policy field:", p.stderr)
                self.assertNotIn("Traceback", p.stderr)
                self.assertEqual(p.stdout, "")

    def test_r6_direct_test_conjunct_order_and_any_remain_distinct(self):
        for condition in ['all(feature = "fixture", test)', 'all(test, feature = "fixture")',
                          'all(feature = "fixture", unix, test)']:
            text = '#[cfg('+condition+')]\nmod tests {\n fn works() {}\n}\nfn production() {}\n'
            row = report.measure("ui/src/a.rs", text.encode())
            self.assertEqual((row["production_code_lines"], row["test_code_lines"]), (1,4))
            self.assertEqual([f["test"] for f in row["functions"]], [True,False])
        row = report.measure("ui/src/a.rs", b'#[cfg(any(test, feature = "fixture"))]\nfn production() {}\n')
        self.assertEqual(row["test_code_lines"], 0)

    def test_r7_expression_arrow_does_not_borrow_next_body(self):
        for ending in ["", ";"]:
            row = report.measure("ui/src/a.ts", ('const identity = (value) => value'+ending+'\nfunction next() {\n return 1;\n}\n').encode())
            self.assertEqual(row["functions"], [{"name":"next","line":2,"lines":3,"test":False}])

    def test_r7_bare_cr_lf_crlf_metrics_and_hashes_match(self):
        source = b"fn a() {\n x();\n}\n"
        expected = report.measure("ui/src/a.rs", source)
        self.assertEqual(expected["functions"][0]["lines"], 3)
        self.assertEqual(expected, report.measure("ui/src/a.rs", source.replace(b"\n",b"\r")))
        self.assertEqual(expected, report.measure("ui/src/a.rs", source.replace(b"\n",b"\r\n")))


if __name__ == "__main__":
    unittest.main()
