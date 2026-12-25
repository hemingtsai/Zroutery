# Provider Surfaces Reference

> Authority: reference · Owner: backend · Last verified: 2026-12-19 · Verified by: `cargo test --workspace --all-features --locked`

This reference covers provider kinds and endpoints without claiming real upstream acceptance (`current-state.md`).

A plugin operation binds a native `Anthropic` or `OpenAICompatible` provider.
Its verified binding owns credentials; synthesis retains the scoped reference,
snapshots clear it, and plugin providers expose no Gemini, decision or models.dev
enrichment (`crates/zroutery-core/src/plugin/registry.rs::services`, `crates/zroutery-core/src/plugin/registry.rs::provider`,
`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`, `src-tauri/src/state/snapshot.rs::Desktop::snapshot`,
`crates/zroutery-core/src/upstream/json.rs::Upstream::list_models`).

## Provider kinds

`ProviderKind` declares what an upstream speaks (`crates/zroutery-core/src/config/provider.rs::ProviderKind`).

| Kind | Speaks | Used for |
|---|---|---|
| `Anthropic` | Anthropic Messages | Anthropic or a compatible relay |
| `OpenAICompatible` | OpenAI Chat/Responses | OpenAI or a compatible relay |
| `OpenCodeZenFree` | OpenCode Zen free tier | anonymous keyless tier |
| `OpenCodeConsole` | OpenCode Console | OAuth-backed inference |
| `Decision` | the decision protocol | Auto Mode verdicts, not chat traffic |

Anthropic uses Messages, while OpenAI-compatible and both OpenCode kinds select Chat Completions or Responses by `api_surface`
(`crates/zroutery-core/src/config/registry.rs::ProviderConfig::dialect`).
Each uses its own address when present and otherwise inherits `base_url` (`crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`).
An unversioned base gains `/v1`, while a pasted `/chat/completions`, `/responses` or `/messages` suffix is replaced in place
(`crates/zroutery-core/src/config/registry.rs::api_endpoint_url`).
A verified plugin binding is the exception: it ignores the per-protocol overrides and keeps its operation address as a literal prefix, so an endpoint-like suffix is not replaced
(`crates/zroutery-core/src/config/tests.rs#L1027-L1063`).
The **Models** page fetches the provider catalog through `fetch_provider_models` (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`, `src-tauri/src/commands/accounts.rs::fetch_provider_models`). Native providers use the default address (`crates/zroutery-core/src/config/registry.rs::ProviderConfig::models_url`, `crates/zroutery-core/src/upstream/json.rs::Upstream::list_models`); OpenCode Console instead reads `GET {server}/api/config` using its stored OAuth credential (`src-tauri/src/commands/accounts.rs::fetch_native_provider_models`, `crates/zroutery-core/src/opencode/console.rs::discover`). Its catalogue import search clears on Escape without closing the panel or clearing selected rows, and its loading and empty results use shared Loading and EmptyState primitives (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`). Each catalogue row shows a model through the shared summary (provider, name, context window, capabilities, effort levels, upstream protocol) (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`, `ui/src/components/modelPicker.tsx::ModelSummary`). The panel draws a bounded first screen, can refresh, retries a failed fetch in place through the shared Failure primitive, selects all or clears, counts the selection across the whole catalogue (a filtered-out row stays counted and is imported) and shows each row's price (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`, `ui/src/components/states.tsx::Failure`).
Decision answers typed questions outside main tiers and keeps its own path on `base_url`
(`crates/zroutery-core/src/config/provider.rs::ProviderKind::is_decision`, `crates/zroutery-core/src/config/provider.rs::DecisionConfig::url`, `crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`).

## NewAPI account panels

A NewAPI relay publishes no balance of its own; the figure belongs to a panel
account.

- `NewApiAdapter` is the panel client
  (`crates/zroutery-core/src/account/adapters/newapi/mod.rs::NewApiAdapter`).
- The panel origin is derived from the provider's base URL, with an explicit
  per-account override (`crates/zroutery-core/src/config/binding.rs::panel_root`).
  A relay endpoint ending in `/v1` is not the panel root.
- An account's `key_ref` is the **panel token** used to probe balances and sign
  in. It never travels upstream as chat traffic. Inference credentials are a
  separate pool on the account, each with its own reference and priority
  (`crates/zroutery-core/src/config/registry.rs::AccountConfig`).
