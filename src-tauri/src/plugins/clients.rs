//! Plugin-declared client takeover: the composition layer that drives a
//! manifest's [`ClientSetup`] through the same ownership store, transaction
//! journal and conflict machinery the built-in agents use.
//!
//! The host does every step: it resolves the declared target file, derives the
//! managed fields, previews the per-field diff and commits atomically with an
//! ownership manifest it can restore from. Plugin code never sees the client
//! config content or the gateway token — a plugin client is a data
//! declaration, not an executable facet, so it needs no sandboxed worker.
//!
//! # Stores, descriptors and selections
//!
//! One durable unit per declared client under `<config_dir>/takeover/`:
//!
//! | file | what it holds |
//! |---|---|
//! | `plugin-<plugin_id>.<contribution>.json` | the ownership manifest |
//! | `plugin-<plugin_id>.<contribution>.target.json` | the validated [`ClientSetup`] and the resolved target path it was adopted at, so a release stays possible after the package is removed and never follows a moved target |
//! | `plugin-<plugin_id>.<contribution>-selection.json` | the saved default-class selection |
//!
//! All three are written through the shared transaction journal, so one
//! recovery path covers native and plugin client files alike. Releasing is a
//! host-owned recovery action and needs no live plugin grant — it restores
//! what the host itself wrote. Previewing and applying always authorize
//! against the plugin's declared permissions.

use crate::state::{ClientSetupOptions, Desktop};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, MutexGuard};
use zroutery_core::agent_takeover::{
    catalogue_fingerprint, extract_field_values, ConflictResolution, FieldConflict, OwnershipState,
    PluginClientAdapter, ResolutionReport, TakeoverProposal, TakeoverStore,
};
use zroutery_core::file_transaction::{self, FileChange};
use zroutery_plugin_api::capability::Scope;
use zroutery_plugin_api::manifest::Localized;
use zroutery_plugin_api::provider::{ClientSetup, GatewayUrlForm, ManagedSlot};
use zroutery_plugin_api::{Capability, Principal};
use zroutery_plugin_host::grants::{Binding, InstallationIdentity, Owner};
use zroutery_plugin_host::install::Package;

/// The value the read-only views show in place of a gateway credential.
const REDACTED: &str = "<redacted>";

/// What one plugin-declared client's takeover looks like right now.
#[derive(serde::Serialize)]
pub struct PluginClientView {
    pub installation_id: String,
    pub plugin_id: String,
    pub contribution_id: String,
    pub name: Localized,
    pub config_path: String,
    pub detected: bool,
    /// `verified` / `adopted` / `releasing` / `released`, or `error: <reason>`.
    pub state: String,
    pub conflicts: usize,
    pub managed_fields: Vec<String>,
    /// False once the package no longer provides the client: the store and
    /// descriptor survive, and release stays available.
    pub plugin_present: bool,
}

/// The read-only preview an operator confirms before an apply.
#[derive(serde::Serialize)]
pub struct PluginClientPreview {
    pub installation_id: String,
    pub plugin_id: String,
    pub contribution_id: String,
    pub proposal: TakeoverProposal,
    pub config_path: String,
    pub gateway_url: String,
    pub classes: Vec<zroutery_core::agent_takeover::TierClass>,
}

/// What a release decided, per field, plus the fresh state.
#[derive(serde::Serialize)]
pub struct PluginClientReleaseView {
    pub report: ResolutionReport,
    pub conflicts: Vec<FieldConflict>,
    pub state: String,
}

/// The durable store for one declared client, opened on first use.
///
/// The manifest is the only record of what an adopt overwrote, so it outlives
/// the process and the plugin; a corrupt one is reported rather than silently
/// treated as "nothing managed".
fn takeover_store(desktop: &Desktop, key: &str) -> Result<Arc<TakeoverStore>, String> {
    let mut stores = client_stores(desktop);
    if let Some(existing) = stores.get(key) {
        return Ok(Arc::clone(existing));
    }
    let path = store_path(desktop, key);
    let store =
        TakeoverStore::open(&path).map_err(|reason| format!("{reason} ({})", path.display()))?;
    let store = Arc::new(store);
    stores.insert(key.to_owned(), Arc::clone(&store));
    Ok(store)
}

fn client_stores(desktop: &Desktop) -> MutexGuard<'_, BTreeMap<String, Arc<TakeoverStore>>> {
    desktop
        .plugins
        .client_stores
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn store_path(desktop: &Desktop, key: &str) -> std::path::PathBuf {
    desktop
        .config_dir
        .join("takeover")
        .join(format!("{key}.json"))
}

fn descriptor_path(desktop: &Desktop, key: &str) -> std::path::PathBuf {
    desktop
        .config_dir
        .join("takeover")
        .join(format!("{key}.target.json"))
}

fn selection_path(desktop: &Desktop, key: &str) -> std::path::PathBuf {
    desktop
        .config_dir
        .join("takeover")
        .join(format!("{key}-selection.json"))
}

fn journal_dir(desktop: &Desktop) -> std::path::PathBuf {
    desktop.config_dir.join("takeover").join("transactions")
}

fn read_optional(path: &std::path::Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// The declaration an adoption was written from, plus the resolved target it
/// actually wrote. The declaration alone resolves through a mutable
/// environment, so the path is what a later preview, apply or release must be
/// bound to.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PersistedDescriptor {
    setup: ClientSetup,
    config_path: std::path::PathBuf,
}

/// A descriptor as read back.
enum RecordedDescriptor {
    /// Written with target binding: the declaration and the file it adopted.
    Bound {
        setup: ClientSetup,
        config_path: std::path::PathBuf,
    },
    /// A v1 descriptor: the declaration only, with no proof of its target.
    Unbound(ClientSetup),
}

fn read_descriptor(desktop: &Desktop, key: &str) -> Result<Option<RecordedDescriptor>, String> {
    let Some(bytes) = read_optional(&descriptor_path(desktop, key))? else {
        return Ok(None);
    };
    if let Ok(record) = serde_json::from_slice::<PersistedDescriptor>(&bytes) {
        return Ok(Some(RecordedDescriptor::Bound {
            setup: record.setup,
            config_path: record.config_path,
        }));
    }
    serde_json::from_slice::<ClientSetup>(&bytes)
        .map(|setup| Some(RecordedDescriptor::Unbound(setup)))
        .map_err(|error| format!("the takeover descriptor is unreadable: {error}"))
}

fn persisted_descriptor(
    setup: &ClientSetup,
    config_path: &std::path::Path,
) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(&PersistedDescriptor {
        setup: setup.clone(),
        config_path: config_path.to_path_buf(),
    })
    .map_err(|error| error.to_string())
}

