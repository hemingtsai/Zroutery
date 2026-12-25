# Accounts Reference

> Authority: reference · Owner: backend · Last verified: 2026-11-28 · Verified by: `cargo test --workspace --all-features --locked`

This page describes account declarations, panel-token binding, inference-key
pools, browser check-in and token capture. It does not claim real-panel
acceptance; current status is in [current-state.md](../current-state.md).

## Declaration

History thresholds are non-secret options keyed by plugin installation, so every
provider instance belonging to that installation shares the policy. They are
independent of account declarations and maintenance; synthesis resolves the
installation's options before mapping each instance's accounts
(`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`,
`src-tauri/src/plugins/options.rs::options_path`).

An account is a declaration on a provider
(`crates/zroutery-core/src/config/registry.rs::AccountConfig`); plugin
instances declare their own account declarations, but the scoped account
transport gate keeps them out of native reconciliation: the adapter surface is
defined, while the account service transport is not yet scoped
(`src-tauri/src/plugins/bindings.rs`):

- `account_id` names the panel account;
- `key_ref` is the **panel token** used to probe balances and sign in;
- `inference_keys` is a separate ordered pool (`crates/zroutery-core/src/config/registry.rs::InferenceKeyConfig`).
- `maintenance` holds check-in and panel options (`crates/zroutery-core/src/config/registry.rs::MaintenanceConfig`).
- a plugin instance can declare its own `accounts`, but those are forced to
  `probe_kind: None` with cleared key and maintenance, so the native probe and
  check-in path never sees them
  (`crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`,
  `src-tauri/src/plugins/bindings.rs`).

Panel tokens and inference keys have separate references and lifetimes (`crates/zroutery-core/src/config/registry.rs::AccountConfig`).
Replacing one must preserve the other (`crates/zroutery-core/src/config/registry.rs::InferenceKeyConfig`).
NewAPI and Sub2API probes derive the panel root from the account override or the default `base_url`, independently of inference overrides
(`crates/zroutery-core/src/server/accounts.rs::newapi_adapter`, `crates/zroutery-core/src/config/binding.rs::panel_root`).

## Binding a panel token

```text
stage token
  -> verify against the panel
  -> preview identity (and whether it changed)
  -> publish, or discard
```

- `stage_account_binding` stores the token under a staged reference, journals the
  publication and returns a `BindingPreview` with the remote identity and a
  warning when it differs from the previous one
  (`src-tauri/src/account_binding.rs::stage_account_binding`,
  `src-tauri/src/account_binding.rs::BindingPreview`).
- `publish_account_binding` re-checks the version, points the declaration at the
  staged reference and saves the document; a stale version is refused
  (`src-tauri/src/account_binding.rs::publish_account_binding`).
- The identity change is explicit: a token for another account is not accepted
  just because it is valid.
- A secret never appears in a view or journal; the preview includes identity and
  verification, not the token.

## Inference keys

- A provider with an inference-key pool serves only from declared keys; it does
  not silently fall back to the panel token or the provider key
  (`crates/zroutery-core/src/config/registry.rs::AccountConfig`).
- Each entry has its own `key_ref` and priority. Reordering the UI list rewrites
  each entry's priority; execution sorts by priority, account id and key id, so
  array position alone changes nothing, and the secret is never rewritten.
- Replacing or removing a key does not rewrite the account's panel token.
- The desktop commands for the pool are `set_account_inference_key` and
  `remove_account_inference_key`
  (`src-tauri/src/inference_commands.rs::set_account_inference_key`,
  `src-tauri/src/inference_commands.rs::remove_account_inference_key`).
- Removing an inference key or an account uses the same credential cleanup
  after the configuration change: a reference still named by another
  declaration is left alone
  (`src-tauri/src/inference_commands/publication.rs::remove_inference_key`,
  `src-tauri/src/commands/accounts.rs::remove_account`,
  `src-tauri/src/commands/credentials.rs::forget_unreferenced`).

## Check-in

Two paths exist, and they are not the same claim:

