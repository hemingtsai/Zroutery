# Client Takeover Reference

> Authority: reference · Owner: backend · Last verified: 2026-12-20 · Verified by: `cargo test --workspace --all-features --locked`

This page describes how Zroutery takes over an external client's configuration,
previews the change, and gives it back. It does not claim a production takeover;
current status is in [current-state.md](../current-state.md).

## What it does

```text
read client config
  -> propose managed fields + per-field diff + fingerprint
  -> operator confirms
  -> adopt: write managed values, capture originals, persist ownership
  -> release: resolve conflicts, restore originals, persist state
```

The four built-in clients are declared once in
`crates/zroutery-core/src/agent_takeover/clients.rs::AgentType::ALL`. The ownership
state machine and the manifest live in
`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`.

### Plugin-declared clients

`responses_history` is a provider option for `host.protocol.openai_responses`.
It does not declare client setup or grant permission to manage client fields
(`crates/zroutery-plugin-api/src/provider.rs::ServiceOptions`,
`crates/zroutery-plugin-api/src/provider.rs::ClientSetup`,
`crates/zroutery-plugin-api/src/manifest.rs::PluginManifestV1::validate`).
A plugin manifest can declare additional clients: where the client keeps its
configuration and which dotted fields carry the gateway URL, the local gateway
token and an optional default model
(`crates/zroutery-plugin-api/src/provider.rs::ClientSetup`). With the `plugin`
feature, Core exposes a host-side adapter that reads the file and prepares
changes without calling plugin code
(`crates/zroutery-core/src/agent_takeover/mod.rs::plugin_client`,
`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::read_config`,
`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::prepare_patch`).

- The `generic_gateway` declaration requires relative, traversal-free paths,
  one URL slot and one token slot. Dotted slot paths name object keys and
  exclude numeric-only segments, even though the ownership reader can index
  arrays (`crates/zroutery-plugin-api/src/provider.rs::ClientSetup::validate`,
  `crates/zroutery-core/src/agent_takeover/ownership.rs::extract_field_values`).
- The adapter rejects overlapping slots such as `api` and `api.token` and
  checks each segment for approval, sandbox, permission and working-directory
  settings (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::from_setup`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::protected_segment`).
- A declared directory override takes precedence over the home-relative default;
  the resolved directory must be absolute with no parent traversal. Detection
  accepts a config file or a binary on the search path; Unix requires an
  executable bit and no candidate is launched
  (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::config_path`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::is_detected`,
  `crates/zroutery-core/src/agent_takeover/declarations.rs::find_binary`).
- A class-catalog slot is refused by the v1 field program
  (`crates/zroutery-plugin-api/src/provider.rs::ClientSetup::validate`).