/// The plugin client identity of one installation: `plugin-<id>.<contribution>`.
fn client_key(plugin_id: &str, contribution_id: &str) -> String {
    format!("plugin-{plugin_id}.{contribution_id}")
}

/// The live grant binding for one declared client, plus its package, with
/// every requested capability authorized before anything is read.
///
/// Ownership and epoch are re-checked by the authority inside each
/// authorization; the binding this returns is only the entry ticket.
fn authorized_binding(
    desktop: &Desktop,
    installation_id: &str,
    contribution_id: &str,
    capabilities: &[Capability],
) -> Result<(Binding, Arc<Package>), String> {
    let manager = desktop
        .plugins
        .manager
        .as_ref()
        .map_err(|error| error.to_string())?;
    let installation = manager
        .list()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|installation| installation.grant.identity.installation_id == installation_id)
        .ok_or("plugin installation is missing")?;
    if !installation.grant.enabled {
        return Err("plugin is disabled".into());
    }
    let package = manager
        .package(installation_id)
        .map_err(|error| error.to_string())?;
    let owner = Owner {
        installation_id: installation_id.to_owned(),
        provider_instance: contribution_id.to_owned(),
        account_generation: None,
    };
    let binding = manager
        .authority
        .bind(&installation.grant.identity, contribution_id, owner)
        .map_err(|error| error.to_string())?;
    for capability in capabilities {
        manager
            .authority
            .authorize(
                &binding,
                Principal::HostBinding,
                *capability,
                Scope::contribution(contribution_id),
            )
            .map_err(|_| "plugin permission denied".to_string())?;
    }
    Ok((binding, package))
}

/// The validated [`ClientSetup`] of one client contribution in `package`.
fn setup_of(package: &Package, contribution_id: &str) -> Result<ClientSetup, String> {
    let client = package
        .manifest
        .contributions
        .clients
        .iter()
        .find(|client| client.id == contribution_id)
        .ok_or("plugin client contribution is missing")?;
    client
        .setup
        .clone()
        .ok_or_else(|| "plugin client declares no takeover setup".to_string())
}

fn localized_name(package: &Package, contribution_id: &str) -> Localized {
    package
        .manifest
        .contributions
        .clients
        .iter()
        .find(|client| client.id == contribution_id)
        .map(|client| client.name.clone())
        .unwrap_or_else(|| Localized {
            en: contribution_id.to_owned(),
            zh_cn: contribution_id.to_owned(),
            zh_tw: contribution_id.to_owned(),
        })
}

/// Enumerate the declared clients: every enabled installation that carries a
/// takeover setup and a live `client.register` grant, plus every orphaned
/// store whose package no longer provides it.
pub fn plugin_clients(desktop: &Desktop) -> Vec<PluginClientView> {
    let _files = desktop.client_files_guard();
    if let Err(reason) = desktop.recover_client_files_for_plugins() {
        return vec![orphan_only_error(reason)];
    }
    let mut seen: Vec<String> = Vec::new();
    let mut views = Vec::new();
    if let Ok(manager) = desktop.plugins.manager.as_ref() {
        for installation in manager.list().unwrap_or_default() {
            if !installation.grant.enabled {
                continue;
            }
            let Ok(package) = manager.package(&installation.grant.identity.installation_id) else {
                continue;
            };
            for client in &package.manifest.contributions.clients {
                let Some(setup) = &client.setup else {
                    continue;
                };
                let Ok((binding, _)) = authorized_binding(
                    desktop,
                    &installation.grant.identity.installation_id,
                    &client.id,
                    &[Capability::ClientRegister],
                ) else {
                    continue;
                };
                let key = client_key(&package.manifest.id, &client.id);
                seen.push(key.clone());
                views.push(view_for(
                    desktop,
                    &key,
                    setup.clone(),
                    &binding,
                    localized_name(&package, &client.id),
                    true,
                ));
            }
        }
    }
    views.extend(orphan_views(desktop, &seen));
    views
}

fn orphan_only_error(reason: String) -> PluginClientView {
    PluginClientView {
        installation_id: String::new(),
        plugin_id: String::new(),
        contribution_id: String::new(),
        name: Localized {
            en: "client recovery".into(),
            zh_cn: "客户端配置恢复".into(),
            zh_tw: "客戶端設定恢復".into(),
        },
        config_path: String::new(),
        detected: false,
        state: format!("error: {reason}"),
        conflicts: 0,
        managed_fields: Vec::new(),
        plugin_present: false,
    }
}

fn view_for(
    desktop: &Desktop,
    key: &str,
    setup: ClientSetup,
    binding: &Binding,
    name: Localized,
    plugin_present: bool,
) -> PluginClientView {
    let mut view = PluginClientView {
        installation_id: binding.identity.installation_id.clone(),
        plugin_id: binding.identity.plugin_id.clone(),
        contribution_id: binding.contribution.clone(),
        name,
        config_path: String::new(),
        detected: false,
        state: "verified".into(),
        conflicts: 0,
        managed_fields: Vec::new(),
        plugin_present,
    };
    let Ok(adapter) = PluginClientAdapter::from_setup(&setup) else {
        view.state = "error: the declared setup is not supported by this build".into();
        return view;
    };
    view.config_path = adapter
        .config_path()
        .map(|path| path.display().to_string())
        .unwrap_or_default();
    view.detected = adapter.is_detected().unwrap_or(false);
    let Ok(store) = takeover_store(desktop, key) else {
        view.state = "error: the ownership store could not be opened".into();
        return view;
    };
    view.state = match store.state() {
        OwnershipState::Verified => "verified".into(),
        OwnershipState::Adopted => "adopted".into(),
        OwnershipState::Releasing => "releasing".into(),
        OwnershipState::Released => "released".into(),
    };
    if store.state() == OwnershipState::Adopted {
        if let Some(manifest) = store.manifest() {
            view.managed_fields = manifest.managed_fields.clone();
            if let Ok(snapshot) = adapter.read_config() {
                let live = extract_field_values(&snapshot.raw, &manifest.managed_fields);
                view.conflicts = store.conflicts(&live).len();
            }
        }
    }
    view
}

