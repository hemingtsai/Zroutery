# Verification

> Authority: normative · Owner: backend · Last verified: 2026-12-20 · Verified by: `scripts/docs_check.py`

This is the only document that defines the toolchain and the gates. Other
documents point here; they do not restate a command. Current pass/fail status
lives in `current-state.md`, not here.

## Scope

- Applies to every Rust, frontend, contract and documentation change.
- **pass** completed green; **fail** completed red.
- A gate that cannot run, or starts but cannot complete (a timeout), is
  **unrun**, never a pass; record the reason.
- Running a gate on a different compiler than CI resolves is **unverified**,
  even when it exits zero.

## Toolchain

The lint and test rows run on the compiler CI resolves, not on the checkout's
default toolchain. Resolve it first (`scripts/toolchain_gate.py::main`), then use
the version it prints:

```text
python3 -B scripts/toolchain_gate.py
cargo +<reported-version> fmt --all -- --check
cargo +<reported-version> clippy --workspace --all-targets --all-features --locked -- -D warnings
cargo +<reported-version> test --workspace --all-features --locked
```

The declared minimum is separate. It is the `rust-version` field
(`Cargo.toml::rust-version`), checked by the `msrv` job
(`.github/workflows/ci.yml::msrv`):

```text
cargo +1.90.0 check --workspace --all-targets --locked
```

Frontend uses Node 22 and the pnpm pin (`package.json::packageManager`,
`.github/workflows/ci.yml::setup-node`). The Tauri CLI and API pins live in
`package.json` and `ui/package.json`; `Cargo.lock` records the resolved Rust
dependency versions. The Rust pins live in
`crates/zroutery-core/Cargo.toml::dependencies`,
`crates/zroutery-plugin-host/Cargo.toml::dependencies` and
`src-tauri/Cargo.toml::dependencies`. The packaging gate removes the NSIS
install-location key before the MSI install so the check measures a fresh
machine (`.github/workflows/packaging.yml::installer`). The three browser
gates (layout, interaction, overflow) launch a Chromium-based browser the
harness locates on the PATH or in the standard install locations, headless
(`scripts/ui_layout_test.py::find_chromium`,
`scripts/ui_layout_test.py::chromium_candidates`,
`scripts/ui_layout_test.py::main`,
`scripts/ui_interaction_test.py::launch`).

## Tier 1 — blocking, every change

These are fast, deterministic and offline after the first build. A change that
does not leave them green is not ready.

| Gate | Command | Checks |
|---|---|---|
| format | `cargo +<v> fmt --all -- --check` | layout only |
| clippy | `cargo +<v> clippy --workspace --all-targets --all-features --locked -- -D warnings` | every target, including tests, including the desktop crate |
| tests | `cargo +<v> test --workspace --all-features --locked` | behaviour |
| frontend build | `pnpm --dir ui build` | `tsc --noEmit` plus the production bundle |
| frontend tests | `pnpm --dir ui test` | component and helper behaviour |
| command surface | `python3 -B scripts/command_surface_test.py` | `ui/src/api.ts` + `ui/src/api/**` ↔ Rust ↔ capabilities (`scripts/command_surface_test.py::api_sources`, `scripts/command_surface_test.py::main`) |
| documentation | `python3 -B scripts/docs_contracts.py --base <base> --head HEAD` | every documentation contract, including freshness and state |
| whitespace | `git diff --check` | trailing damage |

The `core` CI job runs clippy and tests for `zroutery-core` only
(`.github/workflows/ci.yml::core`); the workspace-wide clippy above is the local
contract and is stricter. A CI pass on the narrower command does not replace it.

## Tier 2 — surface-specific, not optional

Some Tier 2 rows block CI; others are local-only. The "When" column says which
surface they cover; the "CI" column says whether the pipeline runs them.

