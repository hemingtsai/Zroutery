# Configuration Reference

> Authority: reference · Owner: backend · Last verified: 2026-12-20 · Verified by: `cargo test --workspace --all-features --locked`

This page describes the configuration document: defaults, validation,
normalisation, persistence and the secret boundary. It is not a settings guide;
the UI is the editing surface.

## Shape

Plugin history settings use the existing versioned options envelope. The resolved
`ProviderConfig.responses_history` field is skipped during serialization, and
the service option defaults to absent; see the
[provider boundary](providers.md#plugin-request-and-session-boundaries)
(`crates/zroutery-core/src/config/registry.rs::ProviderConfig`,
`crates/zroutery-plugin-api/src/provider.rs::ServiceOptions`,
`src-tauri/src/plugins/options.rs::load`).

`AppConfig` is the document (`crates/zroutery-core/src/config/app.rs::AppConfig`):

- `schema_version`, `server`, `routing`, `classifier`, `window`,
  `notifications`, `vision`, `balances`, `appearance`, `providers`, `models`,
  `budgets`, `plugin_instances`;
- `appearance` holds the interface mode and the light/dark preference. Every
  field is optional and an absent field is omitted from the document, so an
  older document parses unchanged and "never chosen" stays distinct from
  "chosen the default"
  (`crates/zroutery-core/src/config/app.rs::AppearanceConfig`,
  `crates/zroutery-core/src/config/app.rs::UiMode`,
  `crates/zroutery-core/src/config/app.rs::ThemePreference`). The gateway never
  reads it; the dashboard migrates its old local storage once and then treats
  the document as authoritative (`ui/src/appearance.ts::legacyAppearance`,
  `ui/src/appearance.ts::migrationPatch`);
- optional `shadow` and `ml_routing` (feature `ml`); provider `accounts` is
  declared unconditionally, while the account subsystem that reads it is gated
  by the `account` feature
  (`crates/zroutery-core/src/config/registry.rs::ProviderConfig`,
  `crates/zroutery-core/src/lib.rs::account`).

Provider entries carry a `key_ref`, not a key
(`crates/zroutery-core/src/config/registry.rs::ProviderConfig`). A model entry
carries pricing, tier, capabilities and aliases
(`crates/zroutery-core/src/config/registry.rs::ModelEntry`). Two optional
per-model breaker overrides tune only that model's circuit:
`breaker_failure_threshold` (consecutive failures before the breaker opens)
and `breaker_cooldown_secs` (seconds the breaker stays open, and the window a
429 opens on the model's default credential); unset fields inherit
`routing.circuit_breaker` per field, and the evidence settings (success
threshold, error-rate window) are not per-model
(`crates/zroutery-core/src/config/registry.rs::ModelEntry::effective_breaker`).
For the chat, models and plugin paths, a provider base URL that already ends in a version
segment (`/v1`, or a relay's own `/v2`) is kept as declared and never grows a
second one (`crates/zroutery-core/src/config/registry.rs::versioned_suffix`).

### Provider URLs

`base_url` remains the default, and the optional `upstream_urls` object has
three independent string fields named `openai_chat_completions`,
`openai_responses` and `anthropic_messages`
(`crates/zroutery-core/src/config/registry.rs::ProviderConfig`,
`crates/zroutery-core/src/config/registry.rs::ProviderUpstreamUrls`).
An omitted object, missing field or blank value inherits the default for that
protocol, and serialization omits the object when all three inherit
(`crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`,
`crates/zroutery-core/src/config/registry.rs::ProviderUpstreamUrls::is_empty`,
`crates/zroutery-core/src/config/tests.rs::provider_protocol_urls_round_trip_and_old_documents_inherit_the_base`).
The default is still required, and each nonblank override must be an absolute HTTP(S)
URL with a host and without user information, a query or a fragment
(`crates/zroutery-core/src/config/validate.rs::AppConfig::validate_providers`,
`crates/zroutery-core/src/config/validate.rs::valid_upstream_url`).

## Defaults

`ServerConfig` is the local gateway's declaration
(`crates/zroutery-core/src/config/server.rs::ServerConfig`):

| Setting | Default |
|---|---|
| host | `127.0.0.1` (loopback) |
| port | `8787` |
| require auth | true |
| body limit | 32 MiB, clamped to 1-512 MiB |
| request log limit | 500 records |
| CORS | off |
| autostart | on |

`max_body_bytes` applies the clamp (`crates/zroutery-core/src/config/server.rs::ServerConfig::max_body_bytes`);
`is_exposed` and `cors_is_wide_open` drive the warnings
(`crates/zroutery-core/src/config/server.rs::ServerConfig::is_exposed`,
`crates/zroutery-core/src/config/server.rs::ServerConfig::cors_is_wide_open`).

## Validation

Classifier routing remains off by default. Its `server_review` switch defaults
to true under that master switch, with a 30-second total deadline. The
deadline check runs only while both `classifier.enabled` and `server_review`
are on: with either switch off the setting is inert, and deadlines outside
1-120 seconds are validation errors. The candidate pool does not own a second
credential location: it references configured models by exposed id or alias
and reuses each one's provider, key reference and pricing
(`crates/zroutery-core/src/config/routing.rs::ClassifierConfig::default`,
`crates/zroutery-core/src/config/validate.rs::AppConfig::validate`). The settings
and their data-sharing boundary are editable in the Auto review drawer,
whose empty candidate list uses the shared EmptyState
(`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`). The pool and its add
menu present each candidate through the same model summary as the other
pickers, keeping the stored id or alias beside the readable name
(`ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`,
`ui/src/components/modelPicker.tsx::ModelSummary`). Its controls and candidate
labels resolve through the shared interface key set (`ui/src/i18n/en.ts::en`). Unreferenced interface keys, including the retired credential and balance error-toast copy, are dropped from all three dictionaries (`ui/src/i18n/en.ts::en`, `ui/src/saveFeedback.test.tsx#L139-L182`).

The document's `validate` method returns `ConfigIssue`s with a severity
(`crates/zroutery-core/src/config/validate.rs::AppConfig::validate`,
`crates/zroutery-core/src/config/validate.rs::ConfigIssue`,
`crates/zroutery-core/src/config/validate.rs::IssueSeverity`). The rules live in
one function per rule domain — plugin instances, provider duplicates, CORS
origins, per-provider accounts and settings, models and tiers, the classifier,
server exposure and budgets — and `validate` concatenates their findings in that
order (`crates/zroutery-core/src/config/validate.rs::AppConfig::validate_plugin_instances`,
`crates/zroutery-core/src/config/validate.rs::AppConfig::validate_budgets`).

- An **error** blocks the save: an empty token with auth on, an impossible price
  or budget, a duplicate or orphan id, a zero timeout, a plugin instance conflict
  or an invalid plugin binding
  (`crates/zroutery-core/src/config/validate.rs::AppConfig::validate`,
  `crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`).
- A **warning** is reported but does not block: a network-exposed bind, auth off,
  a wide-open CORS policy, a budget in a currency nothing bills, an
  `extra_headers` key that overrides a managed header, or an orphan model whose
  provider is a declared plugin instance.
- `normalize` rewrites legacy ids, aliases and deprecated fields before validation
  (`crates/zroutery-core/src/config/validate.rs::AppConfig::normalize`).

An `extra_headers` entry can override `authorization` or `x-api-key`; the warning
exists because that value is written into the document and replaces the managed
auth header.

## Persistence and apply

- The save helper writes through a temporary file and a rename, so a crash cannot
  truncate the document; the temporary file is created owner-only
  (`src-tauri/src/store.rs::save`, `src-tauri/src/store.rs::create_private`).
- A corrupt legacy document is copied aside before defaults are loaded; a failed
  backup leaves the original untouched. A document from a newer schema is not
  copied aside: `startup_load` returns an error, keeps the original and disables
  editing, and `save` refuses it
  (`src-tauri/src/store.rs::startup_load`, `src-tauri/src/store.rs::save`).
- `schema_version` is 2
  (`crates/zroutery-core/src/config/plugin.rs::CONFIG_SCHEMA_VERSION`); a legacy
  document omits it, a newer document is refused rather than migrated, and
  plugin-backed providers are re-synthesized on load and never persisted
  (`crates/zroutery-core/src/config/app.rs::AppConfig`,
  `crates/zroutery-core/src/server/config_state.rs`).
- `apply_config_locked` normalises and validates, refuses a blocking issue,
  probes a changed address, saves, and restores the previous document if the
  listener cannot move (`src-tauri/src/state/server.rs::apply_config_locked`).
- The dashboard save is version-checked so a stale editor cannot roll back a
  binding-owned field.

The document holds the gateway token and any `extra_headers`; it never holds a
provider key. `SecretStore` is the credential boundary
(`crates/zroutery-core/src/config/secrets.rs::SecretStore`).

## Feature gates

- `zroutery-core` ships no default feature (`crates/zroutery-core/Cargo.toml::default`).
- The Rust dependencies compiled for Core and the desktop shell are pinned in
  `crates/zroutery-core/Cargo.toml::dependencies` and
  `src-tauri/Cargo.toml::dependencies`. Core's `wreq` dependency and the
  desktop's mirror of it are target-gated to Windows and macOS: the OpenCode
  fingerprint transport needs a second TLS stack, and Linux's `native-tls`
  OpenSSL cannot share a process with it.
- The desktop crate enables `ml`, `account`, `newapi`, `account-maint`,
  `opencode` and `plugin` by default (`src-tauri/Cargo.toml::default`).
- Plugin host-service commands remain registered without the `plugin` feature and
  return `unsupported_host_service`. Other feature commands, including `ml`,
  `account` and `newapi`, are conditionally registered at compile time and absent
  from `generate_handler!` when their feature is disabled
  (`src-tauri/src/lib.rs::generate_handler`,
  `src-tauri/src/plugins/credentials.rs`). The plugin-declared client takeover
  commands are also conditionally registered: their grants and app-manifest
  declarations stay unconditional, but the handlers exist only with the `plugin`
  feature (`src-tauri/src/plugins/client_commands.rs::plugin_client_list`,
  `src-tauri/build.rs::APP_COMMANDS`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| save is refused | a blocking `ConfigIssue` | fix the issue; validation is authoritative (`crates/zroutery-core/src/config/validate.rs::AppConfig::validate`) |
| the listener does not move | rebind failed | the previous document is restored (`src-tauri/src/state/server.rs::apply_config_locked`) |
| config is corrupt | unreadable JSON | a backup is left before defaults load (`src-tauri/src/store.rs::startup_load`) |

## Not implemented

- No remote or cloud configuration sync; the document is local.
- No plaintext provider key in the document; the only exceptions are the local
  token and an operator-supplied `extra_headers` value.
- No schema migration beyond the normalisation above.

## Sources

- `crates/zroutery-core/src/config/app.rs::AppConfig`
- `crates/zroutery-core/src/config/app.rs::AppearanceConfig`
- `crates/zroutery-core/src/config/app.rs::UiMode`
- `crates/zroutery-core/src/config/app.rs::ThemePreference`
- `crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`
- `crates/zroutery-core/src/config/plugin.rs::CONFIG_SCHEMA_VERSION`
- `crates/zroutery-core/src/config/registry.rs::ProviderConfig`
- `crates/zroutery-core/src/config/registry.rs::ModelEntry`
- `crates/zroutery-core/src/config/server.rs::ServerConfig`
- `crates/zroutery-core/src/config/server.rs::ServerConfig::max_body_bytes`
- `crates/zroutery-core/src/config/server.rs::ServerConfig::is_exposed`
- `crates/zroutery-core/src/config/server.rs::ServerConfig::cors_is_wide_open`
- `crates/zroutery-core/src/config/validate.rs::AppConfig::validate`
- `crates/zroutery-core/src/config/validate.rs::AppConfig::normalize`
- `crates/zroutery-core/src/config/validate.rs::ConfigIssue`
- `crates/zroutery-core/src/config/validate.rs::IssueSeverity`
- `crates/zroutery-core/src/config/secrets.rs::SecretStore`
- `src-tauri/src/store.rs::save`
- `src-tauri/src/store.rs::create_private`
- `src-tauri/src/store.rs::startup_load`
- `src-tauri/src/state/server.rs::apply_config_locked`
- `crates/zroutery-core/Cargo.toml::default`
- `src-tauri/Cargo.toml::default`