- The URL slot selects a bare root or OpenAI-compatible `/v1` base; a model
  field is written only for a declared slot and a selected, offered model
  (`crates/zroutery-core/src/agent_takeover/gateway.rs::validate_gateway_target`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::take_over_fields`).
- A patch requires both gateway fields, unique declared paths and nonblank
  string values; a slot may be missing, null or a string, and a patch cannot
  replace a table containing other settings
  (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::validate_adoption`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::slot_value`).
- The adoption plan rejects any populated credential slot and URL values with
  `@`, `?` or `#` before preparing an ownership backup; clear an existing key in
  the client before requesting takeover
  (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::prepare_adoption`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::validate_adoption`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::unmanaged_credentials_are_rejected_before_planning_a_durable_backup`).
- Invalid bare TOML values and duplicate keys report the line and error
  category without quoting the input
  (`crates/zroutery-core/src/agent_takeover/toml.rs::parse_bare_value`,
  `crates/zroutery-core/src/agent_takeover/toml.rs::insert_toml_value`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::toml_errors_report_the_line_without_config_tokens`).
- Release checks the effective ownership fields against the declaration;
  `Skip` narrows that set and `KeepExternal` preserves a changed value. A
  populated key must match the last applied value; a populated backup key or an
  externally replaced credential blocks release
  (`crates/zroutery-core/src/agent_takeover/ownership.rs::TakeoverStore::apply_resolution`,
  `crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::prepare_release`).
- Both operations recheck the resolved path, byte hash and parsed snapshot
  before staging a change; the transaction compares exact before bytes and
  release restores field values, not the original formatting
  (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::check_snapshot`,
  `crates/zroutery-core/src/agent_takeover/fs.rs::reread_raw`,
  `crates/zroutery-core/src/agent_takeover/fs.rs::patch_file`,
  `crates/zroutery-core/src/agent_takeover/fs.rs::release_file`,
  `crates/zroutery-core/src/file_transaction.rs::normalize_changes`).

### Desktop plugin operations

The desktop serializes access to client files and recovers the shared journal
under that lock (`src-tauri/src/state/takeover.rs::Desktop::client_files_guard`,
`src-tauri/src/state/takeover.rs::Desktop::recover_client_files_for_plugins`,
`src-tauri/src/plugins/clients.rs::plugin_client_preview`). Preview checks the
declaration and credential slot before capturing current values; the fingerprint
binds the resolved path, file hash, proposed changes, model catalogue, installation,
package digest, grant epoch and existing ownership, descriptor and selection files
(`src-tauri/src/plugins/clients.rs::plan`, `src-tauri/src/plugins/clients.rs::bind_preview`).
Apply recomputes the plan, checks the fingerprint, then holds the authority
lock while committing configuration, descriptor, selection and ownership together
(`src-tauri/src/plugins/clients.rs::plugin_client_apply`, `src-tauri/src/plugins/clients.rs::commit_planned`).
While adopted, a missing or unbound descriptor, changed target or slot mapping
blocks a new plan (`src-tauri/src/plugins/clients.rs::plan`,
`src-tauri/src/plugins/clients.rs::same_declaration`). Release uses the recorded
declaration and checks its resolved path even when the package is disabled
(`src-tauri/src/plugins/clients.rs::plugin_client_release`,
`src-tauri/src/plugins/clients.rs::a_disabled_plugin_leaves_a_restorable_orphan`),
and preview/conflict views mask client values and the gateway credential
(`src-tauri/src/plugins/clients.rs::redact_preview`, `src-tauri/src/plugins/clients.rs::redact_conflicts`,
`src-tauri/src/plugins/clients.rs::preview_and_release_views_never_carry_the_gateway_credential`).
The webview reaches the same sequence through the four `plugin_client_*` commands
(`src-tauri/src/plugins/client_commands.rs::plugin_client_apply`,
`src-tauri/src/lib.rs::generate_handler`).

## Invariants

1. **Preview is read-only and fingerprinted.** A proposal carries the managed
   fields, the per-field before/after and a digest of the config it was computed
   against (`crates/zroutery-core/src/agent_takeover/ownership.rs::TakeoverProposal`).
   Adopt refuses a fingerprint that no longer matches, so a file edited after
   the preview is not overwritten (`src-tauri/src/takeover_commands.rs::takeover_adopt`).
2. **Only managed fields are touched.** Built-in removal prunes empty parents;
   plugin release removes only the declared leaf, because the manifest records
   absent fields, not created parent tables, so existing and newly created empty
   tables may remain
   (`crates/zroutery-core/src/agent_takeover/fs.rs::remove_nested`,
   `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::remove_slot`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::release_keeps_existing_empty_parent_tables`).
3. **The ownership state is explicit.** `Verified`, `Adopted`, `Releasing`, `Released`;
   release only from `Adopted`, and `Releasing` excludes a second concurrent release
   (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipState`).
4. **Release resolves conflicts per field, not per file.** Each conflict is
   `KeepExternal`, `OverwriteWithManaged` or `Skip`; the report names kept,
   overwritten and skipped fields
   (`crates/zroutery-core/src/agent_takeover/ownership.rs::ConflictResolution`).
5. **Absent and null are different.** A managed field absent before adoption is
   recorded in `absent_fields` and deleted on release; one that existed as null
   is restored as null
   (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`).
6. **The manifest survives the process.** It records state, managed fields,
   adoption snapshots, absent fields, generation and last-applied values; without
   `last_applied`, a release after a crash would treat a legitimate proxy
   rewrite as a user edit (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`).
7. **File-writing tests run against temporary roots.** The JSON and TOML tests
   commit the patch with its ownership file, reopen the store, then commit the
   release and read the restored configuration
   (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::round_trip`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::a_json_round_trip_writes_the_fields_and_restores_the_original`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::a_toml_client_round_trips_through_the_same_engine`). Takeover copy is looked up like every other interface string, and a key missing from a translation falls back to English instead of blanking the page; the Chinese dictionaries store only entries that differ from the language they build on, grouped under one prefix per namespace, and a text shared by several contexts keeps one key (`ui/src/i18n.tsx::I18nProvider`, `ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`, `ui/src/i18n.zhTW.ts::zhTW`).

## Operations

| Operation | Entry point | Safety |
|---|---|---|
| status | `src-tauri/src/takeover_commands.rs::takeover_status` | read-only |
| preview | `src-tauri/src/takeover_commands.rs::client_setup_preview` | read-only, returns a fingerprint |
| apply setup | `src-tauri/src/takeover_commands.rs::client_setup_apply` | requires the expected fingerprint |
| adopt | `src-tauri/src/takeover_commands.rs::takeover_adopt` | refuses a moved config |
| release | `src-tauri/src/takeover_commands.rs::takeover_release` | requires a conflict strategy; returns a field-level report |
| plugin client list | `src-tauri/src/plugins/client_commands.rs::plugin_client_list` | read-only; includes orphaned stores |
| plugin client preview | `src-tauri/src/plugins/client_commands.rs::plugin_client_preview` | read-only, returns a fingerprint |
| plugin client apply | `src-tauri/src/plugins/client_commands.rs::plugin_client_apply` | requires the expected fingerprint |
| plugin client release | `src-tauri/src/plugins/client_commands.rs::plugin_client_release` | requires a conflict strategy; host-owned recovery, no live grant |

Adoption and release are explicit operator actions. There is no background
takeover and no automatic retry after a failed write.

Each client row names its own action group; the row and model-menu preview show
each field's current and proposed values, and a conflict shows the external value
beside the last value Zroutery wrote. Path separators break lines without adding
characters to copied paths
(`ui/src/pages/Takeover.tsx::AgentRow`, `ui/src/pages/Takeover.tsx::Takeover`,
`ui/src/pages/Takeover.tsx::StatusDetail`, `ui/src/pages/Takeover.tsx::ChangesTable`,
`ui/src/components/atoms.tsx::pathText`, `ui/src/pages/Takeover.tsx::valueText`).

The row leads with a three-band pill - not connected, needs your decision,
connected - and at most two actions; the exact state name and the rest live in
its fold. The cutover record is an advanced fold at the foot of the page, not a
second tab, and the list unions built-in and plugin-declared clients by plugin
and contribution (`ui/src/pages/Takeover.tsx::AgentRow`, `ui/src/pages/takeover/bands.ts::takeoverBand`, `ui/src/pages/Takeover.tsx::Takeover`, `ui/src/pages/takeover/declared.ts::declaredClientsUnion`). Both row kinds draw their buttons and action strips from the same helpers (`ui/src/pages/Takeover.tsx::RowActionButton`, `ui/src/pages/Takeover.tsx::ActionButtons`). A declared client's Take over or model-menu action opens the same setup drawer, and Release the same confirmed strategy dialog (`ui/src/pages/Takeover.tsx::PluginClientRow`).
The model-menu preview presents each offered class through the shared model
summary - display name, context window, capabilities and effort levels - in a
captioned table with scoped headers naming the id written to the client, with
the class's own capability source beside it. Source and notes are localized from the shared key set; an
unrecognized backend sentence stays as sent. The class list stays the backend's
aggregate: tier pools keep the members' common effort intersection, shared
capabilities and conservative limits, exact models are appended, and the drawer
adds or drops no candidate (`ui/src/pages/Takeover.tsx::Takeover`,
`ui/src/pages/Takeover.tsx::capabilitySourceText`,
`ui/src/pages/Takeover.tsx::noteText`, `ui/src/modelChoices.ts::setupClassChoice`,
`ui/src/components/modelPicker.tsx::ModelSummary`, `ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`, `ui/src/i18n.zhTW.ts::zhTW`). The prerequisite bar above the rows, in the setup drawer and in an available row states the same three conditions - gateway token, a usable model, a readable client configuration - each a text link to Settings, Models or the row's drawer (`ui/src/pages/takeover/Prerequisites.tsx::prerequisiteState`, `ui/src/pages/takeover/Prerequisites.tsx::Prerequisites`, `ui/src/i18n/en.ts::en`). A label no source references is dropped from all three dictionaries (`ui/src/saveFeedback.test.tsx#L139-L182`).
The release confirmation is tied to the selected agent and rebuilds its strategy
control and callback from current state, so changing the strategy before
confirming changes what is sent (`ui/src/pages/Takeover.tsx::Takeover`, `ui/src/pages/Takeover.tsx::StrategySegment`). Its
three-second status poll compares sorted client views structurally and keeps the
previous state when nothing changed; its loading, failed-read and empty views use
the shared state primitives
(`ui/src/pages/Takeover.tsx::Takeover`, `ui/src/contentEqual.ts::sameContent`).

## Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| adopt refuses | config changed since preview | re-preview; do not force |
| release finds conflicts | a managed field was edited externally | choose keep/overwrite/skip per the report |
| release reports a field missing | the client removed it | `absent_fields` governs delete vs restore |
| a second release is refused | state is `Releasing` | wait for the in-flight release |
| a config field is recreated on release | it was absent before adoption and got restored as a value | check `absent_fields` |

## Not implemented

- No production takeover is claimed; the controlled-takeover node is blocked in
  `current-state.md`.
- No automatic conflict resolution; the strategy is the operator's choice.
- The built-in takeover commands accept an `AgentType`; a plugin declaration
  does not add a variant to that enum
  (`src-tauri/src/takeover_commands.rs::takeover_adopt`,
  `crates/zroutery-core/src/agent_takeover/clients.rs::AgentType`).

## Sources

- `crates/zroutery-core/src/agent_takeover/clients.rs::AgentType`
- `crates/zroutery-core/src/agent_takeover/clients.rs::ManagedField`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipState`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::ConflictResolution`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::TakeoverProposal`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::extract_field_values`
- `crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter`
- `crates/zroutery-core/src/agent_takeover/fs.rs::patch_file`
- `crates/zroutery-core/src/agent_takeover/fs.rs::release_file`
- `crates/zroutery-plugin-api/src/provider.rs::ClientSetup`
- `crates/zroutery-plugin-api/src/provider.rs::ClientSetup::validate`
- `src-tauri/src/takeover_commands.rs::takeover_status`
- `src-tauri/src/takeover_commands.rs::client_setup_preview`
- `src-tauri/src/takeover_commands.rs::client_setup_apply`
- `src-tauri/src/takeover_commands.rs::takeover_adopt`
- `src-tauri/src/takeover_commands.rs::takeover_release`
- `ui/src/pages/Takeover.tsx::Takeover`, `ui/src/pages/Takeover.tsx::PluginClientRow`
- `ui/src/pages/Takeover.tsx::capabilitySourceText`
- `ui/src/pages/Takeover.tsx::noteText`
- `ui/src/components/atoms.tsx::pathText`, `ui/src/pages/takeover/declared.ts::declaredClientsUnion`
- `ui/src/i18n/en.ts::en`, `ui/src/i18n/zh.ts::zh`, `ui/src/i18n.zhTW.ts::zhTW`