- **Browser check-in** drives a headed browser over the DevTools protocol, with
  an isolated profile. The operator starts, resumes and cancels it; the status is
  polled (`src-tauri/src/checkin_commands.rs::start_checkin`,
  `src-tauri/src/checkin_commands.rs::resume_checkin`,
  `src-tauri/src/checkin_commands.rs::cancel_checkin`,
  `src-tauri/src/checkin_commands.rs::get_checkin_status`).
- The browser engine owns a CDP session, launches the configured browser with a
  per-account profile and records the DevTools port
  (`src-tauri/src/checkin/cdp.rs::BrowserSession`,
  `src-tauri/src/checkin/cdp.rs::launch`,
  `src-tauri/src/checkin/cdp.rs::build_args`,
  `src-tauri/src/checkin/profile.rs::profile_dir`,
  `src-tauri/src/checkin/profile.rs::devtools_port_file`). Reattaching to a
  parked browser goes back to the held panel page or the attempt's own OAuth
  popup, never to whichever tab happens to be first in the target list
  (`src-tauri/src/checkin/cdp.rs::resume_page`).
- **HTTP check-in** performs the panel's own API call without a browser
  (`src-tauri/src/checkin_commands.rs::api_checkin`).
- **Sub2API** is selected by `probe_kind: sub2api`, independently of the
  inference protocol. Its stored dashboard access token verifies the remote
  identity at `/api/v1/user/profile`; inference API keys are refused
  (`crates/zroutery-core/src/config/binding.rs::AccountProbeKind`,
  `crates/zroutery-core/src/account/adapters/sub2api/mod.rs::Sub2ApiAdapter::new`,
  `crates/zroutery-core/src/account/adapters/sub2api/mod.rs::Sub2ApiAdapter::verify_identity`).
- Sub2API discovery reads the redeem-checkin status, user-checkin status and
  legacy user-checkin route in order, advancing only for a missing route. A
  validated enabled/not-completed status authorizes at most one POST; malformed
  state, expired authentication and provider failures stop the attempt
  (`crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::ROUTES`,
  `crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::Sub2ApiAdapter::checkin_observed`).
- Sub2API rewards are wallet USD amounts, including decimal-string `amount`
  responses. An already-completed attempt records no new credit, and an accepted
  response without an amount is observed again on the same status route
  (`crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::mutation_amount`,
  `crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::already_completed`,
  `crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::Sub2ApiAdapter::checkin_observed`).
- Manual and scheduled Sub2API calls share `api_checkin_once`, which records the
  resource event and settles the schedule; the scheduler fixture verifies the
  account's token, USD reward and interval without opening a browser
  (`src-tauri/src/checkin_commands.rs::api_checkin_once`,
  `src-tauri/src/checkin/scheduler.rs::sub2api_checkin_uses_its_panel_token_and_settles_the_schedule`).
- Sub2API HTTP attempts reserve the account against another HTTP attempt,
  browser check-in or capture; dropping an aborted attempt releases its reserve.
  Binding, panel, credential and enablement are checked again under the
  configuration-publication lock before any result, event or schedule is stored
  (`src-tauri/src/checkin/mod.rs::CheckinRuntime::begin_api`,
  `src-tauri/src/checkin/mod.rs::ApiAttemptGuard`,
  `src-tauri/src/checkin/sub2api.rs::run`).
- Browser-result observation takes the same reservation: the account cannot
  start another check-in or capture while the panel is read; a rebind discards
  the result before any event or view is recorded, and abort or failure releases
  the reservation (`src-tauri/src/checkin/sub2api.rs::observe_browser`, `src-tauri/src/checkin/mod.rs::CheckinRuntime::begin_api`).
- Inherited provider-token writes and deletes take that publication lock until
  credential I/O finishes; the HTTP adapter uses the same captured token as the
  binding comparison. A stale Sub2API result never selects browser fallback
  (`src-tauri/src/commands/accounts.rs::Desktop::write_provider_key`,
  `src-tauri/src/checkin/sub2api.rs::run`,
  `src-tauri/src/checkin/scheduler.rs::run`).