| Gate | Command | When | CI |
|---|---|---|---|
| overflow | `python3 -B scripts/ui_overflow_test.py` | UI structure or styles at 600, 720 and 820 px, including open Providers search, zero-match state and the provider drawer (`scripts/ui_overflow_test.py::main`) | blocking (reachability) |
| layout | `python3 -B scripts/ui_layout_test.py` | UI controls, form structure, opened Providers search, Settings appearance Segments, History import tabs and range, and settings persistence through real edits (`scripts/ui_layout_test.py::main`, `scripts/ui_layout_test.py::SURFACES`) | local only |
| interaction | `python3 -B scripts/ui_interaction_test.py`<br>`python3 -B scripts/ui_interaction_harness_test.py -v` (offline) | keyboard, drawers, dialogs, mock IPC (`scripts/ui_interaction/bridge.py::HARNESS`), declared-client fixture group (`scripts/ui_interaction/bridge.py::pluginPreview`), confirmed release strategy (`scripts/ui_interaction/takeover.py::case_ui35_takeover_release_uses_current_strategy`). Offline checks use Node and simulated resources (`scripts/ui_interaction_harness_test.py::run_bridge`, `scripts/ui_interaction_harness_test.py::RunnerContracts`). | local only |
| theme baselines | `python3 -B scripts/plugin_theme_test.py`<br>Offline lifecycle only: `python3 -B scripts/plugin_theme_lifecycle_test.py -v` | theme, token or stylesheet changes; differences or `result.json` [harness errors](reference/ui-design-system.md#gates) fail the run (`scripts/plugin_theme_test.py::main`). Simulated resources do not establish parity (`scripts/plugin_theme_lifecycle_test.py::ThemeLifecycleTests`). | local only |
| budget | `python3 -B scripts/ui_budget_test.py` | shipped bundle; a stylesheet that is nothing but `@font-face` rules is reported outside the CSS total (`scripts/ui_budget_test.py::main`, `scripts/ui_budget_test.py::font_only_css`) | blocking (reachability) |
| feature matrix | `python3 -B scripts/feature_matrix_gate.py` | manifest or feature boundaries | blocking (desktop) |
| smoke | `python3 -B scripts/smoke_test.py` | proxy, routing or upstream transport | blocking (desktop) |
| packaging | `.github/workflows/packaging.yml::installer` | installer or release changes | nightly |
| advisories | `cargo audit --file Cargo.lock`, `pnpm audit --prod` | dependency changes and nightly | PR warning / nightly |

A budget or layout limit may only be raised together with a measured
justification comment beside the constant
(`scripts/ui_budget_test.py::JS_TOTAL_MAX`, `scripts/ui_budget_test.py::CSS_TOTAL_MAX`).

Overview requires localized outcome words (`scripts/ui_layout_test.py::measure_surfaces`).
UI-32 checks both modes, HTTP 200 stream failures, read-only rendering and All activity,
then clears both fixtures in `finally` and restores Geek mode
(`scripts/ui_interaction/activity.py::case_ui32_overview_outcomes`, `scripts/ui_interaction/activity.py::OVERVIEW_RECENT`). UI-29 and UI-43 cover appearance persistence in the configuration document and its one-time migration (`scripts/ui_interaction/shell.py::case_ui29_appearance_persists_through_reload`, `scripts/ui_interaction/shell.py::case_ui43_legacy_appearance_migrates_once`).

UI-28 checks read-only standby usage; UI-33 checks failed reads and recovery
(`scripts/ui_interaction/activity.py::case_ui28_standby_usage_is_read_only`, `scripts/ui_interaction/page_feedback.py::case_ui33_page_feedback`). UI-28 expands the stray-client disclosure through its own block selector, so the ledger's remembered folds above it cannot change which disclosure the case toggles (`scripts/ui_interaction/activity.py::case_ui28_standby_usage_is_read_only`, `ui/src/pages/activity/Ledger.tsx::ActivityLedger`, `ui/src/pages/activity/Ledger.tsx::ClientRow`).
UI-34 uses a DOM focus walker for chart navigation (`scripts/ui_interaction/activity.py::case_ui34_chart_keyboard`, `scripts/ui_interaction/bridge.py#L1095-L1114`).
UI-36–38 cover [chart recovery](reference/ui-design-system.md#gates) in Chromium (`scripts/ui_interaction_test.py::CASES`). UI-39–41 cover the model list's batch bar: one save for a batch disable, one tier with decision models skipped and counted, and a batch delete whose confirmation lists the Auto Mode and vision references the save then clears (`scripts/ui_interaction/config_models.py::case_ui39_the_batch_bar_disables_several_models`, `scripts/ui_interaction/config_models.py::case_ui40_the_batch_bar_sets_one_tier_and_skips_decision_models`, `scripts/ui_interaction/config_models.py::case_ui41_batch_delete_lists_and_clears_references`).

The runner accepts one optional label substring such as `--only=UI-19` (`scripts/ui_interaction_test.py::select_cases`).
Invalid or empty selections, timeouts and incomplete cleanup return 2 (UNRUN), taking precedence over assertion and other driver failures (1)
(`scripts/ui_interaction_test.py::main`, `scripts/ui_interaction_test.py::timed_out`, `scripts/ui_interaction_test.py::report_problems`).

After building the UI, `python3 -B scripts/sub2api_ui_test.py` uses the isolated mock
to check saved panel type, HTTP-only check-in without NewAPI browser defaults and
direct-command account IDs (`scripts/sub2api_ui_test.py::case_sub2api_account`).

## What CI actually runs

CI runs on every pull request and on every push to `main` and `release` (`.github/workflows/ci.yml`).
This table lists what CI covers and what it does not.

| Gate | CI job | Blocking | Note |
|---|---|---|---|
| fmt | `core` | yes | |
| clippy (core, not `--all-targets`) | `core` | yes | narrower than Tier 1 |
| core tests | `core` | yes | `zroutery-core` only |
| workspace check | `desktop` | yes | |
| default-feature tests | `desktop` | yes | headless package excluded |
| whole-workspace tests | `desktop` | yes | `ml` forced by the headless package |
| feature matrix | `desktop` | yes | every manifest combination |
| smoke | `desktop` | yes | local fake upstream |
| UI build and unit tests | `reachability` | yes | |
| UI budget | `reachability` | yes | |
| UI overflow | `reachability` | yes | |
| shipped desktop binary | `reachability` | yes | `tauri build --no-bundle` proves the shipped target builds with the custom protocol, not the dev server |
| desktop without the learning stack | `reachability` | yes | `cargo check -p zroutery --no-default-features` |
| UI layout | — | **no** | local only |
| UI interaction | — | **no** | local only |
| MSRV check | `msrv` | yes | 1.90.0, locked, all targets |
| commit contract | `contracts` | yes | range check |
| validator self-tests (mutation, feature matrix) | `contracts` | yes | each tool's `--self-test` runs before its real gate |
| orchestration docs | `contracts` | self-test only | the gate is retired; `orch_docs_test.py --self-test` still runs as a validator self-test |
| command surface | `contracts` | yes | |
| docs checks | `contracts` | yes | anchors, index, impact |
| Rust advisories | `audit` | nightly; warning on PR | `continue-on-error` on pull requests |
| frontend advisories | `audit` | nightly; warning on PR | production dependencies only |
| installers | `packaging` / `installer` | nightly | Windows NSIS and MSI; install, reinstall and uninstall |

Consequences, stated rather than discovered:

- Keep helper-page navigation entries, tabs and the cutover advanced fold in sync
  with the local interaction driver when changing navigation (`scripts/ui_interaction/driver.py::open_page`).
- Diagnostic retries preserve caught and superseded errors (`scripts/ui_interaction_test.py::drive_attempt`, `scripts/ui_interaction/driver.py::audit_operation`).
- Provider and model rows put the row's aria-label on their inner open button, so the nested-rebase and rename cases find `.list-row [aria-label]` (`scripts/ui_interaction/config_models.py::case_ui1_nested_rebase`, `scripts/ui_interaction/config_models.py::case_ui23_rename_moves_the_references_it_changed`). The Auto Mode pool keeps the stored candidate id or alias in `.model-choice-id` beside the readable model summary, so the priority case reads the pool order it asserts (`scripts/ui_interaction/config_models.py::case_ui2_candidate_priority`). The takeover prerequisites case reads the same three text links from an available row and its setup drawer, clicks the client link to surface the configuration path, and the token link to reach Settings (`scripts/ui_interaction/takeover.py::case_ui42_takeover_prerequisites_are_shared_and_linkable`).
- UI-19 requires `Trip duration` to be the only enabled combobox in the
  decision model drawer and checks that the missing tier is explained
  (`scripts/ui_interaction/config_models.py::case_ui19_a_decision_provider_offers_its_own_settings`).
- The CI clippy row is not `--all-targets` and not workspace-wide. Tier 1 is the
  stricter contract.
- The advisory job is allowed to be red on a pull request by design; a red
  nightly is actionable, a red PR warning is information.

## Failure reporting

- Report the exact command, the exact failure name and whether the gate ran.
- A gate blocked by a missing toolchain, a browser that cannot start, or a
  network mirror is **unrun**, with the reason.
- Never fix a flaky gate by loosening its threshold, skipping a test or deleting
  an assertion. Fix the gate or quarantine it with an owner and a date in
  `docs/development/state.json`; `current_state.py` renders it into
  `current-state.md`.
- A known-red gate is listed in `current-state.md`; do not silently "fix" an
  unrelated red gate in a change that did not cause it.

## Documentation gates

- `docs_contracts.py` is the single entry point: it runs every documentation
  contract below, including `freshness_report.py --check`. Branch protection
  must require the `contracts` job (its documentation step is named
  `Documentation contracts`); a required status check keys on the job, not on a
  step name. `--no-range` is for local diagnosis only, never for CI.
- Validators use POSIX paths for portable document and ledger keys (`scripts/docs_sources.py::reverse_index`,
  `scripts/docs_verified.py::expected`, `scripts/docs_check.py::check_redirects`, `scripts/coverage_check.py::validate`).
- Source and review hashes normalize CRLF to LF across platforms (`scripts/docs_verified.py::source_hash`, `scripts/docs_review.py::document_sha`).
- `markdown_check.py` enforces fenced-code closure and table structure without
  a third-party parser.
- `docs_sources.py --check` resolves every `path::symbol` and `path#Lx` anchor in
  active documents, matching document paths portably across host separators
  (`scripts/docs_sources.py::reverse_index`).
- `docs_check.py` enforces manifest coverage, links, banners, size budgets and
  generated-file freshness. A zero-pending migration renders as complete rather
  than as an empty table. A path-like inline code span is resolved or
  redirected, every archived file must be reachable through `redirects.json`,
  and every Markdown link inside `docs/archive/` must resolve. A deleted module
  with no successor is allowed only through a `no-successor:<slug>` entry in
  `docs/archive/successors.json`.
- `coverage_check.py` requires every top-level Core module (public or private) to be owned, covered
  elsewhere, or explicitly unowned with a reason.
- `docs_check.py` validates `docs/docs.manifest.json` keys against
  `docs/docs.manifest.schema.json`, and banner authority/owner/verified-date
  against the manifest and ledger. It requires an ADR header (`Status`, `Date`, `Supersedes`), the
  `Context`/`Decision`/`Consequences`/`Sources` sections, and a resolvable
  `manifest.canonical[].home` anchor. `docs_contracts.py` also compares the
  executed step statuses with `state.json`; a state file that disagrees with an
  otherwise green run fails with the `record_state.py --no-range` repair
  command, while a red gate reports its own failure and is not repaired by
  recording it. A local check of the staged change passes
  `--base HEAD --include-staged`; the CI range check still covers the pushed
  commits. A zero or empty CI base
  prints a GitHub warning and leaves the range unverified; the final summary then
  says `local documentation contracts passed; range UNVERIFIED`, not
  `all passed`. An ADR `Date` must equal the file's first
  commit date (`git log --diff-filter=A --format=%cs`); `## Sources` needs at
  least one existing path or `path::symbol`.
- `invariant_check.py` requires every architecture invariant to name a real
  test anchor or an explicit `untested` reason; its self-test covers a non-test
  anchor. `current_state.py --self-test` rejects a hand edit.
- `current_state.py --check` fails when `current-state.md` is not the render of
  `state.json`; hand edits are not a source.
- `new_adr.py` creates the next ADR skeleton with the enforced header and
  sections; it is a generator, not a gate.
- `docs_sources.py` resolves definition-shaped symbols (fn/struct/enum/impl/
  const/mod, TOML/YAML keys, CSS custom properties, macro invocations), not
  arbitrary substrings. A Rust anchor of the form `path::Type::item` must
  resolve inside that type's `impl`/`enum`/`mod` block, and a URL on the line no
  longer hides the anchors beside it.
- `docs_verified.py --write` refreshes all source hashes and `verified_at` dates in `docs/verified.json`; `--check` requires exact citation coverage and current hashes
  (`scripts/docs_verified.py::write`, `scripts/docs_verified.py::check`, `scripts/docs_verified_test.py::VerifiedWriterTests`).
- A non-author session uses `docs_review.py --record` with `--doc` and `--note` (agent, model, session). Only selected review fields change:
  `reviewed_by`, `reviewed_at`, `reviewed_note`, `reviewed_sha` and a deterministic 3-5 sentence `sample` drawn from prose and bullets. Edits invalidate review;
  the last author cannot review (`scripts/docs_review.py::record`, `scripts/docs_review.py::_review_bytes`, `scripts/docs_review.py::sample`, `scripts/docs_review.py::check`).
- Both writers take the same nonblocking lock before reading and through atomic replacement. Contention fails; retry from fresh data.
  Unchanged results preserve bytes and mtime (`scripts/docs_ledger_lock.py::locked_ledger`, `scripts/docs_ledger_lock.py::commit_bytes`,
  `scripts/docs_ledger_lock.py::_commit_ledger`, `scripts/docs_review_test.py::ReviewWriterTests`, `scripts/docs_verified_test.py::VerifiedWriterTests`).
- `docs_rules.py` checks that every `docs/rules.json` machine rule names an
  executed `docs_contracts.py` step, and that every gated step is registered.
  The pre-commit hook counts as executable through its committed disk bits on
  POSIX and through its presence on Windows, where git runs hooks through its
  own shell regardless of a mode bit
  (`scripts/docs_rules.py::hook_is_executable`).
- `record_state.py` runs `docs_contracts.py --json` and writes the documentation
  gate status, `ran_at` and commit into `state.json`; it derives `head` from the
  latest code commit and `as_of` from the later of the UTC date and that commit
  date. `state_check.py` rejects a `head` with later code commits, an `as_of` before
  the `head` commit date, or one later than both today and the `head` commit date. Hand-filled doc statuses are not the source. `documentation contracts (local)` is the state truth;
  `documentation impact (range)` is not recorded in `state.json`; it runs both in CI and from the installed pre-commit hook, which stages the change into the range.
- Commit messages are checked by the CI range; no local `commit-msg` hook is
  installed. `state_check.py` also validates that every gate `commit` exists and
  is an ancestor of HEAD, and that `ran_at` is an ISO timestamp.
- `state_check.py` validates `state.json` against `state.schema.json`, including
  blocker dependencies/cycles and structured flaky/quarantine owner+review
  deadlines; an expired review date fails. Each gate declares `source`:
  `recorded` gates come from `record_state.py` and must carry `ran_at` and
  `commit`; `asserted` gates are hand-entered and are labelled as such in
  `current-state.md`.
- `docs_parity.py` checks that the three READMEs have matching headings, fences,
  images and source anchors; prose may differ, shape may not.
- `docs_check.py` compares `docs/verified.json` source content hashes with
  the current tree. A moved source means the document must be re-read.
- `freshness_report.py --check` fails when a cited source changed after the
  document's `reviewed_commit` and the document did not change in the same
  worktree or commit; otherwise the review point must be advanced.
  `--self-test` covers same-commit and worktree acceptance, advanced-baseline
  acceptance, source-only rejection and late-document rejection.
- `docs_impact.py` fails when a changed source file is cited by a document that
  did not change. There is no bypass flag; `--include-staged` is used by the
  pre-commit hook so an uncommitted documentation edit counts as changed.

## Optional maintainability report

`python3 -B scripts/godfile_report.py --format json` is manual. INFO/WARN/HIGH/EXEMPT
return 0; NUL input, incomplete scans and policy or I/O validation errors return 2;
unexpected failures remain nonzero
(`scripts/godfile_report.py::main`, `scripts/godfile_report.py::validate_policy`).

The report reads tracked Rust/Python/TS/TSX/JS/MJS/CSS files case-insensitively,
adding visible untracked files with `--include-untracked`. Exclusions name reasons;
empty scope is invalid (`scripts/godfile_report.py::inventory`, `scripts/godfile_policy.json::exclusions`).
HEAD/tree identify provenance; working-tree CR and CRLF normalize to LF
(`scripts/godfile_report.py::build_report`, `scripts/godfile_report.py::canonical_bytes`).

Five language cue sets are frozen. All 25 reviews (17 backend, 8 frontend) remain pending;
source drift keeps labels and requires re-review. All nine candidates are `not-exempt`
and retain their level (`scripts/godfile_policy.json::calibration`, `scripts/godfile_policy.json::review_provenance`,
`scripts/godfile_report.py::classify`, `scripts/godfile_report_test.py::PolicyTest`).

Metrics and test associations estimate scope, not coverage. Only a confirmed exemption
with owner, reviewer, reason, evidence, matching normalized source hash and valid
`expires_on` (YYYY-MM-DD, inclusive) changes risk. `--as-of` defaults to one local date
per run (`scripts/godfile_report.py::associations`, `scripts/godfile_report.py::classify`, `scripts/godfile_report.py::build_report`).
JS/TS module literals count only at verified syntax positions and serialize as a fixed marker
(`scripts/godfile_report.py::js_module_dependencies`).

Run `python3 -B -m unittest discover -s scripts -p godfile_report_test.py -v`
for focused tests and R1-R7 regressions (`scripts/godfile_report_test.py::ReviewRegressionTest`).

## See also

- [Architecture](architecture.md)
- [Workflow](WORKFLOW.md)
- [Current state](current-state.md)
- [Documentation standard](../DOCUMENTATION.md)
