# IPC Reference

> Authority: reference · Owner: frontend · Last verified: 2026-12-20 · Verified by: `scripts/command_surface_test.py`

The webview calls Rust through Tauri commands (`ui/src/api/commands.ts::api`, `src-tauri/src/lib.rs::generate_handler`).

## What it does

- The frontend invokes commands by name through a typed wrapper (`ui/src/api/commands.ts::invokeCommand`).
  The public `api.ts` facade re-exports commands, events, helpers and wire types
  (`ui/src/api.ts#L1-L5`, `ui/src/api/commands.ts::api`).
- Rust registers command handlers in one `generate_handler!` list
  (`src-tauri/src/lib.rs::generate_handler`) and declares the same names in the
  build-time app manifest (`src-tauri/build.rs::APP_COMMANDS`).
- The `commands` namespace keeps handler paths flat by re-exporting handlers from private domain modules
  (`src-tauri/src/commands/mod.rs::usage`, `src-tauri/src/lib.rs::generate_handler`).
- Tauri turns each declared command into an `allow-<command>` permission; the
  capability files grant them per window
  (`src-tauri/capabilities/default.json::permissions`,
  `src-tauri/capabilities/tray-panel.json::permissions`).

## Invariants

1. **The handler list and the app manifest are kept equal by hand.** A command
   registered but not declared is refused at the IPC boundary; a command
   declared without a registered handler has no implementation to invoke. No
   script compares the two lists (`src-tauri/build.rs::APP_COMMANDS`,
   `src-tauri/src/lib.rs::generate_handler`); the gate covers the frontend
   contract and the capability grants instead
   (`scripts/command_surface_test.py::main`).
2. **Capabilities grant exactly what is registered.** Every app command gets a
   grant in `default.json`; the tray panel gets only its read/action subset. A
   registered command with no grant is unreachable; a grant with no command is
   stale (`src-tauri/capabilities/default.json::permissions`).
3. **Feature-gated commands are declared unconditionally.** `APP_COMMANDS` is the
   union over all features, not the current build; feature gates live in
   `lib.rs`, not in the permission list (`src-tauri/build.rs::APP_COMMANDS`).
4. **A call that depends on a build capability is guarded by state, not by a
   build flag.** Plugin commands are registered and granted unconditionally; the
   plugin API and host are unconditional dependencies (`src-tauri/Cargo.toml`),
   so a build without the `plugin` feature still lists and activates installed
   packages, except the plugin client takeover handlers, which are gated in
   `generate_handler!` and granted anyway (`src-tauri/src/plugins/client_commands.rs::plugin_client_list`).
   The instance and credential commands answer
   `unsupported_host_service` in that build, and per-installation availability
   (`sandbox_available`, `diagnostic`) comes from `list_plugins`
   (`src-tauri/src/plugins/credentials.rs`, `src-tauri/src/plugins/views.rs::PluginInstallation`, `src-tauri/src/plugins/commands.rs`).
5. **JavaScript argument keys use camelCase; Rust command parameters use
   snake_case.** Tauri maps between these naming conventions. Do not
   rename one side without the other
   (`ui/src/api/commands.ts::api`,
   `src-tauri/src/commands/accounts.rs::set_provider_enabled`).
6. **The snapshot omits the gateway token.** It reports only a hint; explicit
   commands reveal the token or copy it directly to the clipboard
   (`src-tauri/src/state/snapshot.rs::snapshot`,
   `src-tauri/src/commands/desktop.rs::reveal_token`,
   `src-tauri/src/commands/desktop.rs::copy_token`).
7. **Errors are strings.** The shared command result uses `String` for its error
   type; for example, the activity command maps a blocking task join failure to
   that type (`src-tauri/src/commands/mod.rs::Cmd`,
   `src-tauri/src/commands/usage.rs::get_activity`).

## Command groups