/// Every store without a live provider: the plugin was disabled, removed or
/// its grant revoked. Release stays available through the descriptor.
fn orphan_views(desktop: &Desktop, seen: &[String]) -> Vec<PluginClientView> {
    let dir = desktop.config_dir.join("takeover");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut views = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = name
            .strip_prefix("plugin-")
            .and_then(|rest| rest.strip_suffix(".json"))
        else {
            continue;
        };
        // Selections and descriptors carry their own suffixes; only the bare
        // ownership manifests enumerate here.
        if rest.ends_with(".target") || rest.ends_with("-selection") {
            continue;
        }
        if seen.iter().any(|key| key == &format!("plugin-{rest}")) {
            continue;
        }
        let Some((plugin_id, contribution_id)) = rest.rsplit_once('.') else {
            continue;
        };
        let key = format!("plugin-{rest}");
        let binding = Binding {
            identity: InstallationIdentity {
                installation_id: String::new(),
                plugin_id: plugin_id.to_owned(),
                package_digest: String::new(),
            },
            contribution: contribution_id.to_owned(),
            owner: Owner {
                installation_id: String::new(),
                provider_instance: contribution_id.to_owned(),
                account_generation: None,
            },
            grant_epoch: 0,
        };
        let name = Localized {
            en: format!("{plugin_id} · {contribution_id}"),
            zh_cn: format!("{plugin_id} · {contribution_id}"),
            zh_tw: format!("{plugin_id} · {contribution_id}"),
        };
        let descriptor = read_descriptor(desktop, &key)
            .ok()
            .flatten()
            .map(|record| match record {
                RecordedDescriptor::Bound { setup, .. } | RecordedDescriptor::Unbound(setup) => {
                    setup
                }
            });
        views.push(match descriptor {
            Some(setup) => view_for(desktop, &key, setup, &binding, name, false),
            None => PluginClientView {
                installation_id: String::new(),
                plugin_id: plugin_id.to_owned(),
                contribution_id: contribution_id.to_owned(),
                name,
                config_path: String::new(),
                detected: false,
                state:
                    "error: the takeover descriptor is missing, so the fields cannot be restored"
                        .into(),
                conflicts: 0,
                managed_fields: Vec::new(),
                plugin_present: false,
            },
        });
    }
    views
}

/// Bind the preview to its write intent: the config hash, the exact field
/// changes, the offered classes, the resolved target and the grant identity,
/// plus the three durable files it will touch. A change to any of them expires
/// the confirmation.
fn bind_preview(
    desktop: &Desktop,
    key: &str,
    binding: &Binding,
    proposal: &mut TakeoverProposal,
    snapshot: &zroutery_core::agent_takeover::PluginClientSnapshot,
    classes: &[zroutery_core::agent_takeover::TierClass],
) -> Result<(), String> {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    proposal.fingerprint.hash(&mut hash);
    snapshot.config_hash.hash(&mut hash);
    // The resolved target and the grant that authorizes the write are part of
    // what was confirmed: one declaration can resolve elsewhere, and an update
    // or a re-activation changes the identity and the epoch.
    snapshot.config_path.as_os_str().hash(&mut hash);
    binding.identity.installation_id.hash(&mut hash);
    binding.identity.package_digest.hash(&mut hash);
    binding.grant_epoch.hash(&mut hash);
    serde_json::to_vec(&proposal.changes)
        .map_err(|error| error.to_string())?
        .hash(&mut hash);
    catalogue_fingerprint(classes).hash(&mut hash);
    for path in [
        store_path(desktop, key),
        descriptor_path(desktop, key),
        selection_path(desktop, key),
    ] {
        read_optional(&path)?.hash(&mut hash);
    }
    proposal.fingerprint = format!("{:016x}", hash.finish());
    Ok(())
}

/// Everything an apply needs, recomputed from the live package and the live
/// file so the confirmation always describes what will actually change.
fn plan(
    desktop: &Desktop,
    installation_id: &str,
    contribution_id: &str,
    options: Option<&ClientSetupOptions>,
    capabilities: &[Capability],
) -> Result<Planned, String> {
    let (binding, package) =
        authorized_binding(desktop, installation_id, contribution_id, capabilities)?;
    let setup = setup_of(&package, contribution_id)?;
    let adapter = PluginClientAdapter::from_setup(&setup)?;
    let key = client_key(&package.manifest.id, contribution_id);
    let store = takeover_store(desktop, &key)?;
    let target = desktop
        .plugin_client_target(Some(&selection_path(desktop, &key)), options)
        .ok_or("configure the gateway token and at least one enabled model first")?;
    let snapshot_path = adapter.config_path()?;
    // The descriptor records the file the last adoption actually wrote. The
    // declaration resolves through a mutable environment, so a same-named
    // variable can now point somewhere else; adopting there would replace the
    // recorded originals of the first target and lose its restore path.
    if store.state() == OwnershipState::Adopted {
        match read_descriptor(desktop, &key)? {
            None => {
                return Err(
                    "the takeover descriptor is missing, so the file it wrote cannot be \
                     proven. Verify the client path before releasing it."
                        .into(),
                );
            }
            Some(RecordedDescriptor::Unbound(_)) => {
                return Err(
                    "the takeover record predates target binding, so the file it wrote cannot \
                     be proven. Verify the client path and release it before applying again."
                        .into(),
                );
            }
            Some(RecordedDescriptor::Bound {
                setup: recorded,
                config_path,
            }) => {
                if config_path != snapshot_path {
                    return Err(format!(
                        "this takeover was recorded for {} but its declaration now resolves to \
                         {}. Release the existing takeover before applying it at a new location.",
                        config_path.display(),
                        snapshot_path.display()
                    ));
                }
                if !same_declaration(&recorded, &setup) {
                    return Err(
                        "the plugin changed its client declaration since this takeover was \
                         applied. Release the existing takeover before applying the new one."
                            .into(),
                    );
                }
            }
        }
    }
    let snapshot = adapter.read_config()?;
    if snapshot.config_path != snapshot_path {
        return Err(
            "the client configuration path changed while the takeover was planned; try again"
                .into(),
        );
    }
    let fields = adapter.take_over_fields(&target)?;
    // Core refuses an adoption that would capture a credential it cannot
    // restore, or a slot that is not a string/null. Run the same check before
    // the preview captures any original value.
    adapter.validate_adoption(&snapshot, &fields)?;
    let paths: Vec<String> = fields.iter().map(|field| field.path.clone()).collect();
    let managed: HashMap<String, serde_json::Value> = fields
        .iter()
        .map(|field| (field.path.clone(), field.value.clone()))
        .collect();
    let current = extract_field_values(&snapshot.raw, &paths);
    let mut proposal = store.plan_adopt(&paths, &current, &managed)?;
    bind_preview(
        desktop,
        &key,
        &binding,
        &mut proposal,
        &snapshot,
        &target.classes,
    )?;
    redact_preview(&mut proposal, &setup, &target.token);
    Ok(Planned {
        binding,
        package,
        setup,
        adapter,
        key,
        store,
        target,
        snapshot,
        fields,
        proposal,
    })
}