- A lost POST response is read back without resubmission or attribution of an
  earlier reward. Unconfirmed completion reports `ObservationTimeout`, whose
  message explains that the check-in may have succeeded; a missing nested
  reward triggers the same status read as other accepted responses
  (`crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::Sub2ApiAdapter::read_back`,
  `crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::unconfirmed`).
- **Relay panels that grant at sign-in** use one executor for the manual
  command and the scheduler alike: the driver detects the relay's panel
  root, runs the panel's own sign-in flow in the account's browser session,
  and reads the settlement back from the page probe. The reward is granted
  while signing in, not by posting a separate check-in endpoint
  (`src-tauri/src/checkin_commands.rs::launch_attempt`,
  `src-tauri/src/checkin/agentrouter.rs::is_panel`).
- The relay page probe re-derives the state from the panel's own storage and
  API inside the page and returns only an amount-bearing result: the account's
  password, the panel token and every other response field stay in the page,
  and a login older than the attempt's start is never accepted as a new reward
  (`src-tauri/src/checkin/agentrouter.rs::observe_expression`,
  `src-tauri/src/checkin/agentrouter.rs::parse`).
- After a fresh login, the relay probe requests the account's `type=4` system
  log in the attempt's time window and reads array and `items` pagination shapes.
  It accepts a positive structured quota or a positive dollar amount in check-in
  text, rejecting stale or future rows, another account and explicit non-system
  types; log text and unrelated response fields remain in the page
  (`src-tauri/src/checkin/agentrouter.rs::observe_expression`,
  `src-tauri/src/checkin/agentrouter.rs::parse`).
- A structured log quota confirms a measured reward; a dollar amount recovered
  from system-log text is shown with source `event_content`, ahead of a balance
  difference, without confirming a measured credit. The account event retains
  the system type, provider time and numeric text evidence, and the driver logs
  the observed quota and amount without copying provider text
  (`src-tauri/src/checkin/agentrouter.rs::report`,
  `src-tauri/src/checkin/agentrouter.rs::system_log_event`,
  `src-tauri/src/checkin/agentrouter.rs::apply_observed_reward`,
  `src-tauri/src/checkin/agentrouter.rs::drive_with_limits`).
- During a verification challenge or OAuth human step, the relay driver keeps
  watching the same browser until the attempt's deadline and continues when it
  clears. A newly opened `https://agentrouter.org/console/token` page is treated
  as the OAuth callback even when it is not a child target of the original page;
  the driver binds to that page and still requires a fresh matching login time
  and identity-checked server result before success. Authorization is not replayed (`src-tauri/src/checkin/agentrouter.rs::drive_with_limits`,
  `src-tauri/src/checkin/agentrouter.rs::user_progress`,
  `src-tauri/src/checkin_commands.rs::resume_checkin`).
- A human step that never completes reaches a failed result and closes the
  isolated browser at its deadline rather than leaving an unobserved login pause
  (`src-tauri/src/checkin/agentrouter.rs::drive_with_limits`).
- Accounts refreshes after browser start, resume and cancellation. While a check-in is running,
  waiting or cancelling, the 1500 ms timer skips hidden documents and overlapping reads;
  cleanup removes the timer and listener (`ui/src/pages/Accounts.tsx::Accounts`, `ui/src/accountCheckin.ts::hasLiveCheckin`).

A browser check-in reports its phase and a readable failure; empty sections use
the shared EmptyState and it never logs the panel credential (`ui/src/pages/Accounts.tsx::Accounts`). Each row keeps its primary check-in action on the row; secondary browser check-in, close-window and cancel actions live in its More menu, where unavailable items stay listed with reason (`ui/src/pages/Accounts.tsx::AccountRow`, `ui/src/components/menu.tsx::MenuItem`). The row and menu labels resolve through the shared interface key set (`ui/src/i18n/en.ts::en`). Unreferenced interface keys, including the retired credential and balance error-toast copy, are dropped from all three dictionaries (`ui/src/i18n/en.ts::en`, `ui/src/saveFeedback.test.tsx#L139-L182`).