| Group | Examples | Notes |
|---|---|---|
| Snapshot and activity | `get_snapshot`, `get_activity` | dashboard polling; the activity read runs on the blocking pool (`src-tauri/src/commands/desktop.rs::get_snapshot`, `src-tauri/src/commands/usage.rs::get_activity`) |
| Model health | `reset_model_health`, `trip_model_health` | router runtime actions, not configuration writes: `trip_model_health` takes a bounded `cooldownSecs` (60–604800) and refuses the model until the window expires; `reset_model_health` releases the trip and any breaker state early (`src-tauri/src/commands/routing.rs::trip_model_health`, `src-tauri/src/commands/routing.rs::reset_model_health`) |
| Usage and imported history | `get_usage_sources`, `preview_usage_history_import`, `commit_usage_history_import`, `cancel_usage_history_import` | the local usage summary and day series include imported totals when runtime storage is available; preview stages a snapshot for publication or discard (`src-tauri/src/commands/usage.rs::get_usage_sources`, `src-tauri/src/commands/imports.rs::preview_usage_history_import`, `src-tauri/src/commands/imports.rs::commit_usage_history_import`, `src-tauri/src/commands/imports.rs::cancel_usage_history_import`) |
| History queries and export | `query_usage_history`, `query_imported_history`, `export_imported_history`, `clear_imported_usage_scoped` | local and imported records have separate paginated queries; the imported export uses the imported-history query. Scoped imported-history clearing supports source, instance and client only, so Activity previews that exact scope and its count before confirmation; its other browse filters do not constrain deletion (`src-tauri/src/commands/usage.rs::query_usage_history`, `src-tauri/src/commands/imports.rs::query_imported_history`, `src-tauri/src/commands/imports.rs::export_imported_history`, `src-tauri/src/commands/imports.rs::clear_imported_usage_scoped`, `crates/zroutery-core/src/history_import/mod.rs::ImportClearScope`, `ui/src/pages/activity/importClear.ts::importedClearConfirmation`) |
| Credentials and configuration | `save_config`, `set_provider_key`, `clear_provider_key` | keys go to the credential store, not the document |
| Learning stack | `get_ml_status`, `get_ml_shadow`, `run_ml_promotion_round` | feature `ml`; gated by `ml_available` |
| Accounts | `reconcile_accounts`, `set_account_key`, `set_account_inference_key` | feature `account`; panel token and inference keys are separate |
| NewAPI panel | `preview_newapi_pricing`, `import_newapi_pricing` | prices can be adopted as scoped fallback estimates, not as proof of the billed group (`src-tauri/src/commands/newapi.rs::preview_newapi_pricing`, `src-tauri/src/commands/newapi.rs::apply_newapi_prices`) |
| CC Switch configuration | `ccswitch_preview`, `ccswitch_import` | preview and import use the same planning rule; import skips providers already configured (`src-tauri/src/commands/ccswitch.rs::draft_preview`, `src-tauri/src/commands/ccswitch.rs::ccswitch_import`) |
| Check-in and token capture | `start_checkin`, `start_token_capture`, `complete_token_capture` | check-in needs `account-maint`; `api_checkin` also needs `newapi`; token capture needs `account-maint` + `account`; browser-driven |
| Migration and takeover | `migration_previews`, `migration_apply`, `takeover_adopt` | file-writing; preview and fingerprint required |
| Plugins | `list_plugins`, `reload_plugins`, `inspect_plugin_package`, `install_plugin_package`, `activate_plugin`, `disable_plugin`, `remove_plugin`, `update_plugin`, `rollback_plugin`, `get_plugin_themes`, `render_plugin_ui`, `invoke_plugin_ui_action`, `enter_safe_appearance`, `instantiate_plugin_provider`, `store_plugin_credential`, `clear_plugin_credential`, `get_plugin_credential_status`, `plugin_client_list`, `plugin_client_preview`, `plugin_client_apply`, `plugin_client_release` | registered and granted unconditionally, except the plugin client takeover group, which is registered only under the `plugin` feature (`src-tauri/src/plugins/client_commands.rs::plugin_client_list`); lifecycle commands work without the `plugin` feature; the instance and credential commands in `credentials.rs` answer `unsupported_host_service` in that build; `reload_plugins` re-runs worker discovery, the sandbox check and one AppContainer profile cleanup in-process (`src-tauri/src/plugins/views.rs::reload_state`) |
| Tray panel | `get_tray_snapshot`, `tray_set_gateway_running` | second capability file, minimal surface |

The command-surface gate scans the `api.ts` facade and recursively scans its
TypeScript modules, so splitting the bridge does not narrow command,
feature-guard, or ACL checks (`scripts/command_surface_test.py::api_sources`,
`scripts/command_surface_test.py::audit`).

The account wire type accepts `probe_kind: sub2api`; direct check-in retains the
existing provider/account arguments and command, selecting the adapter from the
saved account declaration (`ui/src/api/types/accounts.ts::Account`,
`src-tauri/src/checkin_commands.rs::api_checkin_once`).
Provider-key set and clear retain their command arguments and serialize native
credential writes with account-result publication
(`src-tauri/src/commands/accounts.rs::Desktop::write_provider_key`).