struct Planned {
    binding: Binding,
    package: Arc<Package>,
    setup: ClientSetup,
    adapter: PluginClientAdapter,
    key: String,
    store: Arc<TakeoverStore>,
    target: zroutery_core::agent_takeover::GatewayTarget,
    snapshot: zroutery_core::agent_takeover::PluginClientSnapshot,
    fields: Vec<zroutery_core::agent_takeover::ManagedField>,
    proposal: TakeoverProposal,
}

/// The path of the gateway-key slot, which holds the local gateway credential.
fn gateway_key_path(setup: &ClientSetup) -> Option<&str> {
    setup
        .managed_slots
        .iter()
        .find(|slot| slot.slot == ManagedSlot::GatewayKey)
        .map(|slot| slot.path.as_str())
}

fn declared(setup: &ClientSetup, path: &str) -> bool {
    setup.managed_slots.iter().any(|slot| slot.path == path)
}

/// The declaration parts that decide where and how a takeover writes: the
/// field program, the resolved target shape and the slot-to-path mapping. A
/// change to any of them makes the recorded originals ambiguous, so the old
/// takeover must be released first.
fn same_declaration(recorded: &ClientSetup, live: &ClientSetup) -> bool {
    recorded.target_schema == live.target_schema
        && recorded.service == live.service
        && recorded.target.environment == live.target.environment
        && recorded.target.default_directory == live.target.default_directory
        && recorded.target.relative == live.target.relative
        && recorded.target.format == live.target.format
        && slot_mapping(recorded) == slot_mapping(live)
}

/// Slot roles paired with their paths, in path order so a reordered manifest
/// list is not a change while a swapped role is.
fn slot_mapping(setup: &ClientSetup) -> Vec<(String, ManagedSlot, Option<GatewayUrlForm>)> {
    let mut mapping: Vec<_> = setup
        .managed_slots
        .iter()
        .map(|slot| (slot.path.clone(), slot.slot, slot.url_form))
        .collect();
    mapping.sort_by(|left, right| left.0.cmp(&right.0));
    mapping
}

/// The rule core applies before it writes a slot (`PluginClientAdapter`): a
/// slot value is a string or null, never a whole object. Anything else is a
/// config subtree, not a gateway value, and is not serialized to the UI.
fn slot_scalar(value: &serde_json::Value) -> bool {
    value.is_string() || value.is_null()
}

/// One value for the webview: absence stays absence, null stays null, a
/// sensitive path or a known credential is masked, and a non-scalar is masked
/// rather than serialized as a whole object.
fn visible(
    value: &Option<serde_json::Value>,
    sensitive: bool,
    credential: Option<&serde_json::Value>,
) -> Option<serde_json::Value> {
    match value {
        None => None,
        Some(value) if value.is_null() => Some(serde_json::Value::Null),
        Some(value) if sensitive || credential.is_some_and(|known| known == value) => {
            Some(serde_json::json!(REDACTED))
        }
        Some(value) if slot_scalar(value) => Some(value.clone()),
        Some(_) => Some(serde_json::json!(REDACTED)),
    }
}

/// A value that came from the client or the user, never from the host: only
/// the null/absent distinction is kept.
fn visible_external(value: &serde_json::Value) -> serde_json::Value {
    if value.is_null() {
        serde_json::Value::Null
    } else {
        serde_json::json!(REDACTED)
    }
}

/// Preview and conflict views travel to the webview, which also runs plugin UI
/// code. Client-authored values are masked, the credential slot is always
/// masked, and a slot holding anything but a string/null is masked as a whole
/// object. The fingerprint was bound to the real values before this runs, so
/// masking the returned copy changes nothing the apply compares.
fn redact_preview(proposal: &mut TakeoverProposal, setup: &ClientSetup, credential: &str) {
    let key = gateway_key_path(setup);
    let credential = serde_json::json!(credential);
    for change in &mut proposal.changes {
        let is_key = key == Some(change.field_path.as_str());
        change.current = visible(&change.current, true, Some(&credential));
        change.managed = visible(&change.managed, is_key, Some(&credential));
    }
}

fn redact_conflicts(conflicts: &mut [FieldConflict], setup: &ClientSetup, credential: &str) {
    let key = gateway_key_path(setup);
    let credential = serde_json::json!(credential);
    for conflict in conflicts {
        let sensitive =
            key == Some(conflict.field_path.as_str()) || !declared(setup, &conflict.field_path);
        conflict.original_value = visible(&conflict.original_value, true, Some(&credential));
        conflict.last_applied = visible(&conflict.last_applied, sensitive, Some(&credential));
        conflict.current_external = visible_external(&conflict.current_external);
    }
}

/// Preview one declared client's takeover. Read-only and fingerprint-bound.
pub fn plugin_client_preview(
    desktop: &Desktop,
    installation_id: &str,
    contribution_id: &str,
    options: &ClientSetupOptions,
) -> Result<PluginClientPreview, String> {
    let _files = desktop.client_files_guard();
    desktop.recover_client_files_for_plugins()?;
    let planned = plan(
        desktop,
        installation_id,
        contribution_id,
        Some(options),
        &[Capability::ClientRegister, Capability::ClientSetupPropose],
    )?;
    Ok(PluginClientPreview {
        installation_id: planned.binding.identity.installation_id.clone(),
        plugin_id: planned.package.manifest.id.clone(),
        contribution_id: planned.binding.contribution.clone(),
        proposal: planned.proposal,
        config_path: planned.snapshot.config_path.display().to_string(),
        gateway_url: planned.target.base_url,
        classes: planned.target.classes,
    })
}

