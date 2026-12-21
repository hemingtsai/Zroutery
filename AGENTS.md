# Repository guidance

> Authority: normative · Owner: docs · Last verified: 2026-12-19 · Verified by: `scripts/docs_check.py`

Read [state.json](docs/development/state.json) first: it is the recorded truth,
validated by `state.schema.json`; each gate says whether it is `recorded` by a
run or `asserted` by hand. [current-state.md](docs/development/current-state.md)
is its rendered view. If this file and the state disagree, the state wins for
facts; this file wins for permission and process.

- Start with [state.json](docs/development/state.json) and
  [current-state.md](docs/development/current-state.md); they are the current facts.
- This file owns permission and process; [DOCUMENTATION.md](docs/DOCUMENTATION.md)
  owns document rules; [verification.md](docs/development/verification.md) owns
  gates; [INDEX.md](docs/INDEX.md) owns navigation.
- Before changing code, inspect the citation index with
  `python3 -B scripts/docs_sources.py --index`. Before committing, compute the
  affected set with `python3 -B scripts/docs_impact.py --base <start> --head
  HEAD`; add `--include-staged` to read staged edits.
- Before committing, follow Definition of done below.

## Definition of done

Before each commit run
`python3 -B scripts/docs_contracts.py --include-staged --base HEAD`,
`python3 -B scripts/current_state.py --check` and
`python3 -B scripts/commit_contract_test.py --base origin/main --head HEAD`;
`--base HEAD --include-staged` checks the staged change locally, while the CI
range check covers the pushed commits. A red gate is fixed in the document or
trigger; if the state differs, run
`python3 -B scripts/record_state.py --no-range` and commit it. Tier 1 in
[verification.md](docs/development/verification.md) must be green or explicitly
reported as unverified. Never weaken a gate or use `--no-verify`.

## Layout

- `crates/zroutery-core/`: protocol codecs, routing, accounts, accounting, storage, optional ML.
- `src-tauri/`: lifecycle, native integrations, credential store, IPC commands.
- `crates/zroutery-headless/`: the same Core and desktop state without a GUI.
- `ui/`: React/TS. Interface mode and theme are configuration fields read from the snapshot, not local storage; the skin keeps its own storage (`crates/zroutery-core/src/config/app.rs::AppearanceConfig`, `ui/src/appearance.ts::resolveAppearance`). Provider URL previews mirror `crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url` (`ui/src/pages/providers/upstreamUrls.ts::requestUrl`). Mock groups use `ui/mock-runtime.ts::installMockRuntime`
  (`ui/mock/handlers/usage-imports.ts::createUsageImportHandlers`, `ui/mock/handlers/takeover.ts::createTakeoverHandlers`, `ui/mock/handlers/migration.ts::createMigrationHandlers`, `ui/mock/handlers/token-capture.ts::createTokenCaptureHandlers`, `ui/mock/handlers/local-history.ts::createLocalHistoryHandlers`, `ui/mock/handlers/accounts.ts::createAccountHandlers`, `ui/mock/handlers/gateway.ts::createGatewayHandlers`, `ui/mock/handlers/newapi.ts::createNewapiHandlers`, `ui/mock/handlers/deep-link.ts::createDeepLinkHandlers`).
- `docs/`: current documentation; `docs/archive/` is history, never current fact.

## Non-negotiables

1. Never persist upstream secrets or request bodies in configuration, history,
   diagnostics, fixtures or reports.
2. Never weaken, skip, delete or re-threshold a test, gate, mutation or budget to
   make a result green. Fix the code or report the gate.
3. Do not reset, stash, reformat or overwrite another worker's files. Check the
   branch, working tree and staged changes before editing.
4. Commit when the change is verified and scoped to one file or one module.
   Leave local runtime configuration and running gateways alone. A development
   build is not an authorized deployment.
5. Dependency changes and release/signing decisions need human approval.

## Other agents

- Respect ownership: `crates/` and `src-tauri/` are backend; `ui/` is frontend.
- Shared files need coordination: `AGENTS.md`, `docs/development/verification.md`,
  `docs/INDEX.md`, `docs/development/state.json`, `docs/verified.json`, the
  manifests, `Cargo.lock`, `ui/src/api.ts` and `ui/src/api/`, `ui/mock-bridge.ts`,
  the three i18n dictionaries and fixtures.