- A provider with an inference-key pool serves only from declared keys; it does
  not silently fall back to the panel token or the provider's default key.

Panel response shapes are parsed into typed values
(`crates/zroutery-core/src/account/adapters/newapi/types.rs::NewApiStatus`); a
missing user-id header can make a valid personal token look expired on some
panels, which is why the panel binding carries the user id.

Sub2API account observation is an explicit `sub2api` probe kind, separate from
the provider's inference dialect. It reads the dashboard profile's wallet and
identity using a dashboard access token; the same adapter provides the daily
check-in extensions described in [Accounts](accounts.md)
(`crates/zroutery-core/src/config/binding.rs::AccountProbeKind`,
`crates/zroutery-core/src/server/accounts.rs::newapi_adapter`,
`crates/zroutery-core/src/account/adapters/sub2api/provider.rs::refresh`,
`crates/zroutery-core/src/account/adapters/sub2api/mod.rs::Sub2ApiAdapter::verify_identity`).

## OpenCode Zen

OpenCode has two upstream kinds, and both variants are unconditional
(`crates/zroutery-core/src/config/provider.rs::ProviderKind`); the request-shaping
code they need is behind the `opencode` feature
(`crates/zroutery-core/src/lib.rs::opencode`):

- **Free tier.** The gateway checks a fixed client fingerprint. The request
  carries the OpenCode identity and a request id generated locally
  (`crates/zroutery-core/src/opencode/mod.rs::request_id`). The session is owned
  here, never forwarded from the client.
- **Console.** Device-code OAuth tokens are stored in the credential store and resolved by reference (`crates/zroutery-core/src/opencode/console.rs::resolve`). Its catalog comes from the recorded server's `/api/config`, not the provider's `/models` URL (`crates/zroutery-core/src/opencode/console.rs::discover`, `src-tauri/src/commands/accounts.rs::fetch_native_provider_models`); inference requires the billing org id.

Neither kind is a generic OpenAI relay. A build without the `opencode` feature
still accepts the configuration and sends the request without OpenCode shaping — no OpenCode
headers or session, no OAuth refresh — and the upstream then rejects it.

## Client identity

A provider's client profile decides the identity name the upstream sees
(`crates/zroutery-core/src/config/provider.rs::ProviderClientProfile`). The
pipeline hands the resolver the operator's choice, not an already-resolved
profile, which is what keeps `Auto` able to read the request
(`crates/zroutery-core/src/server/pipeline/client.rs::client_for`).

- `Auto` presents a caller it has a fingerprint for as that profile, and a caller
  it has none for as itself: the caller's own `user-agent` plus the
  `x-opencode-*` identity headers it sent
  (`crates/zroutery-core/src/config/provider.rs::AUTO_IDENTITY_HEADERS`).
- A pinned `Native` presents Zroutery's own name: the transport supplies
  `zroutery/<version>` and the caller's user agent is never forwarded
  (`crates/zroutery-core/src/upstream/mod.rs::USER_AGENT`,
  `crates/zroutery-core/src/config/provider.rs::ProviderClientProfile::passthrough_headers`).
  Session binding and the native Anthropic header allowlist are separate
  mechanisms and can still carry a client header on that profile
  (`crates/zroutery-core/src/server/pipeline/client.rs::client_for`).
- A pinned fingerprint (`claude_code`, `codex`, `opencode_cli`) forwards only its
  own allowlist and never the caller's user agent, so one request cannot carry
  two identities
  (`crates/zroutery-core/src/config/provider.rs::ProviderClientProfile::passthrough_headers`).
- Authentication is never assembled from a client header: every forwarded name
  is checked against `PASSTHROUGH_DENIED`, and the provider's own credential is
  restored after the forwarding set is applied
  (`crates/zroutery-core/src/upstream/headers.rs::build_headers_for_identity`).

OpenCode routed through a custom provider is the case that makes the difference
visible: it inherits the AI SDK's user agent rather than an `opencode/…` one, so
the `x-opencode-*` headers are the only identity it leaves on the wire
(`crates/zroutery-core/src/client.rs::opencode_header_pair`). Forwarding them is
what makes an `Auto` provider present the caller instead of the gateway.

## CC Switch import

CC Switch is a client provider database, imported read-only.

- `CcSwitchSource` opens the SQLite file read-only and sets `query_only`;
  importing never writes to the source
  (`crates/zroutery-core/src/history_import/ccswitch.rs::CcSwitchSource::open`).