/// Take one declared client over: record what would be replaced, write the
/// gateway into its config, record what was written.
///
/// `expected_fingerprint` is the proposal digest the confirmation was rendered
/// from; the apply refuses when the config — or any of the three durable files
/// — has moved since.
pub fn plugin_client_apply(
    desktop: &Desktop,
    installation_id: &str,
    contribution_id: &str,
    options: &ClientSetupOptions,
    expected_fingerprint: &str,
) -> Result<PluginClientView, String> {
    let _files = desktop.client_files_guard();
    desktop.recover_client_files_for_plugins()?;
    let planned = plan(
        desktop,
        installation_id,
        contribution_id,
        Some(options),
        &[Capability::ClientRegister, Capability::ClientSetupPropose],
    )?;
    if expected_fingerprint != planned.proposal.fingerprint {
        return Err(
            "the client's config changed since the takeover was previewed. Refresh and review \
             the changes again before confirming."
                .into(),
        );
    }
    // The write runs under the same authority lock that validated the grant:
    // a revoke, an update or a re-activation cannot interleave between the
    // check and the commit. The lock covers only this bounded file work.
    let manager = desktop
        .plugins
        .manager
        .as_ref()
        .map_err(|error| error.to_string())?;
    let binding = planned.binding.clone();
    let contribution = binding.contribution.clone();
    manager
        .authority
        .with_authorized(
            &binding,
            Principal::HostBinding,
            Capability::ClientSetupPropose,
            Scope::contribution(&contribution),
            || Ok(commit_planned(desktop, planned, options, contribution_id)),
        )
        .map_err(|error| error.to_string())?
}

/// Publish an authorized takeover plan. Runs under the authority lock, so it
/// must not re-enter the authority.
fn commit_planned(
    desktop: &Desktop,
    planned: Planned,
    options: &ClientSetupOptions,
    contribution_id: &str,
) -> Result<PluginClientView, String> {
    // Core validates the live file, stages the exact-byte patch and records
    // the originals in one step; no original value is read before that check.
    let (ownership, change) =
        planned
            .adapter
            .prepare_adoption(&planned.store, &planned.snapshot, &planned.fields)?;
    let mut changes = vec![change];
    let descriptor = persisted_descriptor(&planned.setup, &planned.snapshot.config_path)?;
    changes.push(FileChange {
        before: read_optional(&descriptor_path(desktop, &planned.key))?,
        path: descriptor_path(desktop, &planned.key),
        after: Some(descriptor),
    });
    let selection = serde_json::to_vec_pretty(options).map_err(|error| error.to_string())?;
    changes.push(FileChange {
        before: read_optional(&selection_path(desktop, &planned.key))?,
        path: selection_path(desktop, &planned.key),
        after: Some(selection),
    });
    if let Some(manifest) = ownership.file {
        changes.push(manifest);
    }
    // Every live file, original-value manifest, descriptor and selection is
    // staged before the first publication. A crash rolls the set forward.
    file_transaction::commit(&journal_dir(desktop), &changes)?;
    planned.store.reload()?;
    Ok(view_for(
        desktop,
        &planned.key,
        planned.setup.clone(),
        &planned.binding,
        localized_name(&planned.package, contribution_id),
        true,
    ))
}

/// Give one declared client's managed fields back, deciding every detected
/// conflict with `strategy`.
///
/// This is a host-owned recovery action: the values being restored are the
/// ones the host wrote, so it needs no live plugin grant and works after the
/// package is gone, through the persisted descriptor.
pub fn plugin_client_release(
    desktop: &Desktop,
    plugin_id: &str,
    contribution_id: &str,
    strategy: ConflictResolution,
) -> Result<PluginClientReleaseView, String> {
    let _files = desktop.client_files_guard();
    desktop.recover_client_files_for_plugins()?;
    let key = client_key(plugin_id, contribution_id);
    let store = takeover_store(desktop, &key)?;
    if store.state() != OwnershipState::Adopted {
        return Err("client is not currently adopted".into());
    }
    // The descriptor records the declaration and the file it was adopted at.
    // A live installation may have moved its target since; following it would
    // restore into a different file and leave the adopted one pointing at the
    // gateway. A missing or unbound record cannot prove its target.
    let recorded = read_descriptor(desktop, &key)?
        .ok_or("the takeover descriptor is missing, so the fields cannot be restored")?;
    let (setup, recorded_path) = match recorded {
        RecordedDescriptor::Bound { setup, config_path } => (setup, Some(config_path)),
        RecordedDescriptor::Unbound(setup) => (setup, None),
    };
    let adapter = PluginClientAdapter::from_setup(&setup)?;
    let snapshot = adapter.read_config()?;
    match recorded_path {
        Some(path) if path != snapshot.config_path => {
            return Err(format!(
                "this takeover was recorded for {} but its declaration now resolves to {}. \
                 Nothing was restored; point the declared environment back at the recorded file.",
                path.display(),
                snapshot.config_path.display()
            ));
        }
        None => {
            return Err(
                "the takeover record predates target binding, so the file it wrote cannot be \
                 proven. Verify the client path before restoring it."
                    .into(),
            );
        }
        _ => {}
    }
    let manifest = store.manifest().ok_or("client ownership is missing")?;
    let current = extract_field_values(&snapshot.raw, &manifest.managed_fields);
    let mut prepared = store.prepare_release_transaction(&current, strategy)?;
    let credential = desktop.core.config().server.auth_token.clone();
    redact_conflicts(&mut prepared.conflicts, &setup, &credential);
    let mut changes = vec![adapter.prepare_release(&snapshot, &prepared.effective)?];
    if let Some(manifest) = prepared.ownership.file {
        changes.push(manifest);
    }
    file_transaction::commit(&journal_dir(desktop), &changes)?;
    store.reload()?;
    Ok(PluginClientReleaseView {
        report: prepared.report,
        conflicts: prepared.conflicts,
        state: match store.state() {
            OwnershipState::Verified => "verified".into(),
            OwnershipState::Adopted => "adopted".into(),
            OwnershipState::Releasing => "releasing".into(),
            OwnershipState::Released => "released".into(),
        },
    })
}

#[cfg(all(test, feature = "plugin"))]
mod tests {
    use super::*;
    use crate::secrets::KeychainSecrets;
    use zroutery_core::config::AppConfig;
    use zroutery_plugin_host::lifecycle::Installation;

    /// A unique directory under the system temp root. The repository's own
    /// tests use this instead of a test-only dependency for temporary trees.
    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zroutery-plugin-client-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn desktop() -> (Arc<Desktop>, std::path::PathBuf) {
        let dir = temp_dir("desktop");
        let config: AppConfig = serde_json::from_value(serde_json::json!({
            "server": {"auth_token": "fixture-local-token"},
            "providers": [
                {"id": "p", "name": "Provider", "kind": "openai_compatible",
                 "base_url": "https://example.invalid"}
            ],
            "models": [
                {"provider_id": "p", "upstream_model": "m", "effort_levels": ["high"],
                 "context_window": 64000}
            ]
        }))
        .unwrap();
        let secrets = Arc::new(KeychainSecrets::new(format!(
            "app.zroutery.test.{}",
            uuid::Uuid::new_v4()
        )));
        (Arc::new(Desktop::new(dir.clone(), config, secrets)), dir)
    }

