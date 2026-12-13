# ADR-0012: Use a closed native Responses history policy

Status: accepted
Date: 2026-12-13
Supersedes: none

## Context

Decided 2026-12-06; recorded on first dev commit 2026-12-13.

Provider packages declare host operations; the QuickJS call union contains only
options and UI operations, and the transport broker owns authorization rather
than exposing prompts to scripts
(`crates/zroutery-plugin-api/src/ipc.rs::WorkerCall`,
`crates/zroutery-core/src/plugin/bindings.rs::PluginPort`).

The fixed third-party [Xingchi report](https://github.com/2228293026/magpie-plugin-xingchi/blob/6dd7876cdf395e15ec81f0bd929db412d50159a6/README.md)
distinguishes per-request user messages from model output items, reports different
historical 20/100 channel observations, and does not define an official contract.
Its [MIT license](https://github.com/2228293026/magpie-plugin-xingchi/blob/6dd7876cdf395e15ec81f0bd929db412d50159a6/LICENSE)
was inspected. This implementation does not copy its JavaScript history module.

## Decision

Extend the closed service options with an optional typed Responses history policy.
Keep the default absent, reject the field on unsupported protocols and validate
explicit bounds. Older hosts reject the unknown field instead of silently loading
an ineffective package
(`crates/zroutery-plugin-api/src/provider.rs::ResponsesHistoryPolicy`,
`crates/zroutery-plugin-api/src/manifest.rs::PluginManifestV1::validate`,
`crates/zroutery-plugin-api/tests/responses_history_test.rs::old_options_stay_off_and_old_hosts_reject_the_new_field`).

The package selects Rust code; it does not receive request bodies. Resolve its
non-secret versioned settings during provider synthesis. Run the same atomic
transformation immediately before JSON, streaming, staged and compact sends
(`src-tauri/src/plugins/bindings.rs::HostBindings::synthesize`,
`crates/zroutery-core/src/upstream/history.rs::prepare`,
`crates/zroutery-core/tests/responses_history_test.rs::all_four_wire_send_paths_pack_once_and_keep_original_usage_and_session`).
Compact reuses only the exact path in the existing Responses operation; it adds
no capability or origin scope
(`crates/zroutery-core/src/plugin/bindings.rs::PluginBinding::operation_for_url`,
`src-tauri/src/plugins/install_tests.rs::xingchi_compact_uses_the_existing_responses_grant_and_revocation_boundary`).

Archive complete earlier records as original JSON inside an assistant history
container, preserving original roles inside the JSON. Keep system/developer,
the latest user instruction and attachments native; never elevate tool output
into a user or system message. Pack only closed supported tool bundles. Refuse
unsafe rewriting locally, preserving the original request
(`crates/zroutery-core/src/plugin/responses_history.rs::pack`,
`crates/zroutery-core/src/plugin/responses_history.rs::safe_cuts`).

Do not add response-driven learning, summaries, session changes, automatic replay,
new JavaScript hooks or an ABI. Keep 30013 renewal separate from history policy
(`crates/zroutery-core/src/plugin/responses_history.rs::pack`,
`crates/zroutery-core/src/server/pipeline/session_binding.rs::BindingAttempt::refresh`).

## Consequences

The archive preserves JSON values and exact string contents, rather than original
wire whitespace. It changes representation and older user messages' native role
placement; semantic equivalence, lower token use and real Xingchi acceptance are
not established by offline reconstruction tests
(`crates/zroutery-core/src/plugin/responses_history.rs::archive`,
`crates/zroutery-core/src/plugin/responses_history.rs::configured_user_and_model_limits_are_independent_and_originals_reconstruct`).

Unknown items or references, encrypted/signed reasoning, unfinished tools and
unprovable boundaries cause a local guard when rewriting is needed. Media-heavy
history may be impossible to pack within a selected ceiling because media stays
native, including media in reasoning summaries. Under-budget unsupported items
are passed unchanged. Opaque continuation fields pass through at every budget
without rejection or rewriting and therefore cannot receive history reduction
(`crates/zroutery-core/src/plugin/responses_history.rs::pack`,
`crates/zroutery-core/src/plugin/responses_history.rs::safe_cuts`,
`crates/zroutery-core/tests/responses_history_test.rs::opaque_continuations_keep_exact_wire_bytes_below_and_above_budget`).

The separate optional OpenCode adapter remains available; its installation and
manual handoff workflow do not establish native package acceptance
(`plugins/opencode-xingchi-guard/guard.mjs::setup`,
`crates/zroutery-plugin-host/tests/community_packages_test.rs::xingchi_installs_activates_and_reloads_offline`).

## Sources

- `crates/zroutery-plugin-api/src/provider.rs::ServiceOptions`
- `crates/zroutery-plugin-api/src/ipc.rs::WorkerCall`
- `crates/zroutery-core/src/plugin/responses_history.rs::pack`
- `crates/zroutery-core/src/upstream/history.rs::prepare`
- `plugins/xingchi-history/zroutery.plugin.json`