The versioned `save_config` carries optional `providers[].upstream_urls` alongside `base_url` and `api_surface`
(`ui/src/api/types/config.ts::Provider`, `ui/src/api/types/config.ts::ProviderUpstreamUrls`, `ui/src/api/commands.ts::saveConfig`, `src-tauri/src/commands/desktop.rs::save_config`).
The mock rejects malformed overrides before publication and omits an all-blank object
(`ui/mock-bridge.ts::handlers`, `ui/src/pages/providers/upstreamUrls.ts::validOverrides`, `ui/src/mockP1Boundaries.integration.test.ts#L136-L156`).

Auto server review adds no command or window capability: configuration uses
the existing typed save path with `server_review` and the total review timeout,
and usage attempts expose optional parent IDs and per-iteration quotes
(`ui/src/api/types/config.ts::ClassifierConfig`, `ui/src/api/types/usage.ts::UsageAttempt`,
`ui/src/api/types/usage.ts::UsageIteration`, `ui/src/api/types/accounts.ts::RateQuote`). The browser mock declares the server-review defaults without inventing measured review usage
(`ui/mock-bridge.ts::appConfig`, `ui/mock-bridge.ts::handlers`), and models the
browser token-capture flow as a fixed phase sequence
(`ui/mock/handlers/token-capture.ts::captureView`).

The browser mock installs Tauri invoke and callback globals through a separate runtime adapter
(`ui/mock-runtime.ts::installMockRuntime`).

In UI-16 the provider picker receives an empty `list_plugins` array
(`scripts/ui_interaction/bridge.py#L352-L354`, `scripts/ui_interaction/shell.py::case_ui16_a_build_without_the_opencode_stack_offers_its_kinds`,
`ui/src/plugins/provider.tsx::PluginProviderPicker` (errors through shared Failure), `ui/src/api/commands.ts#L39`).
The development mock clones its plugin list. The desktop reads installations from the plugin manager
(`ui/mock/handlers/plugins.ts::createPluginHandlers`, `src-tauri/src/plugins/commands.rs::list_plugins`). The plugin provider drawer's credential slots keep the typed secret until the store accepts it, say they are saving in place while the queue writes, and repeat a failure beside the slot that caused it; a write dropped behind another failure borrows the queue's message (`ui/src/plugins/provider.tsx::CredentialSlot`, `ui/src/plugins/provider.tsx::credentialFeedback`).
UI-29 drives the Settings Appearance theme Segment and Skin combobox, then
reloads the saved document and checks theme, skin and accent persistence; UI-43
checks the one-time local-storage migration (`scripts/ui_interaction/shell.py::case_ui29_appearance_persists_through_reload`, `scripts/ui_interaction/shell.py::case_ui43_legacy_appearance_migrates_once`). UI-9 opens the cutover record through the advanced fold and scopes its run button to `[data-panel="cutover"]` (`scripts/ui_interaction/shell.py::case_ui9_confirm_dialog_takes_focus_and_gives_it_back`).

The bridge entry composes the registered command map from ML, plugin, imported-
usage, takeover, migration, token-capture and local-history fixture groups. The imported-usage group models source
discovery and the preview/commit/cancel lifecycle, pending imports and imported
totals for Activity. The takeover group models per-agent status, adoption and
release, plus client-menu preview and fingerprint-checked apply. Commands outside those groups still reject as unknown when no fixture is registered; the takeover group also models the declared clients' list/preview/apply/release over a seeded list (`scripts/ui_interaction/bridge.py::pluginPreview`).
Current-entry tests check command maps and behavior; historical baseline tests
instead exercise the pinned `ui/src/test-fixtures/p5-legacy/mock-bridge.ts`
(`ui/mock-bridge.ts::handlers`, `ui/mock/handlers/ml.ts::createMlHandlers`, `ui/mock/handlers/plugins.ts::createPluginHandlers`,
`ui/mock/handlers/usage-imports.ts::createUsageImportHandlers`, `ui/mock/handlers/takeover.ts::createTakeoverHandlers`,
`ui/mock/handlers/migration.ts::createMigrationHandlers`, `ui/mock/handlers/token-capture.ts::createTokenCaptureHandlers`,
`ui/mock/handlers/local-history.ts::createLocalHistoryHandlers`,
`ui/src/mockUsageImports.integration.test.ts#L45-L45`,
`ui/src/mockTakeover.integration.test.ts#L125-L132`,
`ui/src/api/types/usage.ts::UsageImportPreview`,
`ui/src/api/types/operations.ts::TakeoverView`,
`src-tauri/src/commands/imports.rs::preview_usage_history_import`,
`src-tauri/src/takeover_commands.rs::takeover_status`,
`ui/src/pages/Activity.tsx::Activity`). Imported-history query, archive-text export,
clear and scoped clear are modeled; file saving explicitly refuses without a save adapter
(`ui/mock/handlers/usage-imports.ts::createUsageImportHandlers`, `ui/src/mockUsageImports.current.integration.test.ts#L242-L298`).
The pinned legacy test checks its former omissions, full responses and pending-clear
transition; it does not cover the current entry (`ui/src/mockUsageImports.integration.test.ts#L42-L45`,
`ui/src/mockUsageImports.integration.test.ts#L60-L238`).

