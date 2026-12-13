# Client Takeover Reference

> Authority: reference · Owner: backend · Last verified: 2026-11-28 · Verified by: `cargo test --workspace --all-features --locked`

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

A plugin manifest can declare additional clients: where the client keeps its
configuration and which dotted fields carry the gateway URL, the local gateway
token and an optional default model
(`crates/zroutery-plugin-api/src/provider.rs::ClientSetup`). The host resolves
the target, derives the managed fields and commits the write — plugin code
never sees the file content or the token
(`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter`).

- The declaration is bounded: no absolute or traversal paths, dotted object-key
  paths only (the ownership walk cannot address array members), exactly one
  URL slot and one token slot, and the field program is a host-published set —
  v1 carries `generic_gateway` alone
  (`crates/zroutery-plugin-api/src/provider.rs::ClientSetup::validate`).
- A class-catalog slot is refused: a model table's shape is client-specific and
  cannot be verified for a client the host does not know
  (`crates/zroutery-plugin-api/src/provider.rs::ClientSetup::validate`).
- The URL slot must state its shape — a bare gateway root or the
  OpenAI-compatible `/v1` base — because the wrong shape is a takeover that
  writes successfully and routes nowhere
  (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter::take_over_fields`).
- The adapter stages exact-byte changes through the same file-transaction and
  ownership machinery as the built-in adapters
  (`crates/zroutery-core/src/agent_takeover/fs.rs::patch_file`).

## Invariants

1. **Preview is read-only and fingerprinted.** A proposal carries the managed
   fields, the per-field before/after and a digest of the config it was computed
   against (`crates/zroutery-core/src/agent_takeover/ownership.rs::TakeoverProposal`).
   Adopt refuses a proposal whose fingerprint no longer matches, so a file edited
   after the preview is not overwritten
   (`src-tauri/src/takeover_commands.rs::takeover_adopt`).
2. **Only managed fields are touched.** Built-in removal prunes empty parents.
   Plugin release removes only the declared leaf: the manifest records absent
   fields, not which parent tables were created, so both existing and newly
   created empty tables may remain
   (`crates/zroutery-core/src/agent_takeover/fs.rs::remove_nested`,
   `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::remove_slot`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::release_keeps_existing_empty_parent_tables`).
3. **The ownership state is explicit.** `Verified`, `Adopted`, `Releasing` and
   `Released`; a release is allowed only from `Adopted`, and `Releasing` excludes
   a second concurrent release
   (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipState`).
4. **Release resolves conflicts per field, not per file.** Each conflict is
   `KeepExternal`, `OverwriteWithManaged` or `Skip`, and the report names which
   fields were kept, overwritten and skipped
   (`crates/zroutery-core/src/agent_takeover/ownership.rs::ConflictResolution`).
5. **Absent and null are different.** A managed field that did not exist before
   adoption is recorded in `absent_fields` and is deleted on release; a field
   that existed with a null value is restored as null
   (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`).
6. **The manifest survives the process.** It records the state, managed fields,
   adoption snapshots, absent fields, generation and last-applied values. Without
   `last_applied`, a release after a crash would treat every legitimate proxy
   rewrite as a user edit (`crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`).
7. **File-writing tests run against temporary roots.** Plugin JSON and TOML
   tests commit the patch with its ownership file, reopen the store, then
   commit the release and read the restored configuration
   (`crates/zroutery-core/src/agent_takeover/plugin_client.rs::round_trip`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::a_json_round_trip_writes_the_fields_and_restores_the_original`,
   `crates/zroutery-core/src/agent_takeover/plugin_client.rs::a_toml_client_round_trips_through_the_same_engine`).

## Operations

| Operation | Entry point | Safety |
|---|---|---|
| status | `src-tauri/src/takeover_commands.rs::takeover_status` | read-only |
| preview | `src-tauri/src/takeover_commands.rs::client_setup_preview` | read-only, returns a fingerprint |
| apply setup | `src-tauri/src/takeover_commands.rs::client_setup_apply` | requires the expected fingerprint |
| adopt | `src-tauri/src/takeover_commands.rs::takeover_adopt` | refuses a moved config |
| release | `src-tauri/src/takeover_commands.rs::takeover_release` | requires a conflict strategy; returns a field-level report |

Adoption and release are explicit operator actions. There is no background
takeover and no automatic retry after a failed write.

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
- `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipState`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::ConflictResolution`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::TakeoverProposal`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::OwnershipManifest`
- `crates/zroutery-core/src/agent_takeover/ownership.rs::extract_field_values`
- `crates/zroutery-core/src/agent_takeover/plugin_client.rs::PluginClientAdapter`
- `crates/zroutery-core/src/agent_takeover/fs.rs::patch_file`
- `crates/zroutery-plugin-api/src/provider.rs::ClientSetup`
- `crates/zroutery-plugin-api/src/provider.rs::ClientSetup::validate`
- `src-tauri/src/takeover_commands.rs::takeover_status`
- `src-tauri/src/takeover_commands.rs::client_setup_preview`
- `src-tauri/src/takeover_commands.rs::client_setup_apply`
- `src-tauri/src/takeover_commands.rs::takeover_adopt`
- `src-tauri/src/takeover_commands.rs::takeover_release`
