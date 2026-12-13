# Implementation Contracts Reference

> Authority: reference · Owner: backend · Last verified: 2026-11-28 · Verified by: `cargo test --workspace --all-features --locked`

These are the boundaries a change must preserve. `AGENTS.md` routes here; it does
not restate them.

## Module and wire boundaries

- Keep module boundaries and feature gates; a capability compiled by a feature is
  inert until requested (`crates/zroutery-core/Cargo.toml::default`,
  `src-tauri/Cargo.toml::default`).
- A dependency major is pinned by the crate that calls it
  (`crates/zroutery-core/Cargo.toml::dependencies`,
  `src-tauri/Cargo.toml::dependencies`); an API-breaking upgrade migrates the
  caller in the same change. A dependency that only some targets can carry is
  gated by target, not by feature, so a Linux build never links it
  (`crates/zroutery-core/Cargo.toml`, `src-tauri/Cargo.toml`) (`crates/zroutery-core/src/router/selection.rs::weighted_shuffle`).
- Backend wire fields are `snake_case`; the Tauri argument mapping lives in the
  typed frontend contract (`ui/src/api.ts`).
- Configuration is declaration; runtime observations, credentials and historical
  accounting have separate owners (`crates/zroutery-core/src/config/app.rs::AppConfig`,
  `crates/zroutery-core/src/observation.rs::ObservationStore`,
  `src-tauri/src/secrets.rs::KeychainSecrets`). A plugin slot secret whose
  encoded form exceeds the platform's per-credential blob cap rides the chunked
  layout the scoped path reassembles
  (`src-tauri/src/secrets.rs::set_keyring_plugin`).

## IPC

- Define the `api.ts` contract, implement Rust, then synchronize
  `ui/mock-bridge.ts`; its fixtures model the browser token-capture flow as a
  canned phase timeline (`ui/mock-bridge.ts::captureView`).
- Register commands in both the handler and the app manifest
  (`src-tauri/src/lib.rs::generate_handler`,
  `src-tauri/build.rs::APP_COMMANDS`).
- Grant only the required capabilities
  (`src-tauri/capabilities/default.json::permissions`).

## Request lifecycle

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

## Platform and UI

- Use platform-specific dependencies for native features; preserve Windows,
  macOS and Linux target boundaries (`src-tauri/Cargo.toml`).
- A model-health action is a router runtime action, not a configuration write:
  `trip_model_health` and `reset_model_health` return a fresh snapshot through
  the `run(..., "observe")` path instead of the config-save queue
  (`ui/src/pages/Models.tsx`, `ui/src/api.ts::tripHealth`,
  `src-tauri/src/commands/routing.rs::trip_model_health`).
- UI changes follow the design system
  (`docs/development/reference/ui-design-system.md`); keep English, Simplified
  Chinese and Traditional Chinese keys — and the placeholder variables each key
  interpolates — synchronized, with a unit gate over the three dictionaries, and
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