The four Cutover fixtures return fresh objects and arrays on each call. Apply ignores the agent and
fingerprint. Rollback always succeeds. Neither changes the completed status. The fixtures omit Rust's
refusal conditions and migration state transitions (`ui/mock/handlers/migration.ts::createMigrationHandlers`,
`ui/src/pages/Cutover.tsx::Cutover`). The real-entry test compares the full 15-call trace, exact migration
command keys, unknown-command rejection and fresh references against the captured baseline
(`ui/src/mockMigration.integration.test.ts::FIXTURE_COMMANDS`,
`ui/src/mockMigration.baseline.json::trace`, `ui/src/mockMigration.baseline.json::freshValues`).

Cutover localizes recognized `blocked_reason` strings and displays unknown
messages verbatim; its labels resolve through the shared interface key set (`ui/src/i18n/en.ts::en`). Unreferenced interface keys, including the retired credential and balance error-toast copy, are dropped from all three dictionaries (`ui/src/i18n/en.ts::en`, `ui/src/saveFeedback.test.tsx#L139-L182`). Plan availability still depends on the original reason and
steps. The record offers rollback beside the snapshot only when `state` is
`failed` and `has_snapshot` is true; a failed read is one page alert with a re-read action, the step table scrolls inside its box, and the record and last run show the interrupted flag, owned processes and failed restores (`ui/src/api/types/operations.ts::MigrationPreview`,
`ui/src/api/types/operations.ts::MigrationStatus`, `ui/src/pages/Cutover.tsx::blockedReason`,
`ui/src/pages/Cutover.tsx::PlanRow`, `ui/src/pages/Cutover.tsx::RecordRow`, `ui/src/pages/Cutover.tsx::StepsTable`, `ui/src/pages/Cutover.tsx::ResultPanel`, `scripts/ui_interaction/page_feedback.py::case_ui33_page_feedback`).

The token-capture group keeps four commands and a provider/account session map
together; Accounts keeps `BrowserTokenButton` on the account row while secondary
check-in actions live in its More menu, and offers the typed API only when the
balance status is `authentication_expired` or the binding is not `verified`
(`ui/mock/handlers/token-capture.ts::createTokenCaptureHandlers`, `ui/src/pages/Accounts.tsx::AccountRow`, `ui/src/components/menu.tsx::MenuItem`, `ui/src/BrowserTokenButton.tsx::BrowserTokenButton`, `ui/src/api/commands.ts::api`, `ui/src/api/types/accounts.ts::TokenCaptureView`).
The fixed polls advance opening, waiting, captured and stored; a duplicate live
start returns the current view, cancelling stored leaves it stored, and successful
completion updates the latest configuration's account key reference and clears
the capture. Identity confirmation is ignored, and there is no binding preview,
browser or credential store in this fixture; Rust instead publishes a staged
binding and reports captured, so this replay does not prove native capture behavior
(`ui/mock/handlers/token-capture.ts::captureView`,
`ui/mock/handlers/token-capture.ts::createTokenCaptureHandlers`,
`src-tauri/src/token_capture/mod.rs::complete_token_capture`). The pinned legacy
baseline compares every installed command key, full capture responses, rejected
completion retries, cancellation/restart, account isolation, configuration writes
and fresh views through the typed API; it does not cover the current entry
(`ui/src/mockTokenCapture.integration.test.ts::FIXTURE_COMMANDS`,
`ui/src/mockTokenCapture.baseline.json::installedCommands`,
`ui/src/mockTokenCapture.baseline.json::trace`,
`ui/src/mockTokenCapture.baseline.json::configs`,
`ui/src/mockTokenCapture.baseline.json::typedViews`,
`ui/src/mockTokenCapture.baseline.json::freshValues`).