- The source identity is the constant `ccswitch`
  (`crates/zroutery-core/src/history_import/ccswitch.rs::SOURCE`), so a re-import
  updates facts rather than duplicating them.
- The session id is optional provenance: a source database from before
  `proxy_request_logs.session_id` existed still imports, with the session
  unknown rather than empty
  (`crates/zroutery-core/src/history_import/ccswitch.rs::CcSwitchSource::open`).
- The desktop finds the database at the tool's conventional location
  (`src-tauri/src/ccswitch/read.rs::read_providers`); provider configuration import
  previews before commit, using key fingerprints to recognize configured accounts and skip duplicates
  (`src-tauri/src/commands/ccswitch.rs::draft_preview`, `src-tauri/src/commands/ccswitch.rs::ccswitch_import`).
- Imported facts are accounting metadata only: no prompt, response, credential or
  request body is stored.

## Failure modes

Native Messages ingress/egress bypasses OpenCode request shaping and injected
tool filtering so signed history and opaque native response blocks remain
unchanged (`crates/zroutery-core/src/upstream/encode.rs::encode_for_mode`,
`crates/zroutery-core/src/server/pipeline/repair.rs::maybe_filter_stream`).
SystemOne safety reviewers receive a model, transient state and one binary
decision question per action. No main conversation is ever answered by a
decision endpoint: an exact-ID resolution to a decision provider is refused
before any send, and a native-only request additionally refuses a tier whose
every member is a decision endpoint
(`crates/zroutery-core/src/upstream/decision.rs::build_body`,
`crates/zroutery-core/src/server/pipeline/anthropic_native.rs::validate_resolution`,
`crates/zroutery-core/src/server/pipeline/safeguards/reviewer.rs::ReviewContext::classify`,
`crates/zroutery-core/tests/gateway_safeguards_test.rs::an_exact_decision_model_is_not_a_native_main_generator`).

| Symptom | Cause | Handling |
|---|---|---|
| panel token rejected as expired | wrong panel root or missing user id | check `panel_root` and the account user id |
| balance reports zero | the panel answered a different account | compare the account/user binding |
| request refused 403 `client_not_allowed` | the upstream admits coding clients by name and saw `zroutery/<version>` | pin the profile that upstream admits; OpenCode through a custom provider presents the AI SDK's agent, so an OpenCode-only relay needs `opencode_cli` |
| OpenCode request refused 403 | missing or wrong OpenCode shaping | check the provider kind and profile |
| Console token refresh fails | expired refresh token | re-run the device-code flow |
| CC Switch import finds nothing | wrong database or no usage rows | check the source path and range |
| re-import duplicates rows | source identity missing | use the source constant and entity id |

## Relay plugins: versioned base URLs, identity headers, catalog

A community relay (the WorkBuddy package is the shipped example) declares its
upstream with the relay's own version segment, and the host keeps it:
`chat_url`, `models_url` and the plugin path authorization all accept a base
whose final segment is `v<digits>` and never add a second version segment
(`crates/zroutery-core/src/config/registry.rs::versioned_suffix`,
`crates/zroutery-core/src/plugin/bindings.rs::PluginBinding::operation_for_url`).

A manifest may also select the host's request-shaping profile for the provider
(`shaping: "opencode_cli"`): the core then applies the OpenCode CLI identity to
every upstream request — per-conversation canonical session generation and
injection, the profile's identity headers, environment-block completion in the
system prompt, and pre-use catalog registration. The free tier rejects unknown
sessions and stale client versions with a 429 that looks like a quota error,
which is why the registration and the version-fresh identity matter
(`crates/zroutery-core/src/opencode/mod.rs::environment_block`,
`crates/zroutery-core/src/upstream/mod.rs::register_opencode_session`).

The manifest may carry static identity headers for the provider
(`ProviderDescriptor.extra_headers`, names from the same closed allowlist the
transport profiles use — client-identity header names only, auth and framing denied);
synthesis copies them onto the provider and `build_headers_for_identity`
merges them under the same precedence as native `extra_headers`
(`crates/zroutery-plugin-api/src/provider.rs::ProviderDescriptor`,
`crates/zroutery-core/src/plugin/registry.rs::provider`,
`crates/zroutery-core/src/upstream/headers.rs::build_headers_for_identity`).

## Plugin request and session boundaries

