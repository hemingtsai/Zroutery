# Implementation Contracts Reference

> Authority: reference · Owner: backend · Last verified: 2026-12-20 · Verified by: `cargo test --workspace --all-features --locked`

These are the boundaries a change must preserve. `AGENTS.md` links here; it does
not restate them.

## Module and wire boundaries

- Keep module boundaries and feature gates; a capability compiled by a feature is
  inert until requested (`crates/zroutery-core/Cargo.toml::default`,
  `src-tauri/Cargo.toml::default`).
- A dependency major is pinned by the crate that calls it
  (`crates/zroutery-core/Cargo.toml::dependencies`,
  `src-tauri/Cargo.toml::dependencies`); an API-breaking upgrade migrates the
  caller in the same change (`crates/zroutery-core/src/router/selection.rs::weighted_shuffle`). A dependency that only some targets can carry is
  gated by target, not by feature, so a Linux build never links it
  (`crates/zroutery-core/Cargo.toml`, `src-tauri/Cargo.toml`).
- Backend wire fields are `snake_case`; the Tauri argument mapping lives in the
  typed frontend contract (`ui/src/api.ts`).
- Configuration is declaration; runtime observations, credentials and historical
  accounting have separate owners (`crates/zroutery-core/src/config/app.rs::AppConfig`,
  `crates/zroutery-core/src/config/app.rs::AppearanceConfig`,
  `crates/zroutery-core/src/observation.rs::ObservationStore`,
  `src-tauri/src/secrets.rs::KeychainSecrets`). The scoped plugin path stores
  slot secrets in keyring chunks small enough to fit the platform's
  per-credential size limit and reassembles them when read
  (`src-tauri/src/secrets.rs::set_keyring_plugin`,
  `src-tauri/src/secrets.rs::get_keyring_plugin`).

## IPC

- Define the `api.ts` contract, implement Rust, then synchronize
  `ui/mock-bridge.ts`; its fixtures model the browser token-capture flow as a
  fixed phase sequence (`ui/mock/handlers/token-capture.ts::captureView`).
- The browser mock composes its command fixtures in `ui/mock-bridge.ts`; ML,
  plugin, imported-usage, takeover, migration, token-capture and local-history handlers live in `ui/mock/handlers/`. The imported-
  usage group owns source discovery and selection, preview/commit/cancel state,
  pending runs and imported totals, while the bridge entry retains unrelated
  command fixtures. It installs Tauri-compatible globals through a separate
  adapter
  (`ui/mock-bridge.ts::handlers`, `ui/mock/handlers/ml.ts::createMlHandlers`,
  `ui/mock/handlers/plugins.ts::createPluginHandlers`,
  `ui/mock/handlers/usage-imports.ts::createUsageImportHandlers`,
  `ui/mock/handlers/takeover.ts::createTakeoverHandlers`,
  `ui/mock/handlers/migration.ts::createMigrationHandlers`,
  `ui/mock/handlers/token-capture.ts::createTokenCaptureHandlers`,
  `ui/mock/handlers/local-history.ts::createLocalHistoryHandlers`,
  `ui/mock-runtime.ts::installMockRuntime`).
