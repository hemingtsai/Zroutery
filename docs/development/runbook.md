# Runbook

> Authority: guide · Owner: docs · Last verified: 2026-12-20 · Verified by: `scripts/docs_check.py`

How to run, release and recover Zroutery. Rules live in
[verification.md](verification.md); this page is the operator's short path.

## Start and stop

Desktop development:

```text
pnpm install
pnpm dev
```

`pnpm install` installs the shell's pinned Tauri CLI from `package.json`; the
Rust dependencies resolve from `Cargo.lock`.

The app lives in the menu bar / tray. Closing the window does not stop the
gateway; quit from the tray menu to stop it.

Headless:

```text
cargo run -p zroutery-headless
```

The headless process prints the listening address and, when authentication is
on, the token. `Ctrl-C` or `SIGTERM` stops it and flushes the ledger. It also
provides `--elect` (print the elected tier order), `--balances` (print provider
balances), `--experiment` (run the ML routing experiment) and
`--evaluate-routing` (evaluate recorded traces offline).

## Configuration and secrets

- In **Providers**, set the **Default upstream URL**. Open **Set URLs by protocol**
  to give Chat Completions, Responses or Messages its own address. Check the
  **Request URL** preview after changing the API surface. Clear a protocol field
  to return to the default (`ui/src/pages/providers/UpstreamUrlFields.tsx::UpstreamUrlFields`,
  `ui/src/pages/providers/upstreamUrls.ts::setUpstreamUrl`).
- On **Providers**, **Search providers** opens a filter over provider name, id,
  base URL and its own model names. Escape or **Clear search** restores the full
  list, and a zero-match result offers the same clear action
  (`ui/src/pages/Providers.tsx::Providers`,
  `ui/src/pages/providers/providerSearch.ts::filterProviders`).
- Provider, model and account rows keep their primary action on the row; secondary
  actions live in the localized **More** menu, where unavailable items stay listed
  with the reason (`ui/src/components/menu.tsx::MenuItem`, `ui/src/i18n/en.ts::en`).
- On **Overview**, the setup path checks off an enabled provider, an enabled
  model and observed client traffic from the snapshot, and disappears once all
  three are complete (`ui/src/pages/Overview.tsx::Overview`). Each recent
  request row is a button that opens Activity
  (`ui/src/pages/Overview.tsx::RecentRow`).
- Page-level save feedback sits beside the main-bar title (saving/saved/failed);
  a failed save scrolls its banner into view, honours reduced motion and is not
  repeated as a toast; the same holds for a balance refresh or credential write
  that runs through the queue (`ui/src/shell/SaveStatusLine.tsx::SaveStatusLine`,
  `ui/src/shell/BannerStack.tsx::BannerStack`, `ui/src/saveFeedback.ts::saveStatusLabel`,
  `ui/src/saveFeedback.ts::revealFailureBanner`, `ui/src/pages/Providers.tsx::Providers`,
  `ui/src/pages/providers/ProviderDrawer.tsx::ProviderDrawer`,
  `ui/src/pages/providers/AccountSection.tsx::AccountSection`).
- Loading, failure and empty feedback share the Loading, Failure and EmptyState
  primitives; a failed cutover read renders one page alert with a re-read action,
  and the catalogue panel's failed fetch uses the same Failure primitive with a
  retry (`ui/src/components/states.tsx::Failure`,
  `ui/src/pages/Cutover.tsx::Cutover`, `ui/src/plugins/manager.tsx::PluginManager`,
  `ui/src/pages/models/CatalogueImport.tsx::CatalogueImport`).
- A page that fails to render is replaced inside the page column by a failure
  with **Try again**; the sidebar and gateway menu stay usable, and opening
  another page clears it (`ui/src/shell/PageBoundary.tsx::PageBoundary`,
  `ui/src/App.tsx::Shell`).