Zroutery loads local packages with a `zroutery.plugin.json` manifest. The runtime
engine is QuickJS with control/UI entries; this contract has no loadable Rust
library entry (`crates/zroutery-plugin-host/src/install.rs::Package::from_files`,
`crates/zroutery-plugin-api/src/manifest.rs::Engine`,
`crates/zroutery-plugin-api/src/manifest.rs::RuntimeEntries`). Provider
contributions bind static endpoints to existing Rust services. The closed service
options are bearer authentication, stream usage and an optional typed Responses
history policy
(`crates/zroutery-core/src/plugin/registry.rs::services`,
`crates/zroutery-core/src/plugin/registry.rs::provider`,
`crates/zroutery-plugin-api/src/provider.rs::ServiceOptions`).

QuickJS cannot inspect a request's model, session and history before dispatch or
return a replacement chat response. `WorkerCall`
exposes options validation/migration and UI rendering/actions; `PluginSendScope`
contains a binding, operation and origin, and the host implements `poll_send` as
authorization around the existing send closure
(`crates/zroutery-plugin-api/src/ipc.rs::WorkerCall`,
`crates/zroutery-core/src/plugin/bindings.rs::PluginSendScope`,
`crates/zroutery-core/src/plugin/bindings.rs::PluginPort`,
`src-tauri/src/plugins/bindings.rs::HostBindings::poll_send`). Decoded history and
candidate metadata are available inside the compiled Core pipeline, which does
not dispatch them to a plugin hook
(`crates/zroutery-core/src/server/pipeline/entry.rs::handle_chat`,
`crates/zroutery-core/src/server/pipeline/prepare.rs::prepare`,
`crates/zroutery-core/src/upstream/transport.rs::Upstream::execute_request`).

Xingchi enables the optional `ServiceOptions.responses_history` only on `host.protocol.openai_responses`.
Its adjustable 20/100 user and model-item ceilings are independent, not cumulative call counts
or official limits. Options can disable it; older closed parsers reject the field
(`crates/zroutery-plugin-api/src/provider.rs::ResponsesHistoryPolicy`, `crates/zroutery-plugin-api/src/manifest.rs::PluginManifestV1::validate`,
`plugins/xingchi-history/zroutery.plugin.json#L27-L28`, `plugins/xingchi-history/options.json#L4-L10`,
`crates/zroutery-plugin-api/tests/responses_history_test.rs::old_options_stay_off_and_old_hosts_reject_the_new_field`).

Only a missing options file uses the preset. Stale or invalid versioned options and other read errors
disable the provider. Read errors expose only their kind; config serialization omits the resolved field
(`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`, `src-tauri/src/plugins/options.rs::load`,
`src-tauri/src/plugins/install_tests.rs::saved_disabled_history_stays_inactive_when_options_read_fails`,
`crates/zroutery-core/src/config/registry.rs::ProviderConfig`).

Before JSON, streaming, staged Responses and compact sends, Rust clones the wire body.
Above either ceiling, a safe boundary allows earlier complete records to become JSON values in assistant text.
System/developer messages, the latest user message and media (including reasoning-summary attachments) stay native.
Tools remain quoted; repacking expands only the exact archive format to avoid nesting
(`crates/zroutery-core/src/upstream/history.rs::prepare`, `crates/zroutery-core/src/plugin/responses_history.rs::pack`,
`crates/zroutery-core/src/plugin/responses_history.rs::expand`,
`crates/zroutery-core/src/plugin/responses_history.rs::reasoning_summary_attachments_remain_native_and_outside_text_archives`).

Compact uses one exact path within the same Responses operation and origin
(`crates/zroutery-core/src/plugin/bindings.rs::PluginBinding::operation_for_url`).
Non-null `previous_response_id`, `conversation`, `thread` and `context_management`
pass through without local rejection or rewriting at every budget, so this policy
cannot reduce their opaque history. Other unknown request fields refuse rewriting
only when needed; under-budget opaque history items pass unchanged
(`crates/zroutery-core/src/plugin/responses_history.rs::pack`,
`crates/zroutery-core/tests/responses_history_test.rs::opaque_continuations_keep_exact_wire_bytes_below_and_above_budget`).