- Re-read a shared file immediately before patching it; stage explicit paths; one
  owner publishes commits at a time. Delegate only when authorized.

## Delegation

- A subagent receives this file only when its session mounts
  `dsh-agent-instructions`: the `standard`, `ptc` and `cordis` presets do,
  `minimal` does not. Keep repository work on a mounted preset and keep the
  child's `cwd` inside the project root.
- Require a receipt before accepting delegated work. The child runs
  `python3 -B scripts/agent_brief.py` and returns its JSON; the parent runs it
  too and compares `agents_sha256`, `state_sha256`, `head`, `state_head`,
  `recorded_gates` and `dod_quote`. A missing or mismatched receipt means the
  child did not read the guidance; reject the result.
- The receipt proves exposure, not compliance. Delegated work still passes
  `docs_contracts.py` and a review recorded in a session other than its author's.
- A subagent outside this harness, or under a preset without the instruction
  plugin, reads `AGENTS.md` (or `CLAUDE.md`) and returns the same receipt.

## Implementation contracts

[reference/implementation-contracts.md](docs/development/reference/implementation-contracts.md)
owns the IPC, lifecycle, takeover, platform and UI boundaries. This entry does
not restate them; plugin capability grants
(`src-tauri/capabilities/default.json`) must stay equal to the
`generate_handler!` list (`scripts/command_surface_test.py`); a feature-gated entry stays granted (`src-tauri/src/lib.rs::generate_handler`).

## Documentation is part of the change

- Every change updates every affected document in the same change. The affected
  set is computed: `python3 -B scripts/docs_impact.py --base <start> --head HEAD`
  (add `--include-staged` for staged edits). There is no `none` bypass; fix the
  manifest or citation if a trigger is wrong.
- Every factual sentence in a normative or reference document cites a source
  read in the same change (`path::symbol` or `path#Lx`). Old documents are leads,
  never sources. See [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md).
- A documentation change is reviewed in a session other than the author's; the
  reviewer records it with `docs_review.py --record ... --note ...`, and the
  author does not record its own review.
- Do not open GitHub Issues proactively. Report findings to the user; open an
  Issue only when explicitly asked. An audit that yields a decision writes an
  ADR; one that yields a durable fact updates the relevant document.
- `state.json` may carry a one-line status projection; `current_state.py`
  renders it. A finding is reported to the user, not filed unless asked.
- Node status, the evidence registry and execution records are archived legacy
  history. Do not add records there.

## Verification

Gate definitions and the toolchain live in
[verification.md](docs/development/verification.md). `state.json` records the
current status and the command used for that snapshot; it does not redefine the
gate.

- Resolve the CI compiler first; `verification.md` names the resolver, and the
  resolver prints the version and refuses a drifted toolchain. `1.90.0` is the
  separate MSRV check.
- Tier 1 blocks every change. Tier 2 is surface-specific; `verification.md` says
  which rows block a CI job and which are local-only.
- A gate that cannot run, or times out, is **unrun**, never a pass. Record it.
- A known-red gate is in `current-state.md`; report it, do not silently fix an
  unrelated red gate.

## Commits

- Commit when the change is verified; do not wait to be asked.
- Commit with the local machine's configured Git identity: the human GitHub
  account's username and email. Never invent an author name or email, and do not
  let a tool or fixture override it; use another identity only when the user
  names it explicitly.
- One file or one module per commit; independently understandable and green.
- Format: `<type>(<scope>): <imperative summary>`, lowercase, at most 72
  characters. `scripts/commit_contract_test.py` is authoritative.
- Validate the range: `python3 -B scripts/commit_contract_test.py --base <start> --head HEAD`.
  There is no local commit-msg hook; the commit being created is validated by CI
  over the pushed range, so this check covers the commits already made.
- Plans, test transcripts and delivery status belong in `docs/development/` or
  the conversation, never in commit subjects or long bodies.

## Stop and report

Stop instead of guessing when a gate fails for an unrelated reason, the required
toolchain/browser/network is unavailable, a citation cannot be resolved, a
document contradicts the code, or a dependency/release/ownership decision is
needed. Report what ran, what did not, and the exact failure. A green local unit
run is not a full green.