    /// One package that declares a takeover client whose target lives under
    /// `env_var`; a different value is a different digest, as an update is.
    fn package(env_var: &str) -> Package {
        package_with(env_var, |_| {})
    }

    /// The same declaration with one edit applied to the manifest JSON, so a
    /// test can model a plugin update that changes a slot or a format.
    fn package_with(env_var: &str, edit: impl FnOnce(&mut serde_json::Value)) -> Package {
        let mut manifest = manifest(env_var);
        edit(&mut manifest);
        Package::from_files(
            BTreeMap::from([(
                "zroutery.plugin.json".to_owned(),
                serde_json::to_vec(&manifest).unwrap(),
            )]),
            true,
        )
        .unwrap()
    }

    fn manifest(env_var: &str) -> serde_json::Value {
        serde_json::json!({
            "manifest_version": 1, "id": "dev.test.agent", "version": "1.0.0",
            "name": {"en": "Agent", "zh-CN": "代理", "zh-TW": "代理"},
            "host_api": {"major": 1, "min_minor": 0},
            "runtime": null, "requires": [],
            "permissions": [
                {"capability": "client.register", "principal": "host_binding",
                 "contributions": ["agent"], "reason": {"en": "Register", "zh-CN": "注册", "zh-TW": "註冊"}},
                {"capability": "client.setup.propose", "principal": "host_binding",
                 "contributions": ["agent"], "reason": {"en": "Propose", "zh-CN": "预览", "zh-TW": "預覽"}}
            ],
            "contributions": {"clients": [{
                "id": "agent",
                "name": {"en": "Agent", "zh-CN": "代理", "zh-TW": "代理"},
                "setup": {
                    "target_schema": "generic_gateway",
                    "service": {"id": "host.client.generic", "api": {"major": 1, "min_minor": 0}},
                    "target": {
                        "binary": "agentcli",
                        "environment": env_var,
                        "default_directory": ".agent",
                        "relative": "settings.json",
                        "format": "json"
                    },
                    "managed_slots": [
                        {"slot": "gateway_url", "path": "api.baseUrl", "url_form": "root"},
                        {"slot": "gateway_key", "path": "api.token"},
                        {"slot": "default_model", "path": "model"}
                    ]
                }
            }]}
        })
    }

    /// Install and activate the package. `activate` checks the requested
    /// permissions against the manifest, so a test that wants a live client
    /// must ask for exactly what the declaration granted.
    fn installed(desktop: &Desktop, env_var: &str) -> Installation {
        let package = package(env_var);
        let permissions = package.manifest.permissions.clone();
        let manager = desktop.plugins.manager.as_ref().unwrap();
        let installation = manager.install(package).unwrap();
        manager
            .activate(&installation.grant.identity.installation_id, permissions)
            .unwrap()
    }

    /// Publish a new package version and approve its declaration again, as an
    /// update followed by activation would.
    fn reinstall(desktop: &Desktop, installation_id: &str, package: Package) {
        let permissions = package.manifest.permissions.clone();
        let manager = desktop.plugins.manager.as_ref().unwrap();
        manager.update(installation_id, package).unwrap();
        manager.activate(installation_id, permissions).unwrap();
    }

    fn original_config() -> serde_json::Value {
        serde_json::json!({
            "model": "native",
            "api": {"baseUrl": "https://elsewhere"}
        })
    }