## Token capture

Token capture is for a panel token the operator cannot copy by hand:

- `start_token_capture` opens a headed browser and waits for sign-in
  (`src-tauri/src/token_capture/mod.rs::start_token_capture`).
- The report has no token field; the only destination is the credential store
  (`src-tauri/src/token_capture/mod.rs::TokenCaptureView`).
- `complete_token_capture` points the account declaration at the stored token
  (`src-tauri/src/token_capture/mod.rs::complete_token_capture`).
- Phases: `Idle`, `Opening`, `Waiting`, `NeedsVerification`, `Stored`,
  `Captured`, `Failed`, `Cancelled`, `Unsupported`
  (`src-tauri/src/token_capture/mod.rs::CapturePhase`).

The browser's own access token and HttpOnly refresh cookie never leave the page;
only the minted durable token is stored. Accounts offers browser capture only on
rows whose balance status is `authentication_expired` or whose binding is not `verified` (`ui/src/pages/Accounts.tsx::AccountRow`, `ui/src/api/types/accounts.ts::AccountBinding`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| binding refused | the declaration changed since staging | start again; do not force |
| identity warning | the token belongs to another account | confirm the identity change explicitly |
| panel token expired | the panel rotated the token | capture or paste a new one |
| check-in phase `NeedsVerification` | the panel asked for a step in the browser | finish it in the open browser |
| capture phase `Unsupported` | the panel offers no durable token | use another credential path |
| inference keys not used | the account has no pool, or priorities are unset | inspect the account's key list |

## Not implemented

- No claim that a real NewAPI panel accepts this binding; loopback fixtures are
  not production acceptance.
- No automatic identity-change confirmation; it is an operator decision.
- No token value in any view, diagnostic or report.
- No Sub2API password login or access-token renewal; an expired dashboard token
  requires replacement, and deployments outside the discovered route contracts
  remain unsupported (`crates/zroutery-core/src/account/adapters/sub2api/mod.rs::Sub2ApiAdapter::request`,
  `crates/zroutery-core/src/account/adapters/sub2api/checkin.rs::ROUTES`).

## Sources

- Declaration: `crates/zroutery-core/src/config/registry.rs::AccountConfig`, `crates/zroutery-core/src/config/registry.rs::InferenceKeyConfig`, `crates/zroutery-core/src/config/registry.rs::MaintenanceConfig`
- State: `crates/zroutery-core/src/account/store.rs::AccountStore`, `crates/zroutery-core/src/account/types.rs::AccountStatus`
- Binding: `src-tauri/src/account_binding.rs::BindingPreview`, `src-tauri/src/account_binding.rs::stage_account_binding`, `src-tauri/src/account_binding.rs::publish_account_binding`
- Browser actions: `src-tauri/src/checkin_commands.rs::start_checkin`, `src-tauri/src/checkin_commands.rs::resume_checkin`, `src-tauri/src/checkin_commands.rs::cancel_checkin`
- Status and HTTP: `src-tauri/src/checkin_commands.rs::get_checkin_status`, `src-tauri/src/checkin_commands.rs::api_checkin`
- Observation: `src-tauri/src/checkin/agentrouter.rs::is_panel`, `src-tauri/src/checkin/agentrouter.rs::observe_expression`, `src-tauri/src/checkin/agentrouter.rs::parse`
- Progress: `src-tauri/src/checkin/agentrouter.rs::drive_with_limits`, `src-tauri/src/checkin/agentrouter.rs::user_progress`, `src-tauri/src/checkin/cdp.rs::resume_page`
- View: `ui/src/pages/Accounts.tsx::Accounts`
- Capture: `src-tauri/src/token_capture/mod.rs::CapturePhase`, `src-tauri/src/token_capture/mod.rs::start_token_capture`, `src-tauri/src/token_capture/mod.rs::complete_token_capture`, `src-tauri/src/token_capture/mod.rs::TokenCaptureView`
- `crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`
- `src-tauri/src/plugins/bindings.rs`