- Config directory: macOS
  `~/Library/Application Support/app.zroutery.desktop/`, Windows
  `%APPDATA%\app.zroutery.desktop\`; override with `ZROUTERY_CONFIG_DIR`.
- API keys live in the platform credential store. The config carries `key_ref`,
  not the key. `extra_headers` is the exception: it is stored in the document,
  so do not put a credential there.
- The gateway token is in the config document with owner-only permissions.
  Regenerate it in Settings → Gateway if it leaks.
- Headless keys come from `ZROUTERY_KEY_<REF>`; the desktop does not read those
  variables.

## Where to look

| Symptom | Look at |
|---|---|
| a request failed | Activity → the request row → attempts and error class |
| a model is cooling down | Routing → the tier pool; health reset is per model |
| a provider is gated | Provider row → wallet hold; release only after the cause is fixed |
| a key is missing | Provider/account row → the Authentication field (masked value = key stored; otherwise it says which credential is missing); the value itself is never shown |
| a panel rejects a token | the panel root and the account user id |
| the gateway will not start | the banner and the bottom log; check the port and the token |
| the document is corrupt | a timestamped `config.json.broken-*` backup is left beside it |

The Activity drawer and the logs page are metadata only; prompts and responses
are not persisted. Its long blocks - each ledger cut, the imported-history rows
and the budget table - fold independently, start expanded, and remember the
choice per block in local storage (`ui/src/pages/activity/Fold.tsx::Fold`,
`ui/src/pages/activity/folds.ts::foldOpen`).

Idle activity and takeover polls compare their replies structurally and skip
unchanged state updates, so the Overview page is not re-rendered while it sits
still (`ui/src/App.tsx::Shell`, `ui/src/pages/Takeover.tsx::Takeover`,
`ui/src/contentEqual.ts::sameContent`).

When a selected skin is unavailable or disabled, the effective skin falls back
to Industrial without changing the stored preference, and Settings shows the
fallback notice (`ui/src/skin.ts::resolveSkin`, `ui/src/App.tsx::Shell`,
`ui/src/pages/settings/general.tsx::GeneralPane`). Appearance uses Segments for
mode, language and theme; mode and theme are saved to the configuration
document and a failed save is reported in the banner, while the skin keeps its
own storage and Start silently shows only with Launch at login.
Every interface string, including the Models page's facets, its batch actions
and the drawer's Used by labels, and the catalogue panel's retry, selection and
price wording, lives in the three dictionaries; English is the key source, and
each Chinese dictionary stores only the entries that differ from the language it
builds on, grouped along the key tree so one prefix is written once per namespace
and a text shared by several contexts keeps one key
(`ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`, `ui/src/i18n.zhTW.ts::zhTW`, `ui/src/i18n/namespace.ts::namespace`).
Add a new string to English first and to both Chinese dictionaries - Traditional
only where its wording differs - then run `pnpm --dir ui test`, which includes
the placeholder parity gate over the three
(`ui/src/i18n.placeholder.test.ts::variables`).

## Xingchi native history policy

Build the local package, then open Settings → Plugins, choose **Inspect
package…**, confirm **Install / update disabled**, and select **Authorize and
enable** on the resulting installation row:

```text
python3 plugins/pack.py xingchi-history
```

The resulting archive is `plugins/xingchi-history/dist/xingchi-history-0.1.0.zrp`.
Approve its declared provider/credential/options permissions, add its Xingchi
provider instance, store the API key through the host keyring form and add the
models/routes needed for that instance. This package uses Responses and the
declared endpoint; no running gateway or global client configuration is changed
by packing (`plugins/xingchi-history/zroutery.plugin.json#L23-L34`,
`plugins/pack.py::pack`).

The package chooses a Rust pre-send policy, initially 20 user messages / 100 model
items. These are local explicit choices, not an official Xingchi limit. Thresholds
belong to the plugin installation and are shared by its provider instances. The
settings card offers presets and disable; it runs a worker and therefore requires
the plugin worker and a verified OS sandbox. The accepted bounds are 2–100,000
user messages and 1–100,000 model items (`plugins/xingchi-history/options.json#L4-L10`,
`plugins/xingchi-history/control.mjs#L16-L24`). The settings apply to every
provider instance from this plugin installation; there is no per-instance setting.
For custom values, quit the app from its tray menu, then create or edit the options
envelope using the installation UUID shown on the Plugins page:

```json
{"schema_version":1,"options":{"responses_history":{"enabled":true,"user_ceiling":20,"model_item_budget":100}}}
```