Rewriting requires supported item shapes, paired tools and safe reasoning/parallel
boundaries. Unknown references/types, signatures, encrypted content or unfinished
calls refuse without echoing payloads. No summary, token reduction, session change,
retry or durable archive is added. JSON values are reconstructable; interpretation
is not guaranteed equal
(`crates/zroutery-core/src/plugin/responses_history.rs::safe_cuts`,
`crates/zroutery-core/src/plugin/responses_history.rs::pack`,
`crates/zroutery-core/tests/responses_history_test.rs::all_four_wire_send_paths_pack_once_and_keep_original_usage_and_session`).

With rectification enabled and retry/time budget remaining, `session_binding_invalidated`/30013
allows one binding renewal per candidate. This changes identifiers without shortening history
(`crates/zroutery-core/src/failure.rs::is_session_binding_invalidated_value`,
`crates/zroutery-core/src/server/pipeline/retry.rs::buffered_upstream`,
`crates/zroutery-core/src/server/pipeline/session_binding.rs::BindingAttempt::refresh`,
`crates/zroutery-core/tests/session_refresh_test.rs::refresh_returns_an_id_and_old_or_acknowledged_client_ids_reuse_it`).
Responses continuation expands retained history or preserves a native upstream
reference; it does not compact a conversation to evade an upstream limit
(`crates/zroutery-core/src/server/pipeline/continuation.rs::expand_continuation`).
Local recovery establishes no Xingchi hard-limit bypass (`crates/zroutery-core/tests/session_refresh_test.rs#L35-L121`).

## Not implemented

- No claim that a real NewAPI panel accepts the adapter; loopback fixtures are
  not a production acceptance.
- No generic upstream support for a provider kind outside the table.
- No write path to the CC Switch database.
- No plugin TLS transport profile and no models.dev enrichment for plugin
  providers (`src-tauri/src/plugins/bindings.rs`,
  `crates/zroutery-core/src/upstream/json.rs`). Plugin account probing
  (multi-account, quota, check-in) stays behind the scoped account transport
  gate (`src-tauri/src/plugins/bindings.rs`).
- Plugin secrets use a chunked keyring layout (`plugin:<uuid>` marker +
  `plugin:<uuid>.<i>` chunks) because one Windows Credential Manager entry
  caps at 2560 bytes and a real JWT access token exceeds it
  (`src-tauri/src/secrets.rs::set_keyring_plugin`).

## Sources

- Kinds: `crates/zroutery-core/src/config/provider.rs::ProviderKind`, `crates/zroutery-core/src/config/provider.rs::ProviderKind::is_decision`, `crates/zroutery-core/src/plugin/registry.rs::services`
- Protocol URLs: `crates/zroutery-core/src/config/registry.rs::ProviderConfig::dialect`, `crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`, `crates/zroutery-core/src/config/registry.rs::ProviderConfig::models_url`, `crates/zroutery-core/src/config/registry.rs::ProviderConfig::api_endpoint_url`, `crates/zroutery-core/src/config/registry.rs::versioned_suffix`, `crates/zroutery-core/src/upstream/json.rs::Upstream::list_models`, `src-tauri/src/commands/accounts.rs::fetch_provider_models`, `src-tauri/src/commands/accounts.rs::fetch_native_provider_models`, `crates/zroutery-core/src/opencode/console.rs::discover`
- Identity: `crates/zroutery-core/src/config/provider.rs::AUTO_IDENTITY_HEADERS`, `crates/zroutery-core/src/config/provider.rs::ProviderClientProfile::passthrough_headers`, `crates/zroutery-core/src/server/pipeline/client.rs::client_for`
- Headers: `crates/zroutery-core/src/upstream/headers.rs::build_headers_for_identity`, `crates/zroutery-core/src/upstream/mod.rs::USER_AGENT`, `crates/zroutery-core/src/client.rs::opencode_header_pair`
- Accounts: `crates/zroutery-core/src/config/binding.rs::panel_root`, `crates/zroutery-core/src/config/registry.rs::AccountConfig`, `crates/zroutery-core/src/account/adapters/newapi/mod.rs::NewApiAdapter`, `crates/zroutery-core/src/account/adapters/newapi/types.rs::NewApiStatus`
- OpenCode: `crates/zroutery-core/src/opencode/mod.rs::request_id`, `crates/zroutery-core/src/opencode/console.rs::resolve`, `crates/zroutery-core/src/opencode/console.rs::discover`
- Import: `crates/zroutery-core/src/history_import/ccswitch.rs::CcSwitchSource::open`, `crates/zroutery-core/src/history_import/ccswitch.rs::SOURCE`, `src-tauri/src/ccswitch/read.rs::read_providers`
