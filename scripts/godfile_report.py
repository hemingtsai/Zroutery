#!/usr/bin/env python3
"""Report maintainability signals; findings never fail a build.

Usage: python3 -B scripts/godfile_report.py [--format json] [--output PATH]
The default inventory is git-tracked source, plus visible untracked source when
--include-untracked is explicit. No source bodies are printed. See the policy
for scope, frozen calibration and responsibility/exemption review candidates.
"""

from __future__ import annotations

import argparse
import ast
import fnmatch
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tokenize
from collections import Counter
from datetime import date
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
POLICY = Path(__file__).with_name("godfile_policy.json")
LANGUAGES = {".rs": "rust", ".py": "python", ".ts": "typescript",
             ".tsx": "typescript", ".js": "javascript", ".mjs": "javascript",
             ".css": "css"}
LIMITATIONS = [
    "Metrics are physical nonblank/noncomment lines, not complexity or coverage.",
    "Rust/JS/TS declarations, imports and function spans are lexical estimates; macros, JSX, regex/type literals, template interpolation and conditional compilation need review.",
    "Rust cfg(test) or a direct test conjunct in cfg(all(...)) is test-only regardless of conjunct order; cfg(any(test,...)) stays production.",
    "Responsibility labels come from an explicit review map, never inferred from file size or identifiers; assigned role routes do not confirm those labels.",
    "Test associations are path/name candidates, not proof that a suite exercises a file; no tests are executed by this report.",
    "Frozen percentiles are review cues, not accepted budgets, exemptions or splitting instructions.",
    "HEAD/tree are provenance only: source contents are read from the working tree; tracked inventory does not imply committed contents.",
    "JS/TS literal module specifiers are never serialized: dependencies contains a fixed marker; the distinct module count retains no original value or hash.",
    "LF, CRLF and bare CR normalize to LF. Expression-bodied JS/TS arrows are conservatively omitted from block span estimates.",
]


class BinaryInputError(ValueError):
    """NUL-bearing input is not source text even when UTF-8 decoding succeeds."""


def validate_policy(policy: dict) -> None:
    """Validate only fields consumed by this scanner, without echoing values."""
    def require(valid: bool, field: str) -> None:
        if not valid:
            raise ValueError("invalid policy field: " + field)

    def nonblank(value: object) -> bool:
        return isinstance(value, str) and bool(value.strip())

    def strings(value: object) -> bool:
        return isinstance(value, list) and all(nonblank(item) for item in value)

    require(isinstance(policy, dict), "root object")
    roots = policy.get("roots")
    require(strings(roots) and bool(roots), "roots (nonempty string list)")
    require(all(root.endswith("/") and not root.startswith("/") and ".." not in root.split("/")
                and not any(char in root for char in "\\:*?[]") for root in roots), "roots (relative directory prefixes)")
    exclusions = policy.get("exclusions")
    require(isinstance(exclusions, list), "exclusions (list)")
    for rule in exclusions:
        require(isinstance(rule, dict), "exclusions entry (object)")
        require(nonblank(rule.get("pattern")) and nonblank(rule.get("reason")), "exclusions pattern/reason")
    calibration = policy.get("calibration", {})
    require(isinstance(calibration, dict), "calibration (object)")
    languages = calibration.get("languages", {})
    require(isinstance(languages, dict), "calibration languages (object)")
    for language, cues in languages.items():
        require(language in LANGUAGES.values() and isinstance(cues, dict), "calibration language entry")
        for key in ("files", "production_p90", "dependency_p90", "function_p95"):
            if key in cues:
                require(type(cues[key]) is int and cues[key] >= 0, "calibration numeric cue")
    reviews = policy.get("reviews", {})
    require(isinstance(reviews, dict), "reviews (object)")
    for path, entry in reviews.items():
        require(nonblank(path) and isinstance(entry, dict), "review entry (path/object)")
        if "owner" in entry:
            require(entry["owner"] in ("backend", "frontend", "docs"), "review owner role")
        for key in ("responsibilities", "evidence"):
            if key in entry:
                require(strings(entry[key]), "review string list")
        for key in ("status", "reason", "source_sha256"):
            if key in entry:
                require(nonblank(entry[key]), "review text field")
        if "exemption" in entry:
            exemption = entry["exemption"]
            require(isinstance(exemption, dict) and bool(exemption), "exemption (nonempty object)")
            for key in ("status", "owner", "reviewer", "reason", "source_sha256"):
                if key in exemption:
                    require(nonblank(exemption[key]), "exemption text field")
            if "evidence" in exemption:
                require(strings(exemption["evidence"]), "exemption evidence")
            # Missing/invalid expiry is a non-waiver, not a policy input error.