The envelope lives in the application's config directory at
`plugins/options/<installation UUID>.json`; create it if absent. Restart the app
to publish a new provider snapshot. **Reload plugins** only rediscovers the worker,
checks its sandbox and cleans its profile ledger. Invalid/stale envelopes and
non-NotFound read errors leave the provider unavailable; only a missing file
uses the preset. Read errors log a storage error kind, not option values or paths.
To restore the package preset without relying on the plugin worker, quit the app
from its tray menu, replace that installation's envelope with an empty options
map, and restart:

```json
{"schema_version":1,"options":{}}
```

(`src-tauri/src/plugins/options.rs::options_path`,
`src-tauri/src/plugins/options.rs::load`,
`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`,
`crates/zroutery-core/src/server/config_state.rs::AppState::set_config`,
`src-tauri/src/plugins/commands.rs::reload_plugins`,
`src-tauri/src/plugins/commands.rs::reset_plugin_options`,
`ui/src/plugins/manager.tsx::PluginManager`,
`ui/src/i18n/en.ts::en`,
`plugins/xingchi-history/zroutery.plugin.json#L27-L28`).

When a count exceeds its configured bound and safe complete records can be cut,
earlier JSON values are re-serialized as text in an assistant message; recent
messages and attachments, including reasoning-summary media, stay native. This
preserves JSON values, not original wire bytes or layout. There is no model
summary or token reduction. This history
policy itself adds no replay. Dedicated 30013 binding recovery is separate from
history packing. A recognized cross-resource history 400 is retried only when
there is no failover candidate; neither path is part of history packing
([failure handling](reference/failure.md#retry-and-failover)). Opaque continuation
fields pass through unchanged at every budget, without history reduction. Other
unsafe shapes return a local guard when rewriting is needed; review the required
context before changing policy or starting a new client session. Semantic
equivalence and real Xingchi acceptance remain unverified by offline tests
(`crates/zroutery-core/src/plugin/responses_history.rs::pack`). See
[Plugin request and session boundaries](reference/providers.md#plugin-request-and-session-boundaries)
and [ADR-0012](decisions/0012-use-a-closed-native-responses-history-policy.md).

Offline verification uses the host archive/install/activation loader, real
QuickJS settings execution and all four wire-send paths:

```text
cargo +1.100.1 test -p zroutery-plugin-api --test responses_history_test --locked
cargo +1.100.1 test -p zroutery-plugin-host --test community_packages_test --locked
cargo +1.100.1 test -p zroutery-plugin-worker --test xingchi_package_test --locked
cargo +1.100.1 test -p zroutery-core --features plugin --test responses_history_test --locked
cargo +1.100.1 test -p zroutery --all-features --lib xingchi_compact_uses_the_existing_responses_grant_and_revocation_boundary --locked
$env:ZROUTERY_XINGCHI_PACKAGE = (Resolve-Path 'plugins/xingchi-history/dist/xingchi-history-0.1.0.zrp').Path
cargo +1.100.1 test -p zroutery --all-features --lib xingchi_zrp_loads_installs_and_reopens_offline --locked -- --ignored
```

The final test reads the generated archive from disk, checks its content digest
against the package sources, and exercises offline installation and reload
(`src-tauri/src/plugins/install_tests.rs::xingchi_zrp_loads_installs_and_reopens_offline`).

Resolve the compiler first as directed by [Verification](verification.md);
1.100.1 is the compiler used for this change, not a permanent pin here.

## Optional OpenCode adapter

The retained candidate at `plugins/opencode-xingchi-guard/index.js#L1-L5` is an
optional OpenCode V2 host adapter. It is not a Zroutery `.zrp` package and cannot
be installed in Zroutery's Plugins UI; Zroutery's loader requires its own manifest
(`crates/zroutery-plugin-host/src/install.rs::Package::from_files`). This source
candidate has only offline tests, not installed-host or real-upstream acceptance
(`plugins/opencode-xingchi-guard/guard.test.mjs#L1-L396`).

Prerequisite for optional evaluation: an OpenCode V2 host with
@opencode/plugin 2.4.4-compatible hooks and session APIs. The entry imports
`@opencode/plugin`; syntax checks do not prove the target host can resolve it.
The contract inspected is the published
[SessionHttpRequest type](https://unpkg.com/@opencode/plugin@2.4.4/dist/promise/session.d.ts)
with response override, plus the official
[plugin loading guide](https://opencode.ai/docs/build/plugins).
After checking that host separately, preserve unrelated configuration when adding
this entry to its existing OpenCode `plugins` array:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{
    "package": "./plugins/opencode-xingchi-guard",
    "options": {
      "providers": ["xingchi", "xingchiapi"],
      "models": [],
      "maxTurns": 100,
      "switchAt": 95,
      "count": "either",
      "continuationModel": null,
      "maxSummaryChars": 16000
    }
  }]
}
```

The package path is relative to the config location; use this checkout's absolute
adapter directory when configuring another project. The V2 directory loader
accepts a root index.js without a package manifest (official
[plugin loading guide](https://opencode.ai/docs/build/plugins)). Set providers to
the exact OpenCode provider IDs; when routing through Zroutery, use the visible
Zroutery provider ID and restrict models to the desired route IDs. The adapter
cannot see which upstream provider a Zroutery tier selects; guarding a tier guards
every request sent to that visible route. Empty models matches all models under
the configured providers
(`plugins/opencode-xingchi-guard/guard.mjs::matches`,
`plugins/opencode-xingchi-guard/guard.test.mjs#L161-L170`).

The guard defaults to `sessions: []`, which blocks no HTTP requests or WebSocket
handshakes; interception requires explicitly listed session IDs as well as a
matching provider/model
(`plugins/opencode-xingchi-guard/guard.mjs::DEFAULTS`,
`plugins/opencode-xingchi-guard/guard.mjs::scoped`,
`plugins/opencode-xingchi-guard/guard.mjs::createGuard`,
`plugins/opencode-xingchi-guard/guard.mjs::setup`).

The defaults 100 and 95 are local policy assumptions, not an established Xingchi
API contract. No official Xingchi boundary specification was obtained in this
change. The research pointer is a third-party report, not live verification.
The adapter cannot establish or bypass a
server-side turn, context or account ceiling. A fresh client session with short
notes is a manual workflow whose upstream acceptance remains unverified
(`plugins/opencode-xingchi-guard/guard.mjs#L1-L24`).

maxTurns validates the configured policy ceiling; switchAt is the actual blocking
threshold and must be smaller. count accepts user, model, or either. User counting
uses native user messages; model counting uses assistant messages plus native
Responses reasoning, native call items and item references, excluding
tool results. This local approximation is distinct from cumulative API calls and
may differ from upstream accounting. It counts only the currently assembled HTTP
body: compaction can reduce that count even after many upstream calls. The tests
deliberately show 101 short requests in one source session passing the local rule
(`plugins/opencode-xingchi-guard/guard.mjs::parseOptions`,
`plugins/opencode-xingchi-guard/guard.mjs::countHistory`,
`plugins/opencode-xingchi-guard/guard.test.mjs#L147-L159`).

At the threshold, the HTTP hook returns a local 400 with code
xingchi_guard_handoff_required, an x-opencode-xingchi-guard header and instructions
to use the registered command. Rejection never creates a continuation session.
It checks primary and auxiliary HTTP calls and rejects recognized server-side
history references: non-null Responses previous_response_id/conversation and
native Messages thread.type=continue, including a missing previous_message_id.
The latter shape is defined by Zroutery's thread binding resolver
(`crates/zroutery-core/src/server/pipeline/session_binding.rs::UpstreamSessions::thread_binding`).
This covers these identified fields, not every opaque or future protocol
extension; a new thread.type=create with short explicit history can pass the
local policy. Safe request bodies and IDs stay intact. WebSocket dispatch
throws an explicit unsupported-route error
(`plugins/opencode-xingchi-guard/guard.mjs::createGuard`,
`plugins/opencode-xingchi-guard/guard.mjs::setup`).

Optional HTTP packing is implemented but disabled by default; enabling it requires
`packing.enabled: true`, exact `providerID` and `modelID`, and positive safe-integer
`userCeiling` and `modelItemBudget` values from 1 through 100000
(`plugins/opencode-xingchi-guard/pack.mjs::PACK_DEFAULTS`,
`plugins/opencode-xingchi-guard/pack.mjs::parsePackingOptions`,
`plugins/opencode-xingchi-guard/pack.mjs::limit`,
`plugins/opencode-xingchi-guard/pack.mjs::packingMatches`).
Packing's `sessions: []` (also the default when omitted) selects all sessions for
that exact provider/model, the opposite of the guard's empty-list behavior
(`plugins/opencode-xingchi-guard/pack.mjs::parsePackingOptions`,
`plugins/opencode-xingchi-guard/pack.mjs::packingMatches`,
`plugins/opencode-xingchi-guard/guard.mjs::scoped`).
Matching HTTP requests go only to packing; a no-op never falls back to the guard's
local 400 (`plugins/opencode-xingchi-guard/pack.mjs::setup`).
Bodies at or below both budgets, bodies unsafe to rewrite (unknown body or
history-item fields/types, unfinished tool pairs, encrypted or signed content, or
opaque continuation), and bodies that cannot fit both budgets after attempted
packing pass through unchanged
(`plugins/opencode-xingchi-guard/pack.mjs::packBody`,
`plugins/opencode-xingchi-guard/pack.mjs::packSupported`,
`plugins/opencode-xingchi-guard/pack.mjs::safeCuts`,
`plugins/opencode-xingchi-guard/pack.mjs::opaque`,
`plugins/opencode-xingchi-guard/pack.mjs::packRequest`).
Only the first non-system/developer history item is eligible for archive expansion,
and only after its archive HMAC and any recorded native-gap positions and values
validate; all other archive text is preserved as ordinary content
(`plugins/opencode-xingchi-guard/pack.mjs::authenticatedRecords`,
`plugins/opencode-xingchi-guard/pack.mjs::expandSupportedArchives`,
`plugins/opencode-xingchi-guard/pack.mjs::packSupported`).
Packing rewrites an in-memory outbound request-body copy and drops its stale
content-length header; it never writes persistent session history
(`plugins/opencode-xingchi-guard/pack.mjs::packRequest`).
WebSocket scoping/rejection and the manual `/xingchi-continue` command still use the
guard's existing behavior (`plugins/opencode-xingchi-guard/pack.mjs::setup`,
`plugins/opencode-xingchi-guard/guard.mjs::setup`).

Stop active work and prepare a manual summary of requirements, corrections,
completed work, evidence, paths and pending tasks. Before invoking the command,
review the text and remove all secrets, raw prompts, request bodies and other
sensitive data; the command immediately stores the supplied notes in host history.
The adapter does not sanitize the notes automatically
(`plugins/opencode-xingchi-guard/guard.mjs::createGuard`). Then run:

```text
/xingchi-continue Reviewed non-sensitive handoff notes and next task go here.
```

The command creates a separate session at the source location, selects the source
model unless continuationModel supplies a providerID/id pair, inserts historical
notes with resume false, and reports its ID in the source session. The new session
starts with all tool permissions denied. Open it, review the notes, select the
necessary permissions and provide a new instruction. It does not copy raw history,
fork the session, redirect pending input, start tools, switch the visible client
session or retire the original session
(`plugins/opencode-xingchi-guard/guard.mjs::createGuard`).

Only manual notes are accepted. Empty, non-text and oversized notes are rejected;
there is no context retrieval, model summary generation or silent truncation.
The strategy and summaryModel options have been removed: delete both from old
configuration, including strategy=manual and summaryModel=null, or loading fails
closed before hooks or commands register. continuationModel only selects the new
session's model; handoff invokes no model
(`plugins/opencode-xingchi-guard/guard.mjs::parseOptions`,
`plugins/opencode-xingchi-guard/guard.mjs::createGuard`,
`plugins/opencode-xingchi-guard/guard.mjs::setup`).

The default hook path performs no filesystem, logging, credential or durable
plugin-storage operations. Explicit handoff stores only the supplied manual notes
and fixed notices in normal OpenCode session history; notes must contain no
secrets, raw prompts, request bodies or other sensitive data. Existing host history
and provider retention are outside this adapter's control. Handoff attempts are
deduplicated in memory per source session once creation starts, including
ambiguous failures; validation failures can be corrected and retried. A reload
loses this protection, so inspect the session list before retrying. Unsupported
host APIs, busy sources and invalid notes return instructions for manual
handoff. No upstream request is automatically retried
(`plugins/opencode-xingchi-guard/guard.mjs::createGuard`,
`plugins/opencode-xingchi-guard/guard.test.mjs#L1-L396`).

Verify the standalone module with:

```text
node --check plugins/opencode-xingchi-guard/index.js
node --check plugins/opencode-xingchi-guard/guard.mjs
node --check plugins/opencode-xingchi-guard/guard.test.mjs
node --test plugins/opencode-xingchi-guard/guard.test.mjs
```

The tests cover thresholds, scoping, concurrent calls, configuration validation,
storage avoidance, manual-only handoff without context/model calls, rejection of
removed summary options, recognized Responses and Messages thread continuation,
unchanged session IDs/history and
unsupported-host fallback. They do not establish installed-host loading, upstream
cumulative-turn protection, real Xingchi acceptance or seamless client session
switching (`plugins/opencode-xingchi-guard/guard.test.mjs#L1-L476`).

## Release

```text
pnpm build
```

This runs `pnpm ui:build` and the Tauri bundler. macOS produces `.app`/`.dmg`
with ad-hoc signing and no notarization; Windows produces `.msi` and NSIS
installers. The installer gate is nightly, Windows-only, and not a substitute for
a macOS run.

Before publishing:

```text
python3 -B scripts/docs_check.py
python3 -B scripts/docs_impact.py --base <start> --head HEAD
python3 -B scripts/commit_contract_test.py --base <start> --head HEAD
```

Run the Tier 1 gates in [verification.md](verification.md); report any Tier 2
gate you did not run. A development build is not an authorized deployment.

## Rollback

| What | How |
|---|---|
| a learned model | Routing → rollback; the pointer returns to deterministic routing |
| a configuration change | restore the previous `config.json` from its backup |
| a client takeover | Client setup → Takeover → Release on the client's row. Choose how to handle changed fields before confirming; the setup drawer's model menu lists the gateway's aggregated classes (tier pools by their common intersection), not a second candidate list. The prerequisite bar links a missing gateway token to Settings and a missing model to Models. Plugin-declared clients appear in the same list and take over or release from their own row (`ui/src/App.tsx::App`, `ui/src/pages/Takeover.tsx::Takeover`, `ui/src/pages/Takeover.tsx::PluginClientRow`, `ui/src/pages/takeover/Prerequisites.tsx::Prerequisites`, `ui/src/modelChoices.ts::setupClassChoice`, `ui/src/i18n/en.ts::en`). |
| a migration | Client setup → Takeover → Configuration cutover at the foot of the page. A failed run with a saved snapshot offers **Roll back** on the record row. Check the last run for files actually restored and for the names of files a failed restore left behind (`ui/src/App.tsx::App`, `ui/src/pages/Cutover.tsx::RecordRow`, `ui/src/pages/Cutover.tsx::ResultPanel`, `ui/src/i18n/en.ts::en`). |
| the gateway | stop it from the tray; a stale process holding the port must be stopped before a restart |

## Common failures

| Failure | Cause | Action |
|---|---|---|
| `address is already in use` | another gateway instance | stop the other instance; do not start a second one |
| every request is rejected with 401 | auth is on and the token is empty or wrong | copy the token from the Gateway menu; regenerate in Settings → Gateway if unknown |
| keychain access denied | the credential store is locked or the app lost access | unlock the store; re-enter the key |
| a panel balance is unknown | the panel is unreachable or the token is for another user | check the panel root, user id and token |
| a UI page stays on "loading" | a lazy chunk did not load (browser-dependent) | reload; report the browser and the console error |
| docs gate fails | a cited source changed without the document | follow the printed document, re-read the source, update the hash |

## Pointers

- [Verification](verification.md)
- [Current state](current-state.md)
- [Architecture](architecture.md)
- [Documentation standard](../DOCUMENTATION.md)

## Fact sources

- Start commands: `package.json::scripts`; `prepare` installs the local hook.
- Config directory: `src-tauri/src/platform.rs::default_config_dir`.
- Gateway token generation: `src-tauri/src/store.rs::generate_token`.
- Bundle targets and signing: `src-tauri/tauri.conf.json::bundle`.
- Learned-model rollback: `crates/zroutery-core/src/server/ml_state.rs::rollback_active_model`.
- Migration state and rollback: `crates/zroutery-core/src/migration/state.rs::MigrationState`.
- Plugin and theme surfaces: `crates/zroutery-core/src/config/plugin.rs::PluginInstanceConfig`, `ui/src/themes/registry.ts`, `ui/src/appearance.ts::resolveAppearance`, `scripts/plugin_theme_test.py`.
- Takeover release state: `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipState`.
