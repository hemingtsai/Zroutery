# Zroutery

English | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

[![CI](https://github.com/hemingtsai/Zroutery/actions/workflows/ci.yml/badge.svg)](https://github.com/hemingtsai/Zroutery/actions/workflows/ci.yml)
[![Packaging](https://github.com/hemingtsai/Zroutery/actions/workflows/packaging.yml/badge.svg)](https://github.com/hemingtsai/Zroutery/actions/workflows/packaging.yml)
[![release](https://img.shields.io/badge/release-1.0.0--rc.2-blue)](https://github.com/hemingtsai/Zroutery/releases)
[![license](https://img.shields.io/badge/license-MIT-green)](https://github.com/hemingtsai/Zroutery)
[![rust](https://img.shields.io/badge/rust-1.90-dea584)](https://github.com/hemingtsai/Zroutery)
[![platform](https://img.shields.io/badge/platform-macOS%2011%2B%20%7C%20Windows-blue)](#platform-support)

Zroutery is a local LLM gateway: it connects multiple model providers behind a single local address and handles protocol translation, routing, budgets, and usage accounting in one place.

Clients can speak Anthropic, OpenAI Chat, OpenAI Responses, or Gemini; Claude Code, Codex, Chatbox, or any SDK just points at `http://127.0.0.1:8787`, and failed requests automatically fall back to the next model. On macOS and Windows it runs as a menu bar / tray app; you can also run the proxy without any UI.

![Overview](docs/images/overview.png)

## Features

- **Multi-protocol**: supports Anthropic, OpenAI Chat, OpenAI Responses, and Gemini client protocols; upstream providers speak Anthropic Messages or OpenAI-compatible Chat Completions/Responses, and OpenCode Zen, OpenCode Console and Decision models are also supported.
- **Themes and plugins**: the dashboard ships bundled themes and a plugin manager for local plugin packages; plugins can be reloaded without restarting the app, and a provider can present the OpenCode client identity.
- **Optional history plugin**: the Xingchi native history package sets Responses history thresholds per plugin installation and rewrites only over-threshold history with a safe cut; see the [runbook](docs/development/runbook.md#xingchi-native-history-policy).
- **Model tiers**: models are grouped into fast / standard / reasoning / frontier; clients just request `standard-class`, and the model actually used is decided by your priority order, routing policy, and upstream health.
- **Failover**: errors are classified to decide between retrying and switching models; repeated failures trip a per-model circuit breaker, and half-open probes detect recovery. Failover and breaker parameters are configurable, including per-model failure thresholds and cooldowns; a model can also be tripped manually for a bounded window and restored early.
- **Budgets**: daily / monthly limits per total, provider, or tier; over-budget requests can be rejected or downgraded to a cheaper tier. Ledgers persist across restarts.
- **Key security**: API keys are stored in the system credential store (macOS Keychain / Windows Credential Manager); the config file holds a reference, not the key. The one exception is a provider's `extra_headers`: that map is written into the config document, so never put a credential there.
- **Privacy**: request and response bodies are never persisted; records contain metadata only, and upstream error bodies are truncated before being written.

## Quick start

Requirements: Rust 1.90 (the minimum required by Tauri 2.12), Node 22, and pnpm 11.

```sh
rustup toolchain install 1.90.0
rustup override set 1.90.0     # optional: pin this directory
corepack enable                # provides pnpm
pnpm install

pnpm dev      # start in development mode
pnpm build    # macOS produces .app/.dmg; Windows produces .msi and an NSIS installer
```

The desktop app has no Dock icon; it lives in the menu bar / tray. That one menu opens the main window, starts and stops the gateway, copies the address and token, and quits. Closing the window does not quit the app — the proxy keeps running.

Proxy only, no UI:

```sh
cargo run -p zroutery-headless
```

In headless mode, keys are read from environment variables, e.g. `ZROUTERY_KEY_PROVIDER_DEEPSEEK=sk-...` (provider `provider:deepseek` maps to `ZROUTERY_KEY_PROVIDER_DEEPSEEK`). Point `ZROUTERY_CONFIG_DIR` at a custom config directory. To share usage records between multiple instances, point `ZROUTERY_RUNTIME_DB` at the same `runtime.sqlite3`. See the [runbook](docs/development/runbook.md#start-and-stop) for headless options.

## Setup

1. On **Providers**, enter a name, protocol (Anthropic, OpenAI-compatible, OpenCode Zen/Console, or a Decision model) and **Default upstream URL**. If a relay uses separate addresses for Chat Completions, Responses or Messages, open **Set URLs by protocol**; blank fields inherit the default. Add the API key in the drawer to store it in the system credential store. Zen's free tier has no key field, and Console uses the OAuth credential stored by its sign-in; a provider on a loopback host (localhost, 127.0.0.0/8, or ::1) also needs no key, so its row stays green and the drawer omits the key field (`ui/src/pages/providers/kindMeta.ts::isLocalHost`). Bulk import from CC Switch is supported. For a Decision provider, the decision path and confidence threshold save when the field commits (blur or Enter), not per keystroke, and the threshold clamps to 0.5–1 (`ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`, `crates/zroutery-core/src/config/validate.rs#L371-L382`).

   ![Providers](docs/images/providers.png)

2. On the **Models** page, fetch a provider catalog and add the models you want to use. OpenCode Console reads its catalog from the signed-in Console configuration. A Decision provider has no catalog; add its models by id. Filtering the catalogue clears on Escape without closing the import panel or its selected models; loading and empty catalogue results use the shared state primitives (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`, `ui/src/components/states.tsx::Failure`). Each catalogue row reads a model the same way every other picker does - provider, name, context window, capabilities, effort levels and upstream protocol - and an already-configured model contributes its configured entry (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`, `ui/src/components/modelPicker.tsx::ModelSummary`, `ui/src/modelChoices.ts::catalogueChoice`). The catalogue panel draws a bounded first screen and says when it left rows out, refreshes on demand, keeps a failed fetch in the panel through the shared Failure primitive with a Retry, selects all or clears, counts the whole selection - a row the filter hides stays counted and is imported - and shows each row's price (`ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`).

3. Assign a tier to each model on the **Models** page. Models without a tier can still be called by their full id; they just don't participate in `*-class` routing, and the page keeps reminding you. Tier ids are customizable (`fast-class`, or Anthropic-style `haiku-class`, OpenAI-style `luna-class`) in Settings.

   ![Models](docs/images/models.png)

4. Order the candidates for each tier on the **Routing** page — by priority number by default, or by an election on measured latency and price — and set failover and circuit breaker parameters. Once ordered, the page lists each tier's candidates in the exact order routing will try them.

   ![Routing](docs/images/routing.png)

## Connecting clients

The gateway listens on `http://127.0.0.1:8787` by default; the port and bind address are configurable. Each protocol has its own endpoint:

| Client protocol | Endpoint |
| --- | --- |
| Anthropic Messages | `POST /v1/messages` |
| OpenAI Chat Completions | `POST /v1/chat/completions` |
| OpenAI Responses | `POST /v1/responses` |
| Gemini generateContent | `POST /v1/generateContent` |

Also available: `GET /v1/models` (lists all callable ids), `GET /v1/status`, and `GET /health` (the only unauthenticated endpoint). Authentication accepts `x-api-key` or `Authorization: Bearer`; copy the token from the "Gateway" menu in the top-right corner.

Claude Code:

```sh
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN=<paste token>
export ANTHROPIC_MODEL=standard-class
```

For server-side auto mode, enable **Auto review** and its **Claude Code
server-side auto review** switch, then add a trusted classifier model to the
pool. Native review results are preserved; other upstreams use that pool and
return per-tool results before the final stream event. Classifier traffic sees
the conversation/tool inputs and is accounted separately. This matches the
client protocol, not Anthropic's private classifier or free-review eligibility.
See [Auto review](docs/development/reference/request-purpose.md#embedded-claude-code-auto-review).

OpenAI-style clients:

```sh
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1
export OPENAI_API_KEY=<paste token>
```

## Where data lives

| Content | Location | Notes |
| --- | --- | --- |
| Configuration | `config.json`: macOS at `~/Library/Application Support/app.zroutery.desktop/`, Windows at `%APPDATA%\app.zroutery.desktop\`; override with `ZROUTERY_CONFIG_DIR` | No provider key; the local gateway token and any `extra_headers` you add are stored here. If the file is corrupted, back it up and restart with defaults |
| API keys | System credential store (macOS Keychain / Windows Credential Manager) | Only `key_ref` appears in the config |
| Budget ledger | `spend.json` in the config directory | Written periodically and on exit |
| Runtime store | `runtime.sqlite3` in the config directory, or `ZROUTERY_RUNTIME_DB` | Usage history, imported history and accounting facts |
| Learning traces | `ml/traces.jsonl` in the config directory | Appended only while shadow evaluation or a promoted model is active; cleared explicitly |
| Request records, health, latency stats, Responses sessions | In memory | Bounded; cleared on restart |

## Platform support

- **macOS 11+**: ships `.app` and `.dmg`; menu bar resident; launch-at-login via LaunchAgent. Ad-hoc signing, no notarization.
- **Windows**: ships `.msi` and NSIS installers.
- **Linux**: not a supported release target. There is no Linux packaging target; the credential-store dependency for Linux is compiled in `src-tauri/Cargo.toml`, so a source build may run, but it is not tested or shipped.
- **Upstream**: Anthropic, OpenAI-compatible (Chat Completions or Responses), OpenCode Zen/Console, and Decision models (typed questions, not chat); Gemini is a client-entry protocol only, not an upstream.

## Statistics

The **Activity** page lists each request's entry protocol, the model actually used, attempt count, latency, tokens, and cost, and aggregates success rate and spend per model; circuit breaker counters can be reset individually. Moderation-side requests are tracked separately from main traffic.

![Activity](docs/images/activity.png)

Budgets are configured on the **Settings** page, which shows usage and limits side by side.

## Learning-based routing

Desktop builds include the `ml` module, disabled by default: no collection, no training, no effect on routing. With shadow mode enabled, each request additionally records one counterfactual entry (who would win if models were scored); actual routing is unaffected. Applying a promoted model is operator-triggered — the dashboard, the desktop IPC, or the authenticated `/v1/ml/promote` route — and nothing is scheduled.

![Learning](docs/images/learning.png)

## Documentation

- [Contributing](CONTRIBUTING.md) — development setup, commit rules, and verification pointers.
- [Runbook](docs/development/runbook.md) — start, stop, release, rollback, and recovery.
- [Reference](docs/development/reference/README.md) — protocol, routing, accounting, accounts, plugins, and UI references.
- [Architecture](docs/development/architecture.md) — layers, boundaries, and invariants.
- [Development workflow](docs/development/WORKFLOW.md) — branch model, commits, and documentation synchronization.

## License

MIT (see the `license` field in `Cargo.toml`).

## Fact sources

- Rust minimum and Node/pnpm pins: `Cargo.toml::rust-version`, `package.json::packageManager`, `package.json::scripts`, `.github/workflows/ci.yml::setup-node`.
- Rust dependency pins: `crates/zroutery-core/Cargo.toml::dependencies`, `crates/zroutery-plugin-host/Cargo.toml::dependencies`, `src-tauri/Cargo.toml::dependencies`; resolved versions are in `Cargo.lock`.
- Default bind address, port and body limit: `crates/zroutery-core/src/config/server.rs::ServerConfig`.
- HTTP routes: `crates/zroutery-core/src/server/handlers.rs::build_app`.
- Upstream protocols and address selection follow `crates/zroutery-core/src/config/provider.rs::ProviderKind`, `crates/zroutery-core/src/config/provider.rs::ApiSurface`, `crates/zroutery-core/src/config/provider.rs::ProviderKind::is_decision`, `crates/zroutery-core/src/config/registry.rs::ProviderConfig::dialect` and `crates/zroutery-core/src/config/registry.rs::ProviderConfig::chat_url`.
- Provider-kind key and catalog exceptions: `ui/src/pages/providers/kindMeta.ts::needsKey`, `ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`, `crates/zroutery-core/src/opencode/console.rs::discover`, `ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`.
- Upstream client identity: `crates/zroutery-core/src/config/provider.rs::AUTO_IDENTITY_HEADERS`, `crates/zroutery-core/src/config/provider.rs::resolve_client_identity`.
- Interface strings: `ui/src/i18n/en.ts::en` is the key set; `ui/src/i18n/zh.ts::zh` and `ui/src/i18n.zhTW.ts::zhTW` store only the entries that differ from the language they build on, and a text identical in every language keeps one key.
- Theme and plugin surfaces: `crates/zroutery-plugin-api/src/capability.rs::Capability`, `crates/zroutery-plugin-api/src/manifest.rs::PluginManifestV1`, `crates/zroutery-plugin-api/src/options.rs::OptionsSchemaV1`, `crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`, `ui/src/themes/registry.ts`, `scripts/plugin_theme_test.py`, `scripts/theme_sources/manifest.json`.
- Bundle targets: `src-tauri/tauri.conf.json::bundle`.
- Config file and gateway token: `src-tauri/src/store.rs::FILE_NAME`, `src-tauri/src/store.rs::generate_token`.
- Linux credential dependency: `src-tauri/Cargo.toml::keyring`.
- Server auto review (its empty candidate list uses shared EmptyState): `crates/zroutery-core/src/server/pipeline/safeguards/mod.rs::ReviewContext`, `ui/src/pages/routing/AutoModeDrawer.tsx::AutoModeDrawer`.
- Data locations: `src-tauri/src/platform.rs::default_config_dir`, `crates/zroutery-core/src/runtime_store.rs::RuntimeStore`, `crates/zroutery-core/src/runtime_store.rs::RuntimeStore::usage_snapshot`.
- Optional history plugin: `crates/zroutery-core/src/plugin/responses_history.rs::pack`, `crates/zroutery-core/src/plugin/responses_history.rs::archive`, `src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`.
