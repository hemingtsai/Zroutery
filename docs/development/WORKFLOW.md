# Development Workflow

> Authority: normative · Owner: docs · Last verified: 2026-12-15 · Verified by: `scripts/commit_contract_test.py --self-test`

This document defines the branch model and how a commit and its evidence are
formed. The toolchain and every gate live in [verification.md](verification.md);
current status lives in
[current-state.md](current-state.md); the findings policy is
[the canonical section](../DOCUMENTATION.md#findings-and-decisions).

## Freshness

`reviewed_commit` is the baseline for the separate-commit path: changes before
it are presumed reviewed. A document changed in the same worktree or commit as
the source is reviewed evidence regardless of the baseline. There are two valid
paths: source and document change in the same worktree or commit, so freshness
treats the document as re-reviewed and the baseline may stay; or they are
separate commits, so commit the source first and then the document with
`reviewed_commit` pointing at that source commit.
`freshness_report.py --check` fails only when neither path holds; do not update
only the hash. The pre-commit hook counts staged edits in the range; hook and CI
details live in [verification.md](verification.md).

## Commit content

- One commit is one intention, independently understandable and buildable.
- A commit describes only the change it introduces. Task prompts, roadmaps, gate
  reports, test transcripts and future plans belong in an Issue or a record, not
  in a commit subject or a long body.
- Commit when the change is verified. One file or one module per commit; do not
  batch unrelated files.
- A commit subject is not a status claim. A green lint or a commit hash does not
  make a node `DONE`.

## Subject

```text
<type>(<scope>): <imperative summary>
```

- The complete subject is at most 72 characters, lowercase, one line, no trailing
  `.`, `!` or `?`.
- The summary starts with an imperative verb.
- The type, scope and verb allowlists are finite and owned by
  `scripts/commit_contract_test.py`; do not copy them into prose. Run its
  self-test when the contract changes.
- Vague summaries (`misc fixes`, `update project`, `final implementation`,
  `make tests pass`) are rejected.

The validator (`scripts/commit_contract_test.py::TRAILER_KEYS`,
`scripts/commit_contract_test.py::IMPERATIVE_VERBS`) is authoritative. A subject
it rejects is not a judgement about the change; correct the grammar and keep the
change.

## Body

A useful body answers only the change:

```text
Why:
<why the change is needed>

What:
<what changed>

Verification:
<commands or concise results>

Architecture:
<compatibility or authority note, when relevant>
```

`Verification:` names a command or a short result; it must not contain a long
transcript. Plans, stage reports and delivery diaries stay in `docs/development/`
or the conversation.

## Evidence

- New evidence is a PR, an Issue, a test name, or a `docs/verified.json` source
  hash. It is not a narrative pasted into a commit.
- A documentation review is a second reading in a session other than the
  author's. The reviewer records it
  (`python3 -B scripts/docs_review.py --record <reviewer> --doc <path>
  --note "model=<model>; session=<session>"`); the author does not record its own.
- The legacy `Node` / `Gate` / `Status` trailers are accepted only as a complete
  final block, in that order, in historical commits. They are not required for
  new work and must not be added to new commits.
- If any one of the three legacy trailers appears, all three must appear and be
  well formed; the validator rejects a partial block.
- A commit-level state cannot upgrade a node without that node's gates. Current
  node state is historical; use `current-state.md` and the conversation.

## Documentation synchronization

Every change that touches a cited source, a gate, the toolchain, a configuration
key, a wire field or a release step updates the affected documents in the same
change.

```text
python3 -B scripts/docs_impact.py --base <start> --head HEAD
```

- The affected set is computed from the documents' own source anchors and the
  manifest triggers (`scripts/docs_impact.py`).
- There is no `none` bypass. If a trigger is wrong, fix the manifest or the
  citation in the same change.
- Every factual sentence added to a normative or reference document cites a
  source read in the same change; see [../DOCUMENTATION.md](../DOCUMENTATION.md).

## Branch model

The repository has three kinds of branches:

| Branch | Lifetime | Base | Role |
|---|---|---|---|
| `main` | permanent | — | the integration branch; all development is merged here |
| `release` | permanent | — | only the latest stable release |
| `<prefix>/<slug>` | short-lived | `main` | one change, merged back into `main` |

- All work starts on a short-lived branch cut from `main`. The prefix is `feat`,
  `fix`, `hotfix` or any other commit type the validator accepts; the slug names
  the change.
- A short-lived branch reaches `main` through a pull request and merges with a
  merge commit. Squash and rebase merges are not used; commits keep their
  identity.
- `hotfix/` branches from `main`, exactly like `fix/`. It never starts from
  `release`.
- Feature work is never committed directly to `main` or `release`; `release` is
  never developed on.
- `main` and `release` must be protected: direct pushes are rejected, a merge
  requires the required checks to be green, and CI runs on every pull request
  and on pushes to `main` and `release` (`.github/workflows/ci.yml`). The only
  exceptions are the maintainer's release-merge and backport pushes to
  `release` below.

### Release

- The maintainer releases on demand, once the required checks on `main` are
  green.
- The version bump is a commit on `main`, made before the release; it updates
  the version in `package.json::version`, `ui/package.json::version`,
  `src-tauri/tauri.conf.json::version` and `Cargo.toml::version`.
- To release, merge `main` into `release`. The merge fast-forwards when
  `release` is an ancestor of `main`; after a backport has diverged `release`,
  it creates a merge commit.

```text
git switch release
git merge main
git push origin release
```

- Tag the resulting `release` commit `vX.Y.Z` with an annotated tag
  (`git tag -a vX.Y.Z -m "vX.Y.Z"`) and publish it. `release` then holds only the
  latest stable code. `release` is never merged into `main`; every fix on
  `release` already exists on `main`.

### Backport

- A backport copies a commit that is already on `main`. A fix is never
  written on `release`.
- The maintainer cherry-picks the commit onto `release` and pushes it directly.
  This is the only direct-push path for a backport; it uses the maintainer's
  protected-branch bypass.

```text
git switch release
git cherry-pick <commit>
git push origin release
```

- If the cherry-pick conflicts, abort it (`git cherry-pick --abort`), repair the
  change on `main` so that it cherry-picks cleanly, and cherry-pick again.
  Conflicts are not resolved on `release`.
- Every backport is released as a patch immediately. After the fix is merged on
  `main`, bump the patch version on `main` in its own commit, cherry-pick the
  fix's commits and then the bump commit onto `release`, and tag that `release`
  commit `vX.Y.Z`.

## Staging and merge

- Check the branch, working tree and staged changes before editing or committing.
  Existing changes may belong to the user or another agent.
- Stage explicit paths. A backend commit must not capture staged frontend work.
  Do not reset, stash or reformat another worker's files.
- One owner publishes commits at a time. Re-read a shared file immediately before
  patching it.
- Validate the range before publishing:

```text
python3 -B scripts/commit_contract_test.py --base <start> --head HEAD
```

## Enforcement

CI runs the commit contract over the event range
(`.github/workflows/ci.yml::contracts`). The range is the PR base or the push's
previous revision; a first push with no prior revision has no range to check.
The validator's self-test proves it can still reject a bad subject.

## History

The 2026 commit-contract rewrite, its failed attempts and its tree-equality
evidence are part of git history and the archived execution records. They are not
rules: this document states the current contract, the validator enforces it, and
`docs/archive/` preserves how it was reached.

## See also

- [Verification](verification.md)
- [Current state](current-state.md)
- [Documentation standard](../DOCUMENTATION.md)