    fn write_config(config_dir: &std::path::Path, value: &serde_json::Value) -> std::path::PathBuf {
        let path = config_dir.join("settings.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, serde_json::to_string_pretty(value).unwrap()).unwrap();
        path
    }

    fn env_var_name() -> String {
        // The declaration validator only accepts an environment name made of
        // uppercase ASCII, digits and underscores.
        format!("ZR_AGENT_HOME_{}", uuid::Uuid::new_v4().simple()).to_uppercase()
    }

    /// Drop the desktop before its directories: an open store or database on
    /// Windows would otherwise keep the tree from being removed.
    fn cleanup(desktop: Arc<Desktop>, envs: &[&str], dirs: &[&std::path::Path]) {
        drop(desktop);
        for env in envs {
            std::env::remove_var(*env);
        }
        for dir in dirs {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn a_declared_client_takes_over_and_gives_back() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();

        let views = plugin_clients(&desktop);
        assert_eq!(views.len(), 1, "one declared client");
        assert!(views[0].plugin_present);
        assert!(views[0].detected, "the config file exists");
        assert_eq!(views[0].name.en, "Agent");
        assert_eq!(views[0].config_path, config_path.display().to_string());

        let options = ClientSetupOptions {
            default_class: Some("p-m".into()),
            standby: false,
        };
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        let managed_url = preview
            .proposal
            .changes
            .iter()
            .find(|change| change.field_path == "api.baseUrl")
            .unwrap();
        assert_eq!(
            managed_url.managed,
            Some(serde_json::json!("http://127.0.0.1:8787"))
        );
        assert_eq!(
            managed_url.current,
            Some(serde_json::json!(REDACTED)),
            "client-authored values never leave the host"
        );
        let managed_model = preview
            .proposal
            .changes
            .iter()
            .find(|change| change.field_path == "model")
            .unwrap();
        assert_eq!(managed_model.managed, Some(serde_json::json!("p-m")));

        let view = plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();
        assert_eq!(view.state, "adopted");
        assert_eq!(view.managed_fields.len(), 3);
        let written: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(written["api"]["token"], "fixture-local-token");
        assert_eq!(written["model"], "p-m");
        // The descriptor and selection were persisted beside the manifest.
        assert!(descriptor_path(&desktop, &client_key("dev.test.agent", "agent")).is_file());
        match read_descriptor(&desktop, &client_key("dev.test.agent", "agent")).unwrap() {
            Some(RecordedDescriptor::Bound {
                config_path: recorded,
                ..
            }) => assert_eq!(recorded, config_path, "the descriptor binds its target"),
            _ => panic!("the descriptor records the adopted target"),
        }

        // Release is host-owned: it restores the original values.
        let release = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        )
        .unwrap();
        assert_eq!(release.state, "released");
        let restored: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(restored, original_config());
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn a_stale_fingerprint_never_writes() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(
            &desktop,
            &installation.grant.identity.installation_id,
            "agent",
            &options,
        )
        .unwrap();
        // The user (or the client itself) edits the file between preview and
        // confirm; the apply must refuse instead of overwriting unseen values.
        let mut moved = original_config();
        moved["model"] = serde_json::json!("user-picked");
        std::fs::write(&config_path, serde_json::to_string_pretty(&moved).unwrap()).unwrap();
        let Err(error) = plugin_client_apply(
            &desktop,
            &installation.grant.identity.installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        ) else {
            panic!("a stale fingerprint must be refused");
        };
        assert!(error.contains("changed since"), "{error}");
        let live: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(live, moved, "the file was not touched");
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn a_disabled_plugin_leaves_a_restorable_orphan() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(
            &desktop,
            &installation.grant.identity.installation_id,
            "agent",
            &options,
        )
        .unwrap();
        plugin_client_apply(
            &desktop,
            &installation.grant.identity.installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();
        // Disabling revokes the grant: the client no longer enumerates as
        // live, and a preview is refused.
        desktop
            .plugins
            .manager
            .as_ref()
            .unwrap()
            .disable(&installation.grant.identity.installation_id)
            .unwrap();
        let views = plugin_clients(&desktop);
        assert_eq!(views.len(), 1);
        assert!(!views[0].plugin_present, "orphaned");
        assert_eq!(views[0].state, "adopted", "the store still holds ownership");
        assert!(plugin_client_preview(
            &desktop,
            &installation.grant.identity.installation_id,
            "agent",
            &options,
        )
        .is_err());
        // But the host can still restore what it wrote, through the descriptor.
        let release = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        )
        .unwrap();
        assert_eq!(release.state, "released");
        let restored: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(restored, original_config());
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn release_restores_the_original_path_after_the_declaration_moves() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();

        // The next package version declares another target directory. A
        // release that followed the installed package would restore into the
        // new file and leave the adopted one pointing at the gateway.
        let moved_home = temp_dir("moved");
        let moved_env = env_var_name();
        std::env::set_var(moved_env.as_str(), moved_home.as_path());
        let moved_config = write_config(
            &moved_home,
            &serde_json::json!({"api": {"token": "moved"}, "model": "moved"}),
        );
        let moved = package(&moved_env);
        let permissions = moved.manifest.permissions.clone();
        let manager = desktop.plugins.manager.as_ref().unwrap();
        manager.update(&installation_id, moved).unwrap();
        manager.activate(&installation_id, permissions).unwrap();

        let release = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        )
        .unwrap();
        assert_eq!(release.state, "released");
        let restored: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(restored, original_config(), "the adopted file was restored");
        let untouched: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&moved_config).unwrap()).unwrap();
        assert_eq!(
            untouched,
            serde_json::json!({"api": {"token": "moved"}, "model": "moved"}),
            "the moved declaration was never written"
        );
        cleanup(
            desktop,
            &[env_var.as_str(), moved_env.as_str()],
            &[dir.as_path(), home.as_path(), moved_home.as_path()],
        );
    }

    #[test]
    fn preview_and_release_views_never_carry_the_gateway_credential() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions {
            default_class: Some("p-m".into()),
            standby: false,
        };
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        let credential = preview
            .proposal
            .changes
            .iter()
            .find(|change| change.field_path == "api.token")
            .unwrap();
        assert_eq!(credential.managed, Some(serde_json::json!(REDACTED)));
        assert_eq!(
            credential.current, None,
            "an absent slot stays absent instead of becoming a value"
        );
        let url = preview
            .proposal
            .changes
            .iter()
            .find(|change| change.field_path == "api.baseUrl")
            .unwrap();
        assert_eq!(
            url.managed,
            Some(serde_json::json!("http://127.0.0.1:8787")),
            "non-credential fields stay readable"
        );
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();

        // Delete the managed token and replace another slot with a whole
        // object: release still works (the key is gone, not foreign) and must
        // mask everything the client wrote.
        let mut edited: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        let _ = edited["api"].as_object_mut().unwrap().remove("token");
        edited["model"] = serde_json::json!({"nested": "secret"});
        std::fs::write(&config_path, serde_json::to_string_pretty(&edited).unwrap()).unwrap();
        let release = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::Skip,
        )
        .unwrap();
        let conflict = release
            .conflicts
            .iter()
            .find(|conflict| conflict.field_path == "api.token")
            .unwrap();
        assert_eq!(conflict.original_value, None);
        assert_eq!(conflict.last_applied, Some(serde_json::json!(REDACTED)));
        assert_eq!(conflict.current_external, serde_json::Value::Null);
        let model = release
            .conflicts
            .iter()
            .find(|conflict| conflict.field_path == "model")
            .unwrap();
        assert_eq!(model.original_value, Some(serde_json::json!(REDACTED)));
        assert_eq!(
            model.current_external,
            serde_json::json!(REDACTED),
            "a whole object is never serialized as a slot value"
        );
        let serialized = serde_json::to_string(&release).unwrap();
        for secret in ["fixture-local-token", "nested", "secret", "native"] {
            assert!(
                !serialized.contains(secret),
                "{secret} leaked into the release view"
            );
        }
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn a_repointed_environment_cannot_overwrite_the_adopted_target() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();

        // The same variable now names another directory. Every operation that
        // would write must refuse: the recorded originals belong to the first
        // file.
        let other_home = temp_dir("other");
        let other_config = write_config(&other_home, &serde_json::json!({"model": "other"}));
        std::env::set_var(env_var.as_str(), other_home.as_path());
        let Err(error) = plugin_client_preview(&desktop, &installation_id, "agent", &options)
        else {
            panic!("a repointed target must be refused");
        };
        assert!(error.contains("resolves to"), "{error}");
        let Err(error) = plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        ) else {
            panic!("a repointed target must be refused");
        };
        assert!(error.contains("resolves to"), "{error}");
        let Err(error) = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        ) else {
            panic!("a repointed target must be refused");
        };
        assert!(error.contains("Nothing was restored"), "{error}");
        let untouched: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&other_config).unwrap()).unwrap();
        assert_eq!(untouched, serde_json::json!({"model": "other"}));

        // Pointing it back restores the normal path: a controlled failure does
        // not strand the takeover.
        std::env::set_var(env_var.as_str(), home.as_path());
        let release = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        )
        .unwrap();
        assert_eq!(release.state, "released");
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path(), other_home.as_path()],
        );
    }

    #[test]
    fn a_missing_descriptor_is_not_guessed_from_the_installed_package() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();
        let key = client_key("dev.test.agent", "agent");
        // A bare v1 descriptor is the declaration only: it cannot prove its
        // target, so even a preview is refused.
        let recorded = read_descriptor(&desktop, &key).unwrap().unwrap();
        let setup = match recorded {
            RecordedDescriptor::Bound { setup, .. } => setup,
            RecordedDescriptor::Unbound(_) => unreachable!("the apply wrote a bound record"),
        };
        std::fs::write(
            descriptor_path(&desktop, &key),
            serde_json::to_vec_pretty(&setup).unwrap(),
        )
        .unwrap();
        let Err(error) = plugin_client_preview(&desktop, &installation_id, "agent", &options)
        else {
            panic!("an unbound record must be refused");
        };
        assert!(error.contains("predates target binding"), "{error}");
        std::fs::remove_file(descriptor_path(&desktop, &key)).unwrap();

        // The package is still installed, but it cannot prove which file the
        // adoption wrote: every operation refuses instead of guessing.
        let Err(error) = plugin_client_preview(&desktop, &installation_id, "agent", &options)
        else {
            panic!("a missing descriptor must be refused");
        };
        assert!(error.contains("descriptor is missing"), "{error}");
        let Err(error) =
            plugin_client_apply(&desktop, &installation_id, "agent", &options, "stale")
        else {
            panic!("a missing descriptor must be refused");
        };
        assert!(error.contains("descriptor is missing"), "{error}");

        // The package is still installed, but it cannot prove which file the
        // adoption wrote: the host refuses instead of restoring a guess.
        let Err(error) = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        ) else {
            panic!("a missing descriptor must be refused");
        };
        assert!(error.contains("descriptor is missing"), "{error}");
        let still: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(still["api"]["token"], "fixture-local-token");
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn recovery_refreshes_the_plugin_store_cache() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();
        let key = client_key("dev.test.agent", "agent");
        let store = takeover_store(&desktop, &key).unwrap();
        assert_eq!(store.state(), OwnershipState::Adopted);
        // A recovered transaction can leave a newer manifest on disk while
        // this process still holds the old one.
        let mut manifest = store.manifest().unwrap();
        manifest.state = OwnershipState::Released;
        manifest.released_at = Some(chrono::Utc::now().timestamp());
        manifest.generation += 1;
        std::fs::write(
            store_path(&desktop, &key),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
        let views = plugin_clients(&desktop);
        assert_eq!(views.len(), 1);
        assert_eq!(
            views[0].state, "released",
            "recovery reloaded the plugin store, not only the built-in ones"
        );
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn a_regranted_installation_expires_the_confirmation() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();

        // Disable and activate again: a new epoch, so the confirmation made
        // against the old grant must expire.
        let manager = desktop.plugins.manager.as_ref().unwrap();
        let permissions = manager
            .list()
            .unwrap()
            .into_iter()
            .find(|installation| installation.grant.identity.installation_id == installation_id)
            .unwrap()
            .grant
            .permissions
            .clone();
        manager.disable(&installation_id).unwrap();
        manager.activate(&installation_id, permissions).unwrap();

        let Err(error) = plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        ) else {
            panic!("a new grant epoch must expire the confirmation");
        };
        assert!(error.contains("changed since"), "{error}");
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn a_populated_credential_slot_is_refused_before_preview() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config = serde_json::json!({
            "model": "native",
            "api": {"baseUrl": "https://elsewhere", "token": "user-key"}
        });
        let config_path = write_config(&home, &config);
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();

        // Core has no vault for a key it did not write, so the preview must
        // not capture it either.
        let Err(error) = plugin_client_preview(&desktop, &installation_id, "agent", &options)
        else {
            panic!("a populated credential slot must be refused");
        };
        assert!(error.contains("populated credential"), "{error}");
        let Err(error) =
            plugin_client_apply(&desktop, &installation_id, "agent", &options, "stale")
        else {
            panic!("a populated credential slot must be refused");
        };
        assert!(error.contains("populated credential"), "{error}");
        assert!(!descriptor_path(&desktop, &client_key("dev.test.agent", "agent")).exists());
        let live: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(live, config, "the client file was not touched");
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn release_refuses_an_unmanaged_external_credential() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        let config_path = write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();

        // Somebody put a key of their own into the managed slot. Restoring
        // would overwrite a credential the host never recorded.
        let mut edited: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        edited["api"]["token"] = serde_json::json!("external-token");
        std::fs::write(&config_path, serde_json::to_string_pretty(&edited).unwrap()).unwrap();
        let Err(error) = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        ) else {
            panic!("an unmanaged credential must be refused");
        };
        assert!(error.contains("unmanaged credential"), "{error}");
        let live: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&config_path).unwrap()).unwrap();
        assert_eq!(
            live["api"]["token"], "external-token",
            "nothing was rewritten"
        );
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }

    #[test]
    fn a_changed_declaration_requires_release_first() {
        let (desktop, dir) = desktop();
        let home = temp_dir("home");
        let env_var = env_var_name();
        std::env::set_var(env_var.as_str(), home.as_path());
        write_config(&home, &original_config());
        let installation = installed(&desktop, &env_var);
        let installation_id = installation.grant.identity.installation_id.clone();
        let options = ClientSetupOptions::default();
        let preview = plugin_client_preview(&desktop, &installation_id, "agent", &options).unwrap();
        plugin_client_apply(
            &desktop,
            &installation_id,
            "agent",
            &options,
            &preview.proposal.fingerprint,
        )
        .unwrap();

        // The declaration is updated under the same target path: first the
        // file format, then the slot roles.
        reinstall(
            &desktop,
            &installation_id,
            package_with(&env_var, |manifest| {
                manifest["contributions"]["clients"][0]["setup"]["target"]["format"] =
                    serde_json::json!("toml");
            }),
        );
        let Err(error) = plugin_client_preview(&desktop, &installation_id, "agent", &options)
        else {
            panic!("a changed format must be refused");
        };
        assert!(error.contains("changed its client declaration"), "{error}");

        reinstall(
            &desktop,
            &installation_id,
            package_with(&env_var, |manifest| {
                manifest["contributions"]["clients"][0]["setup"]["managed_slots"] = serde_json::json!([
                    {"slot": "gateway_url", "path": "api.baseUrl", "url_form": "root"},
                    {"slot": "gateway_key", "path": "model"},
                    {"slot": "default_model", "path": "api.token"}
                ]);
            }),
        );
        let Err(error) = plugin_client_preview(&desktop, &installation_id, "agent", &options)
        else {
            panic!("a changed slot mapping must be refused");
        };
        assert!(error.contains("changed its client declaration"), "{error}");

        // The recorded declaration still releases the original target safely.
        let release = plugin_client_release(
            &desktop,
            "dev.test.agent",
            "agent",
            ConflictResolution::KeepExternal,
        )
        .unwrap();
        assert_eq!(release.state, "released");
        cleanup(
            desktop,
            &[env_var.as_str()],
            &[dir.as_path(), home.as_path()],
        );
    }
}