- Browser interaction cases use a separate bridge injected into a staged copy of
  the production build (`scripts/ui_interaction_test.py::stage_page`, `scripts/ui_interaction/bridge.py::HARNESS`).
  The runner treats [unsupported fixture commands](observability.md#activity-projection)
  as case failures even when the page handles the rejection
  (`scripts/ui_interaction/driver.py::CommandAudit`, `scripts/ui_interaction_test.py::drive_attempt`).
  The ordered case registry covers the takeover prerequisites shared by an
  available row and its setup drawer, and the one-time appearance migration
  (`scripts/ui_interaction_test.py::CASES`, `scripts/ui_interaction/takeover.py::case_ui42_takeover_prerequisites_are_shared_and_linkable`, `scripts/ui_interaction/shell.py::case_ui43_legacy_appearance_migrates_once`).
  Sub-area navigation opens the selected area through its task door; the cutover
  record, which has no tab of its own, opens through the advanced fold
  (`scripts/ui_interaction/driver.py::open_page`).
- The takeover group keeps its per-agent status, adoption/release transitions,
  client-menu preview and fingerprint-checked apply together; its real-entry
  integration test records full responses and both resolved and rejected calls
  (`ui/mock/handlers/takeover.ts::createTakeoverHandlers`,
  `ui/src/mockTakeover.integration.test.ts#L125-L132`). Its browser fixture also models the four declared-client commands over a seeded list, with a fingerprint-checked apply and an adopted-only release (`scripts/ui_interaction/bridge.py::pluginPreview`, `scripts/ui_interaction/bridge.py::pluginFingerprint`).
- The migration group returns fresh fixed status, previews, apply and rollback
  responses; apply ignores its inputs, rollback always succeeds, and the status
  stays completed. Its real-entry baseline test checks full responses and fresh
  references without claiming Rust refusal or state-transition coverage
  (`ui/mock/handlers/migration.ts::createMigrationHandlers`,
  `ui/src/mockMigration.integration.test.ts::FIXTURE_COMMANDS`,
  `ui/src/mockMigration.baseline.json::trace`,
  `ui/src/mockMigration.baseline.json::freshValues`).
- The token-capture group owns the per-account fixed phase sequence and completion
  cleanup, reading and persisting configuration through the bridge's callbacks.
  Its pinned legacy test compares complete responses, refusals, cancellation,
  restarts, account isolation, configuration publication and fresh references
  against the baseline; it does not cover the current entry, browser or credential store
  (`ui/mock/handlers/token-capture.ts::createTokenCaptureHandlers`,
  `ui/src/mockTokenCapture.integration.test.ts::FIXTURE_COMMANDS`,
  `ui/src/mockTokenCapture.baseline.json::trace`,
  `ui/src/mockTokenCapture.baseline.json::configs`).
- Import preview ranges project only valid `from` and `until` fields. Existing
  primary and legacy pending previews are sanitized before reads or later writes;
  legacy previews still cannot publish facts that were never stored
  (`ui/mock/handlers/usage-imports.ts::projectImportRange`,
  `ui/mock/handlers/usage-imports.ts::migrated`,
  `ui/src/mockP1Boundaries.integration.test.ts#L35-L78`).
- Synthetic check-in observations belong to an account generation, identity
  revision and probe kind. The shared configuration writer invalidates removed
  or changed scopes only after storage succeeds; switching probes leaves the
  backend-owned binding unchanged and does not reuse the previous check-in as a
  new success (`ui/mock/handlers/accounts.ts::checkinScope`,
  `ui/mock/handlers/accounts.ts::configPublished`,
  `ui/mock-bridge.ts::configContext`,
  `ui/src/mockP1Boundaries.integration.test.ts#L80-L135`).
- Register commands in both the handler and the app manifest
  (`src-tauri/src/lib.rs::generate_handler`,
  `src-tauri/build.rs::APP_COMMANDS`).
- Grant only the required capabilities
  (`src-tauri/capabilities/default.json::permissions`).

The dev browser mock registers `trip_model_health` as an explicitly unsupported
operation: its fixed refusal performs no health mutation and logs no arguments
(`ui/mock-bridge.ts::handlers`, `ui/src/mockDev109.integration.test.ts#L1-L32`).

## Request lifecycle

- Resolve the inference URL from the same outbound dialect used by the encoder
  and recheck the selected address before sending a planned request
  (`crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`,
  `crates/zroutery-core/src/upstream/encode.rs::encode_for_mode`,
  `crates/zroutery-core/src/server/pipeline/credentials.rs::validate_execution`).
- Keep each `upstream_urls` edit scoped to its protocol in the versioned save
  and preserve inheritance in the browser fixture
  (`ui/src/pages/providers/upstreamUrls.ts::setUpstreamUrl`,
  `ui/src/api/commands.ts::saveConfig`, `ui/mock-bridge.ts::handlers`).
- Preserve request/attempt identity and exactly one terminal settlement
  (`crates/zroutery-core/src/server/pipeline/lifecycle.rs::RequestLifecycle`,
  `crates/zroutery-core/src/outcome/mod.rs::Outcome`).
- A failed attempt's known cost remains recorded; unknown usage, price or balance
  is not a measured zero (`crates/zroutery-core/src/accounting.rs::RequestAccounting`,
  `crates/zroutery-core/src/outcome/attempt.rs::Attempt`).
- Cache read/write tokens are subsets of input; reasoning tokens are inside
  output. Monetary totals keep currencies and non-equivalent units separate
  (`crates/zroutery-core/src/ir/mod.rs::Usage`,
  `crates/zroutery-core/src/billing.rs::CostTotals`).
- Retain native protocol semantics, capability evidence and explicit reasoning
  controls (`crates/zroutery-core/src/ir/mod.rs::ChatRequest`,
  `crates/zroutery-core/src/protocol/reasoning_bridge.rs::encode_effort`).
- A local persistence failure is terminal; it must not replay an upstream or tool
  action that already executed
  (`crates/zroutery-core/src/server/pipeline/lifecycle.rs::RequestLifecycle`).
- Gateway auto review must use the exact pending tool input and retain client
  deny/ask and hard-policy boundaries. A missing/uncertain/truncated verdict is
  never an approval, and review spend has a separate attempt identity
  (`crates/zroutery-core/src/server/pipeline/safeguards/context.rs::REVIEW_POLICY`,
  `crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::parse_response`,
  `crates/zroutery-core/src/accounting.rs::AttemptFact`).

## Plugin boundary

- Declarations are data: `crates/zroutery-plugin-api` holds the manifest,
  capability and transport contracts and executes nothing; the host
  (`crates/zroutery-plugin-host`) owns grants, install, activation and the OS
  sandbox; the worker (`crates/zroutery-plugin-worker`) is a separate restricted
  process.
- The Core bridge maps verified declarations onto existing codecs, `Upstream` and
  settlement (`crates/zroutery-core/src/plugin/mod.rs`); a plugin provider is a
  `PluginBinding`, never a new `ProviderKind`.
- The shell is the broker and keeps plugin credentials scoped
  (`src-tauri/src/plugins/mod.rs`).

## Client takeover

- Preserve unrelated edits, support preview and stale-file detection, and make a
  release apply the computed conflict resolution
  (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`).
- Takeover publishes exact model ids alongside usage classes; an exact selection
  writes `model` and restores the previous client default, and the OpenCode
  adapter excludes dotted ids (`src-tauri/src/state/takeover.rs`,
  `crates/zroutery-core/src/agent_takeover/gateway.rs`).
- File-writing tests run against isolated temporary roots; multi-file writes use
  the recoverable transaction (`crates/zroutery-core/src/file_transaction.rs::commit`).
- The plugin-declared client commands are a thin IPC boundary over the free
  functions in `src-tauri/src/plugins/clients.rs`: arguments are mapped, the file
  work runs on the blocking pool, and a successful apply or release announces
  the configuration change
  (`src-tauri/src/plugins/client_commands.rs::plugin_client_apply`,
  `src-tauri/src/plugins/client_commands.rs::plugin_client_release`,
  `src-tauri/src/plugins/clients.rs::plugin_client_apply`).

## Platform and UI

- Sub2API panel selection uses the account's existing `probe_kind` field;
  its localized choice and token hint stay in the provider account editor,
  whose inference-key note uses the shared native input styling and whose
  empty account views use the shared EmptyState and a failed key write stays in
  the save banner rather than an error toast (`ui/src/pages/providers/AccountSection.tsx::AccountSection`).
- Use platform-specific dependencies for native features; preserve Windows,
  macOS and Linux target boundaries (`src-tauri/Cargo.toml`).
- A model-health action is a router runtime action, not a configuration write:
  `trip_model_health` and `reset_model_health` return a fresh snapshot through
  the `run(..., "observe")` path instead of the config-save queue
  (`ui/src/pages/Models.tsx`, `ui/src/api/commands.ts::tripHealth`,
  `src-tauri/src/commands/routing.rs::trip_model_health`).
- Batch edits on the models page are ordinary configuration writes through the
  one save queue: each action commits once over the checked entries, matched by
  provider and upstream name rather than row position, and a delete detaches the
  Auto Mode and vision references in the same commit
  (`ui/src/pages/Models.tsx::Models`,
  `ui/src/pages/models/references.ts::detachModelReferences`).
- UI changes follow the design system
  (`docs/development/reference/ui-design-system.md`); keep the English key set
  authoritative and the entries it inherits, with the placeholder variables each
  key interpolates, synchronized - one text shared by several contexts keeps one
  key - with a unit gate over the three dictionaries, and
  update layout/interaction
  fixtures when structure changes (`ui/src/i18n.tsx`,
  `ui/src/i18n/en.ts`, `ui/src/i18n/zh.ts`, `ui/src/i18n.zhTW.ts`,
  `ui/src/i18n.placeholder.test.ts::variables`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| a command is registered but not granted | capability drift | `scripts/command_surface_test.py` fails the surface |
| the frontend contract drifts from Rust | `api.ts` not synchronized | fix the contract and the mock bridge |
| a local write fails after an upstream action | persistence failure | terminal failure; never replay (`crates/zroutery-core/src/server/pipeline/lifecycle.rs::RequestLifecycle`) |

## Not implemented

- No per-command behaviour page; the IPC pattern and command-surface gate cover registration.
- No automatic extraction of contracts from code.

## Sources

- `crates/zroutery-core/Cargo.toml::default`
- `src-tauri/Cargo.toml::default`
- `ui/src/api.ts`
- `ui/mock-bridge.ts::handlers`
- `ui/mock-runtime.ts::installMockRuntime`
- `src-tauri/src/lib.rs::generate_handler`
- `src-tauri/build.rs::APP_COMMANDS`
- `src-tauri/capabilities/default.json::permissions`
- `crates/zroutery-core/src/config/app.rs::AppConfig`
- `crates/zroutery-core/src/observation.rs::ObservationStore`
- `src-tauri/src/secrets.rs::KeychainSecrets`
- `crates/zroutery-core/src/server/pipeline/lifecycle.rs::RequestLifecycle`
- `crates/zroutery-core/src/outcome/mod.rs::Outcome`
- `crates/zroutery-core/src/accounting.rs::RequestAccounting`
- `crates/zroutery-core/src/outcome/attempt.rs::Attempt`
- `crates/zroutery-core/src/ir/mod.rs::Usage`
- `crates/zroutery-core/src/billing.rs::CostTotals`
- `crates/zroutery-core/src/ir/mod.rs::ChatRequest`
- `crates/zroutery-core/src/protocol/reasoning_bridge.rs::encode_effort`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`
- `crates/zroutery-core/src/file_transaction.rs::commit`
- `ui/src/i18n.tsx`
- `ui/src/i18n/en.ts`
- `ui/src/i18n/zh.ts`
- `ui/src/i18n.zhTW.ts`
- `crates/zroutery-plugin-api/src/lib.rs`
- `crates/zroutery-plugin-host/src/lib.rs`
- `crates/zroutery-plugin-worker/src/main.rs`
- `crates/zroutery-core/src/plugin/mod.rs`
- `src-tauri/src/plugins/mod.rs`
- `src-tauri/src/state/takeover.rs`
- `crates/zroutery-core/src/agent_takeover/gateway.rs`