The local-history group preserves five registered fixtures: paginated query,
archive text, the fixed native-export path, legacy import and client clear.
Only the query interprets its input; import and clear return an unchanged fresh
snapshot. The fixture archive retains `version` and `exported_at`, whereas native
archives use `schema_version` and redact live diagnostics. This structural replay
does not prove native import, clearing, file-dialog cancellation or persistence
(`ui/mock/handlers/local-history.ts::createLocalHistoryHandlers`,
`src-tauri/src/usage_export.rs::archive`,
`src-tauri/src/commands/usage.rs::import_usage_history`,
`src-tauri/src/commands/usage.rs::clear_client_usage`). The pinned legacy test freezes
the installed command set and complete query/error/archive trace by SHA-256,
including typed API calls, unchanged compatibility responses and zero config
writes, not current-entry coverage (`ui/src/mockLocalHistory.integration.test.ts#L31-L113`,
`ui/src/mockLocalHistory.baseline.json::sha256`). Activity uses the four archive
and clear calls; one helper settles each import run after a preview or commit, its import drawer browse filters use shared Field/Select, its loading, failure and empty states use shared primitives, its long blocks fold with remembered state, and the
paginated local query remains exposed (`ui/src/pages/Activity.tsx::Activity`, `ui/src/pages/Activity.tsx::settleImport`, `ui/src/pages/activity/Fold.tsx::Fold`, `ui/src/api/commands.ts::api`).

## Failure modes

| Symptom | Cause | Fix |
|---|---|---|
| `unknown command` at invoke | handler not registered, or name mismatch | register in `lib.rs` and `build.rs` |
| command denied by ACL | no `allow-<command>` grant | add the grant to the correct capability |
| frontend call fails only in some builds | feature-gated command called without an availability guard | read the snapshot flag first |
| mock preview rejects a command | no fixture in `ui/mock-bridge.ts` | add the fixture, or state that the mock does not model it |
| argument is missing or null | camelCase/snake_case mismatch | follow the `api.ts` mapping |

## Not implemented

- No check that `APP_COMMANDS` and `generate_handler!` agree; a divergence is a review question, not a gate.
- Mock-bridge coverage is not enforced: a fixture may be missing while the real
  command exists, and the preview rejects at invoke time. `command_surface_test` checks Rust, not the mock.
- Import preview input keeps only validated range bounds, including on reread and
  legacy migration. Extra range fields do not enter returned previews or mock
  storage (`ui/mock/handlers/usage-imports.ts::projectImportRange`,
  `ui/mock/handlers/usage-imports.ts::migrated`). Synthetic check-in reports and
  baseline observations are invalidated after successful account removal or generation,
  identity-revision or probe changes; configuration save retains backend-owned bindings
  (`ui/mock/handlers/accounts.ts::checkinScope`, `ui/mock/handlers/accounts.ts::configPublished`,
  `ui/mock/handlers/accounts.ts::prepareConfig`, `ui/src/mockP1Boundaries.integration.test.ts#L1-L135`).
- The capability files are hand-maintained; the gate compares them, but a new window still needs its own capability file.

The dev browser mock registers `trip_model_health` as an explicitly unsupported
operation: its fixed refusal performs no health mutation and logs no arguments
(`ui/mock-bridge.ts::handlers`, `ui/src/mockDev109.integration.test.ts#L1-L32`).

## Sources

- `src-tauri/build.rs::APP_COMMANDS`
- `src-tauri/src/lib.rs::generate_handler`
- `src-tauri/capabilities/default.json::permissions`
- `src-tauri/capabilities/tray-panel.json::permissions`
- `ui/src/api/commands.ts::invokeCommand`
- `ui/mock-bridge.ts::handlers`
- `ui/mock/handlers/usage-imports.ts::createUsageImportHandlers`
- `ui/src/mockUsageImports.integration.test.ts#L45-L45`
- `ui/src/mockUsageImports.integration.test.ts#L232-L238`
- `ui/src/mockUsageImports.integration.test.ts#L60-L230`
- `ui/src/api/types/usage.ts::UsageImportPreview`
- `src-tauri/src/commands/imports.rs::preview_usage_history_import`
- `ui/src/pages/Activity.tsx::Activity`
- `ui/mock-runtime.ts::installMockRuntime`
- `scripts/command_surface_test.py::main`
- `src-tauri/src/state/snapshot.rs::snapshot`
- `src-tauri/src/plugins/commands.rs`
- `src-tauri/src/plugins/credentials.rs`
- `src-tauri/src/plugins/views.rs`