def iso_date(value: object) -> date | None:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def git(root: Path, *args: str) -> bytes:
    env = {key: value for key, value in os.environ.items()
           if key not in {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"}}
    env["GIT_OPTIONAL_LOCKS"] = "0"
    result = subprocess.run(["git", *args], cwd=root, capture_output=True, env=env)
    if result.returncode:
        raise ValueError(result.stderr.decode("utf-8", errors="replace").strip())
    return result.stdout


def canonical_bytes(data: bytes) -> bytes:
    return data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(canonical_bytes(data)).hexdigest()


def inventory(root: Path, policy: dict, include_untracked: bool = False) -> tuple[list[str], list[dict]]:
    paths = git(root, "ls-files", "-z").decode("utf-8").split("\0")
    if include_untracked:
        paths += git(root, "ls-files", "--others", "--exclude-standard", "-z").decode("utf-8").split("\0")
    included, excluded = [], []
    for path in sorted(set(filter(None, paths))):
        posix = PurePosixPath(path)
        if posix.suffix.lower() not in LANGUAGES:
            continue
        reason = None
        if not any(path.startswith(prefix) for prefix in policy["roots"]):
            reason = "outside declared implementation roots (documentation/reference assets)"
        for rule in policy["exclusions"]:
            if fnmatch.fnmatchcase(path, rule["pattern"]):
                reason = rule["reason"]
                break
        if reason:
            excluded.append({"path": path, "reason": reason})
        else:
            included.append(path)
    return included, excluded


def role_for(path: str) -> tuple[str, str]:
    p = PurePosixPath(path)
    test = ("tests" in p.parts or p.stem in {"tests", "test"}
            or p.stem.endswith(("_tests", "_test"))
            or ".test." in p.name or ".spec." in p.name)
    if path.startswith("scripts/") and ("test" in p.stem or "gate" in p.stem):
        role = "test-infrastructure"
    elif test:
        role = "test"
    elif path.startswith("scripts/"):
        role = "tooling"
    elif path.startswith("ui/mock"):
        role = "mock-infrastructure"
    elif "/i18n/" in path or p.name == "i18n.zhTW.ts":
        role = "translation-data"
    elif p.suffix.lower() == ".css":
        role = "stylesheet"
    else:
        role = "production"
    owner = "frontend" if path.startswith(("ui/", "scripts/ui_")) else "docs" if path.startswith("scripts/") else "backend"
    return role, owner


def lexical_masks(text: str, language: str) -> tuple[str, str]:
    """Return code-only and comment-free masks with original offsets/newlines.

    Strings are blank in code-only, retained in comment-free. This keeps braces
    and fake declarations in literals out of the estimates without losing data
    lines. JS template literals (including interpolation) are opaque on purpose.
    """
    code, no_comments = list(text), list(text)

    def blank(start: int, end: int, comments: bool = False) -> None:
        for offset in range(start, end):
            if text[offset] not in "\r\n":
                code[offset] = " "
                if comments:
                    no_comments[offset] = " "

    if language == "python":
        starts = [0]
        for line in text.splitlines(keepends=True):
            starts.append(starts[-1] + len(line))
        for token in tokenize.generate_tokens(io.StringIO(text).readline):
            if token.type in {tokenize.COMMENT, tokenize.STRING}:
                a = starts[token.start[0] - 1] + token.start[1]
                b = starts[token.end[0] - 1] + token.end[1]
                blank(a, b, token.type == tokenize.COMMENT)
        return "".join(code), "".join(no_comments)
    offset = 0
    while offset < len(text):
        if text.startswith("//", offset) and language != "css":
            end = text.find("\n", offset)
            end = len(text) if end < 0 else end
            blank(offset, end, True)
        elif text.startswith("/*", offset):
            end, depth = offset + 2, 1
            while end < len(text) and depth:
                if language == "rust" and text.startswith("/*", end):
                    depth += 1
                    end += 2
                elif text.startswith("*/", end):
                    depth -= 1
                    end += 2
                else:
                    end += 1
            blank(offset, end, True)
        else:
            raw = re.match(r'(?:br|r)(\#*)"', text[offset:offset + 260]) if language == "rust" and text[offset] in "br" else None
            if raw:
                close = '"' + raw.group(1)
                stop = text.find(close, offset + raw.end())
                end = len(text) if stop < 0 else stop + len(close)
                blank(offset, end)
            elif text[offset] in {'"', "'", "`"}:
                quote = text[offset]
                if language == "rust" and quote == "'" and not re.match(r"'(?:[^'\\\n]|\\(?:.|u\{[^}]*\}))'", text[offset:offset + 20]):
                    offset += 1  # Rust lifetime, not a character literal.
                    continue
                end = offset + 1
                while end < len(text):
                    if text[end] == "\\":
                        end += 2
                    elif text[end] == quote:
                        end += 1
                        break
                    else:
                        end += 1
                end = min(end, len(text))
                blank(offset, end)
            else:
                offset += 1
                continue
        offset = end
    return "".join(code), "".join(no_comments)


def brace_end(code: str, start: int) -> int:
    depth = 0
    for index in range(start, len(code)):
        if code[index] == "{":
            depth += 1
        elif code[index] == "}":
            depth -= 1
            if depth == 0:
                return index + 1
    return len(code)


def function_body(code: str, start: int) -> int | None:
    """Skip destructuring/const generics inside the function's parameter list."""
    opening = code.find("(", start)
    if opening < 0:
        return None
    depth = 1
    cursor = opening + 1
    while cursor < len(code) and depth:
        if code[cursor] == "(":
            depth += 1
        elif code[cursor] == ")":
            depth -= 1
        cursor += 1
    opening = code.find("{", cursor)
    semicolon = code.find(";", cursor)
    if opening < 0 or 0 <= semicolon < opening:
        return None
    return opening


def rust_test_lines(code: str) -> set[int]:
    result: set[int] = set()
    marker = re.compile(r"#\s*\[\s*cfg\s*\((.*?)\)\s*\]", re.S)
    for match in marker.finditer(code):
        condition = match.group(1).strip()
        test_only = condition == "test"
        conjunction = re.fullmatch(r"all\s*\((.*)\)", condition, re.S)
        if conjunction:
            parts, start, depth = [], 0, 0
            for index, char in enumerate(conjunction.group(1) + ","):
                if char == "(":
                    depth += 1
                elif char == ")":
                    depth -= 1
                elif char == "," and depth == 0:
                    parts.append(conjunction.group(1)[start:index].strip())
                    start = index + 1
            test_only = "test" in parts
        if not test_only:
            continue
        start = match.start()
        # Skip further attributes before the item; const array lengths can use
        # semicolons, so look for a declaration body or its first semicolon.
        cursor = match.end()
        while True:
            following = re.match(r"\s*#\s*\[", code[cursor:])
            if not following:
                break
            end = code.find("]", cursor + following.end())
            if end < 0:
                break
            cursor = end + 1
        opening = code.find("{", cursor)
        semicolon = code.find(";", cursor)
        end = semicolon + 1 if semicolon >= 0 and (opening < 0 or semicolon < opening) else brace_end(code, opening) if opening >= 0 else len(code)
        result.update(range(code.count("\n", 0, start) + 1, code.count("\n", 0, end) + 2))
    return result


def js_module_dependencies(text: str, code: str, no_comments: str) -> tuple[list[str], int]:
    """Count only verified literal module positions; never return their text."""
    identifier = r"[A-Za-z_$][\w$]*"
    named = r"\{[^{};]*\}"
    star = r"\*\s+as\s+" + identifier
    clause = rf"(?:type\s+)?(?:{identifier}(?:\s*,\s*(?:{named}|{star}))?|{named}|{star})"
    patterns = [
        rf"(?m)^[ \t]*import\s+{clause}\s+from\b",
        rf"(?m)^[ \t]*export\s+(?:type\s+)?(?:{named}|\*(?:\s+as\s+{identifier})?)\s+from\b",
        r"(?m)^[ \t]*import\b",  # side-effect import, if immediately followed by a literal
        r"(?<![\w$.])(?:import|require)\s*\(",
    ]
    modules = set()
    for pattern in patterns:
        for match in re.finditer(pattern, code):
            cursor = match.end()
            while cursor < len(text) and no_comments[cursor].isspace():
                cursor += 1
            if cursor >= len(text) or no_comments[cursor] not in {"'", '"'}:
                continue
            quote, end = text[cursor], cursor + 1
            while end < len(text) and text[end] not in {quote, "\n"}:
                end += 2 if text[end] == "\\" else 1
            if end < len(text) and text[end] == quote:
                modules.add(text[cursor + 1:end])  # transient identity only, never serialized
    return (["<module-specifier>"] if modules else []), len(modules)


def structure(text: str, code: str, language: str, test_lines: set[int], no_comments: str) -> dict:
    dependencies: list[str] = []
    dependency_count = None
    functions: list[dict] = []
    declarations = 0
    if language == "python":
        tree = ast.parse(text)
        declarations = sum(isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) for node in tree.body)
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                dependencies.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                dependencies.append("." * node.level + (node.module or ""))
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                functions.append({"name": node.name, "line": node.lineno, "lines": node.end_lineno - node.lineno + 1,
                                  "test": node.lineno in test_lines})
    else:
        if language == "rust":
            dependency_pattern = r"(?m)^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use|mod)\s+([A-Za-z_][\w:]*)"
            declaration_pattern = r"(?m)^(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|unsafe|extern)\s+)*(?:fn|struct|enum|trait|type|const|static|mod|impl)\b"
            function_pattern = r"\bfn\s+(\w+)\s*(?:<[^;{}]*>)?\s*\("
        elif language in {"typescript", "javascript"}:
            dependencies, dependency_count = js_module_dependencies(text, code, no_comments)
            dependency_pattern = r"(?!x)x"
            declaration_pattern = r"(?m)^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\b"
            function_pattern = r"\bfunction\s+(\w+)\s*(?:<[^;{}]*>)?\s*\(|\b(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\([^;{}]*?\)\s*(?::[^;{}=]+)?=>"
        else:
            dependency_pattern = r"(?!x)x"
            declaration_pattern = r"(?m)^[^\s@{}][^{}]*\{"
            function_pattern = r"(?!x)x"
        dependencies += re.findall(dependency_pattern, code)
        declarations = len(re.findall(declaration_pattern, code))
        for match in re.finditer(function_pattern, code):
            if language in {"typescript", "javascript"} and match.group(2):
                opening = match.end()
                while opening < len(text) and no_comments[opening].isspace():
                    opening += 1
                if opening >= len(code) or code[opening] != "{":
                    continue  # expression body: never borrow a later declaration's brace
            else:
                opening = function_body(code, match.start())
            if opening is None:
                continue
            end = brace_end(code, opening)
            line = code.count("\n", 0, match.start()) + 1
            functions.append({"name": next(group for group in match.groups() if group), "line": line,
                              "lines": code.count("\n", match.start(), end) + 1, "test": line in test_lines})
    return {"top_level_declarations_estimate": declarations, "dependencies": sorted(set(dependencies)),
            "dependency_count_estimate": len(set(dependencies)) if dependency_count is None else dependency_count, "functions": functions}


def measure(path: str, data: bytes) -> dict:
    if b"\0" in data:
        raise BinaryInputError("NUL-bearing source input")
    text = canonical_bytes(data).decode("utf-8-sig")
    language = LANGUAGES[PurePosixPath(path).suffix.lower()]
    role, owner = role_for(path)
    code, no_comments = lexical_masks(text, language)
    physical = text.splitlines()
    test_lines = set(range(1, len(physical) + 1)) if role in {"test", "test-infrastructure"} else rust_test_lines(code) if language == "rust" else set()
    active = {index for index, line in enumerate(no_comments.splitlines(), 1) if line.strip()}
    counts = {"total_lines": len(physical), "code_lines": len(active),
              "production_code_lines": len(active - test_lines), "test_code_lines": len(active & test_lines),
              "blank_or_comment_lines": len(physical) - len(active)}
    return {"path": path, "language": language, "role": role, "owner_candidate": owner,
            "owner_status": "pending-confirmation", "source_sha256": sha(data), **counts,
            **structure(text, code, language, test_lines, no_comments)}


def associations(row: dict, paths: list[str]) -> list[str]:
    p = PurePosixPath(row["path"])
    if row["role"] in {"test", "test-infrastructure"}:
        return [row["path"]]
    candidates = {str(p.with_name("tests.rs")), str(p.with_name(p.stem + "_tests.rs")),
                  str(p.with_suffix(".test" + p.suffix)), str(p.with_suffix(".integration.test" + p.suffix))}
    if row["language"] == "rust":
        parts = p.parts
        if "src" in parts:
            prefix = "/".join(parts[:parts.index("src")])
            candidates.add(f"{prefix}/tests/{p.stem}_test.rs")
            candidates.add(f"{prefix}/tests/{p.stem}_test/main.rs")
    return sorted(candidates.intersection(paths))


def classify(row: dict, policy: dict, as_of: date | None = None) -> dict:
    entry = policy.get("reviews", {}).get(row["path"], {})
    cues = policy.get("calibration", {}).get("languages", {}).get(row["language"], {})
    reasons: list[str] = []
    labels = entry.get("responsibilities", [])
    mixed = len(labels) > 1
    coupled = row["dependency_count_estimate"] > cues.get("dependency_p90", float("inf"))
    large = row["production_code_lines"] > cues.get("production_p90", float("inf"))
    if mixed:
        reasons.append("multiple responsibility candidates; owner review required")
    if entry.get("source_sha256") and entry["source_sha256"] != row["source_sha256"]:
        reasons.append("responsibility evidence changed since baseline; owner re-review required")
    if coupled:
        reasons.append("lexical dependency count exceeds frozen language p90")
    if large:
        reasons.append("production code lines exceed frozen language p90")
    level = "HIGH" if mixed and coupled else "WARN" if mixed or large else "INFO"
    exemption = entry.get("exemption")
    if exemption:
        expires_on = iso_date(exemption.get("expires_on"))
        valid = (exemption.get("status") == "confirmed" and exemption.get("reviewer")
                  and exemption.get("evidence") and exemption.get("owner") and exemption.get("reason")
                  and exemption.get("source_sha256") == row["source_sha256"]
                  and expires_on is not None and expires_on >= (as_of or date.today()))
        if valid:
            level = "EXEMPT"
        elif exemption.get("status") == "not-exempt":
            reasons.append("exemption not granted; underlying risk retained")
        else:
            reasons.append("exemption pending owner confirmation, source changed, or expiry missing/invalid/expired; risk retained")
    row.update(level=level, reasons=reasons or ["inventory item; no automatic split recommendation"],
               owner_candidate=entry.get("owner", row["owner_candidate"]),
               owner_status="assigned-role" if "owner" in entry else row["owner_status"],
               responsibility_count_candidate=len(labels) if labels else None,
               responsibilities=labels, responsibility_status=entry.get("status", "unmapped-owner-review-needed"),
               review_reason=entry.get("reason"), review_evidence=entry.get("evidence", []), exemption=exemption,
               long_functions=[function for function in row["functions"]
                               if function["lines"] > cues.get("function_p95", float("inf"))])
    return row


def calibrate(rows: list[dict], head: str, tree: str) -> dict:
    """Describe this input distribution; never called implicitly to rethreshold."""
    def percentile(values: list[int], numerator: int) -> int:
        values = sorted(values)
        return values[max(0, (len(values) * numerator + 99) // 100 - 1)] if values else 0
    languages = {}
    for language in sorted({row["language"] for row in rows}):
        group = [row for row in rows if row["language"] == language and row["role"] not in {"test", "test-infrastructure"}]
        languages[language] = {"files": len(group),
            "production_p90": percentile([row["production_code_lines"] for row in group], 90),
            "dependency_p90": percentile([row["dependency_count_estimate"] for row in group], 90),
            "function_p95": percentile([f["lines"] for row in group for f in row["functions"] if not f["test"]], 95)}
    return {"status": "candidate-owner-review-pending", "head": head, "tree": tree,
            "method": "nearest-rank p90 production lines/dependencies and p95 production function spans by language, excluding test-only files; strict greater-than; frozen review cues only",
            "languages": languages}


def build_report(root: Path, policy: dict, include_untracked: bool = False, as_of: date | None = None) -> dict:
    validate_policy(policy)
    as_of = as_of or date.today()
    paths, excluded = inventory(root, policy, include_untracked)
    rows, errors = [], []
    for path in paths:
        source = root / path
        if source.is_symlink() or not source.resolve().is_relative_to(root.resolve()):
            errors.append({"path": path, "error": "symlink/outside-root source not followed"})
            continue
        try:
            row = measure(path, source.read_bytes())
            row["associated_test_candidates"] = associations(row, paths)
            rows.append(classify(row, policy, as_of))
        except (OSError, UnicodeError, SyntaxError, tokenize.TokenError, BinaryInputError) as error:
            errors.append({"path": path, "error": type(error).__name__})
    head = git(root, "rev-parse", "HEAD").decode().strip()
    tree = git(root, "rev-parse", "HEAD^{tree}").decode().strip()
    digest = sha(json.dumps([(row["path"], row["source_sha256"]) for row in rows], separators=(",", ":")).encode())
    return {"schema_version": 1, "mode": "report-only", "head": head, "tree": tree,
            "as_of": as_of.isoformat(),
            "content_source": "working-tree",
            "inventory": "tracked-plus-visible-untracked" if include_untracked else "tracked",
            "policy_sha256": sha(json.dumps(policy, sort_keys=True, separators=(",", ":")).encode()),
            "source_set_sha256": digest, "calibration": policy.get("calibration", {}),
            "calibration_input_matches": digest == policy.get("calibration", {}).get("source_set_sha256"),
            "scope": {"roots": policy["roots"], "exclusions": policy["exclusions"], "languages": LANGUAGES},
            "summary": {"files": len(rows), "levels": {level: Counter(row["level"] for row in rows)[level]
                                                         for level in ("INFO", "WARN", "HIGH", "EXEMPT")},
                        "excluded": len(excluded), "errors": len(errors)},
            "limitations": LIMITATIONS, "excluded": excluded, "errors": errors, "files": rows}


def render(report: dict) -> str:
    lines = [f"GodFile report-only | {report['head']} | {report['inventory']}",
             f"Files: {report['summary']['files']} | levels: {json.dumps(report['summary']['levels'], sort_keys=True)} | errors: {len(report['errors'])}",
             "LEVEL | PATH | LANGUAGE / ROLE / OWNER(route status) | TOTAL / PROD / TEST | DECLS~ / DEPS~ / LONG~"]
    for row in report["files"]:
        lines.append(f"{row['level']} | {row['path']} | {row['language']} / {row['role']} / {row['owner_candidate']} ({row['owner_status']}) | "
                     f"{row['total_lines']} / {row['production_code_lines']} / {row['test_code_lines']} | "
                      f"{row['top_level_declarations_estimate']} / {row['dependency_count_estimate']} / {len(row['long_functions'])}")
        if row["level"] != "INFO" or row["review_reason"] or row["exemption"]:
            lines.append("  Review: " + "; ".join(row["reasons"]))
            if row["responsibilities"]:
                lines.append("  Responsibility candidates: " + "; ".join(row["responsibilities"]))
            if row["review_reason"]:
                lines.append("  Rationale: " + row["review_reason"])
    lines += ["", "Limitations:", *["- " + line for line in report["limitations"]],
              "", "Excluded source:", *[f"- {item['path']}: {item['reason']}" for item in report["excluded"]],
              "", "Scan errors:", *[f"- {item['path']}: {item['error']}" for item in report["errors"]]]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--policy", type=Path, default=POLICY)
    parser.add_argument("--format", choices=["text", "json"], default="text")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--include-untracked", action="store_true")
    parser.add_argument("--as-of", help="YYYY-MM-DD exemption review date; default local current date")
    args = parser.parse_args(argv)
    try:
        policy = json.loads(args.policy.read_text(encoding="utf-8"))
        as_of = iso_date(args.as_of) if args.as_of is not None else date.today()
        if as_of is None:
            raise ValueError("--as-of must be a valid YYYY-MM-DD date")
        report = build_report(args.root, policy, args.include_untracked, as_of)
        content = json.dumps(report, indent=2, ensure_ascii=False, sort_keys=True) + "\n" if args.format == "json" else render(report)
        if args.output:
            target = args.output.resolve()
            # Reports belong outside the checkout; never overwrite source or an
            # input policy by mistyping the output path.
            if target.is_relative_to(args.root.resolve()) or target == args.policy.resolve():
                raise ValueError("--output must be outside the scanned checkout and policy")
            target.write_text(content, encoding="utf-8", newline="\n")
        else:
            print(content, end="")
        return 2 if report["errors"] else 0
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
        print(f"godfile-report: input/output error ({type(error).__name__}): {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
