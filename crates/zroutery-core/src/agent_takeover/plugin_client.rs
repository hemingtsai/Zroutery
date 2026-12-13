//! The takeover engine for plugin-declared clients.
//!
//! A plugin's [`ClientSetup`] names where a client keeps its configuration and
//! which dotted fields carry the gateway URL, the local gateway token and an
//! optional default model. The host executes everything: this adapter reads the
//! file, derives the managed fields from the declared slots, and stages the
//! exact-byte changes through the same transaction machinery the built-in
//! adapters use. Plugin code never sees the file content or the token.
//!
//! There is deliberately no [`super::AgentType`] here. A plugin client is not one of
//! the four built-in agents — it has no variant in a persisted enum, no entry
//! in the built-in field programs, and no per-agent command surface. The
//! composition layer opens a separate [`super::TakeoverStore`] per declared client and
//! drives it through this adapter; the ownership manifest, the conflict model
//! and the atomic write are all shared.
//!
//! # What v1 writes
//!
//! The `generic_gateway` field program only: one URL field (in the shape the
//! plugin declares), one token field and one optional default-model field. A
//! class catalog is refused at manifest validation because a model table's
//! shape is client-specific and cannot be verified for a client the host does
//! not know; a write that "succeeds" into the wrong shape would route nothing.

use super::clients::ManagedField;
use super::declarations::binary_on_path;
use super::fs::{self, ConfigFormat};
use super::gateway::{openai_base, validate_gateway_target, GatewayTarget};
use super::ownership::{extract_field_values, OwnershipManifest, PreparedOwnership, TakeoverStore};
use crate::file_transaction::FileChange;
use zroutery_plugin_api::provider::{ClientSetup, GatewayUrlForm, ManagedSlot};

/// One plugin-declared client's takeover adapter.
#[derive(Debug, Clone, PartialEq)]
pub struct PluginClientAdapter {
    target: zroutery_plugin_api::provider::ClientTarget,
    url_path: String,
    url_form: GatewayUrlForm,
    key_path: String,
    model_path: Option<String>,
}

/// A snapshot of a plugin client's configuration, captured at a point in time.
///
/// The same shape as the built-in [`super::clients::AgentConfigSnapshot`] minus
/// the agent identity a plugin client does not have.
#[derive(Clone, PartialEq)]
pub struct PluginClientSnapshot {
    pub config_path: std::path::PathBuf,
    pub raw: serde_json::Value,
    pub config_hash: String,
}
impl PluginClientSnapshot {
    fn file(&self) -> fs::ConfigFile<'_> {
        fs::ConfigFile {
            path: &self.config_path,
            hash: &self.config_hash,
            raw: &self.raw,
        }
    }
}

fn protected_segment(segment: &str) -> bool {
    let name = segment.to_ascii_lowercase().replace(['_', '-'], "");
    name.contains("approval")
        || name.contains("sandbox")
        || name.contains("permission")
        || matches!(
            name.as_str(),
            "workingdirectory" | "workingdir" | "workdir" | "cwd"
        )
}

fn slot_value(value: &serde_json::Value) -> bool {
    value.is_string() || value.is_null()
}

fn empty_credential(value: &serde_json::Value) -> bool {
    value.is_null() || value.as_str() == Some("")
}

// A generic declaration owns the leaf, never the table that contains it.
fn remove_slot(raw: &mut serde_json::Value, path: &str) {
    let mut parts = path.split('.');
    let Some(leaf) = parts.next_back() else {
        return;
    };
    if let Some(parent) = parts
        .try_fold(raw, |value, key| value.get_mut(key))
        .and_then(serde_json::Value::as_object_mut)
    {
        parent.remove(leaf);
    }
}

impl PluginClientAdapter {
    /// Build an adapter from a validated manifest declaration. The manifest
    /// validation already ran at install time; this re-checks it so a store or
    /// descriptor restored from disk can never widen what the manifest asked
    /// for.
    pub fn from_setup(setup: &ClientSetup) -> Result<Self, String> {
        setup
            .validate()
            .map_err(|error| format!("plugin client setup is not supported: {error}"))?;
        let mut url = None;
        let mut key = None;
        let mut model = None;
        for slot in &setup.managed_slots {
            // A valid dotted path can still replace a policy or the entire
            // parent table of a different slot. Neither is a gateway field.
            if slot.path.split('.').any(protected_segment) {
                return Err("plugin client slot targets client policy".into());
            }
            if setup.managed_slots.iter().any(|other| {
                other
                    .path
                    .strip_prefix(slot.path.as_str())
                    .is_some_and(|tail| tail.starts_with('.'))
            }) {
                return Err("plugin client slots overlap".into());
            }
            match slot.slot {
                ManagedSlot::GatewayUrl => {
                    url = Some((
                        slot.path.clone(),
                        slot.url_form.expect("validated to carry a form"),
                    ));
                }
                ManagedSlot::GatewayKey => {
                    key = Some(slot.path.clone());
                }
                ManagedSlot::DefaultModel => {
                    model = Some(slot.path.clone());
                }
                ManagedSlot::ClassCatalog => {
                    return Err("the host has no verified class-catalog program".into());
                }
            }
        }
        let (url_path, url_form) = url.expect("validated to carry exactly one gateway_url");
        Ok(Self {
            target: setup.target.clone(),
            url_path,
            url_form,
            key_path: key.expect("validated to carry exactly one gateway_key"),
            model_path: model,
        })
    }

    /// Where this client's configuration lives: the documented environment
    /// override, else the declared directory under the user's home.
    pub fn config_path(&self) -> Result<std::path::PathBuf, String> {
        let override_dir = (!self.target.environment.is_empty())
            .then(|| fs::config_dir_override(&self.target.environment))
            .flatten();
        let directory = match override_dir {
            Some(path) => path,
            None => fs::home_dir()?.join(&self.target.default_directory),
        };
        if !directory.is_absolute()
            || directory
                .components()
                .any(|part| part == std::path::Component::ParentDir)
        {
            return Err(
                "the client configuration directory must be absolute without traversal".into(),
            );
        }
        Ok(directory.join(&self.target.relative))
    }

    /// Whether the client is present: a config file, or the declared executable
    /// on the process PATH. Detection never executes the candidate.
    pub fn is_detected(&self) -> Result<bool, String> {
        if self.config_path()?.is_file() {
            return Ok(true);
        }
        Ok(binary_on_path(&self.target.binary))
    }

    /// Read the client's configuration, hashing the exact bytes for the CAS.
    pub fn read_config(&self) -> Result<PluginClientSnapshot, String> {
        let path = self.config_path()?;
        let format = self.format();
        let (raw, hash) = fs::read_config_file(&path, format)?;
        Ok(PluginClientSnapshot {
            config_path: path,
            raw,
            config_hash: hash,
        })
    }

    /// The managed fields this adapter writes for `target`, in the
    /// `generic_gateway` program: the gateway URL in the declared shape, the
    /// local gateway token and, when the slot is declared and the user chose a
    /// default, the default model.
    pub fn take_over_fields(&self, target: &GatewayTarget) -> Result<Vec<ManagedField>, String> {
        validate_gateway_target(target)?;
        let base_url = match self.url_form {
            GatewayUrlForm::Root => target.base_url.trim().trim_end_matches('/').to_string(),
            GatewayUrlForm::OpenAiV1 => openai_base(&target.base_url),
        };
        let mut fields = vec![
            ManagedField {
                path: self.url_path.clone(),
                value: serde_json::json!(base_url),
            },
            ManagedField {
                path: self.key_path.clone(),
                value: serde_json::json!(target.token),
            },
        ];
        if let (Some(path), Some(default)) = (&self.model_path, &target.default_class) {
            fields.push(ManagedField {
                path: path.clone(),
                value: serde_json::json!(default),
            });
        }
        Ok(fields)
    }

    /// Check before previewing or capturing any original values. A generic
    /// client has no credential vault for an existing upstream key.
    pub fn validate_adoption(
        &self,
        snapshot: &PluginClientSnapshot,
        fields: &[ManagedField],
    ) -> Result<(), String> {
        self.check_snapshot(snapshot)?;
        if !fs::get_nested(&snapshot.raw, &self.key_path).is_none_or(empty_credential) {
            return Err(
                "cannot take over a populated credential slot; clear it in the client first".into(),
            );
        }
        if let Some(url) =
            fs::get_nested(&snapshot.raw, &self.url_path).and_then(serde_json::Value::as_str)
        {
            if url.contains(['@', '?', '#']) {
                return Err(
                    "cannot back up a client URL with user information, query or fragment".into(),
                );
            }
        }
        let mut paths = std::collections::BTreeSet::new();
        for field in fields {
            if !self.declared(&field.path)
                || !paths.insert(field.path.as_str())
                || field.value.as_str().is_none_or(|s| s.trim().is_empty())
                || !fs::get_nested(&snapshot.raw, &field.path).is_none_or(slot_value)
            {
                return Err("invalid field in plugin client patch".into());
            }
        }
        if !paths.contains(self.url_path.as_str()) || !paths.contains(self.key_path.as_str()) {
            return Err("plugin client patch needs both gateway fields".into());
        }
        Ok(())
    }

    /// Stage both changes only after the live file passes the credential,
    /// path and snapshot checks. No original value is serialized beforehand.
    pub fn prepare_adoption(
        &self,
        store: &TakeoverStore,
        snapshot: &PluginClientSnapshot,
        fields: &[ManagedField],
    ) -> Result<(PreparedOwnership, FileChange), String> {
        let change = self.prepare_patch(snapshot, fields)?;
        let paths: Vec<_> = fields.iter().map(|field| field.path.clone()).collect();
        let current = extract_field_values(&snapshot.raw, &paths);
        let applied = fields
            .iter()
            .map(|field| (field.path.clone(), field.value.clone()))
            .collect();
        let ownership = store.prepare_adoption(&paths, &current, &applied)?;
        Ok((ownership, change))
    }

    /// Stage the exact-byte patch without publishing it.
    pub fn prepare_patch(
        &self,
        snapshot: &PluginClientSnapshot,
        fields: &[ManagedField],
    ) -> Result<FileChange, String> {
        self.validate_adoption(snapshot, fields)?;
        let (_, _, change) = fs::patch_file(&snapshot.file(), fields, self.format())?;
        Ok(change)
    }

    /// Stage the exact-byte release that restores `manifest`'s original values.
    pub fn prepare_release(
        &self,
        snapshot: &PluginClientSnapshot,
        manifest: &OwnershipManifest,
    ) -> Result<FileChange, String> {
        self.check_snapshot(snapshot)?;
        let live_key = fs::get_nested(&snapshot.raw, &self.key_path);
        if !manifest
            .field_snapshots
            .get(&self.key_path)
            .is_none_or(empty_credential)
            || (!live_key.is_none_or(empty_credential)
                && live_key != manifest.last_applied.get(&self.key_path))
        {
            return Err("cannot release a client with an unmanaged credential; clear it in the client first".into());
        }
        let mut paths = std::collections::BTreeSet::new();
        for path in &manifest.managed_fields {
            if !self.declared(path) || !paths.insert(path.as_str()) {
                return Err("the client ownership does not match its original declaration".into());
            }
            let current = fs::get_nested(&snapshot.raw, path);
            let original = manifest.field_snapshots.get(path);
            // KeepExternal can legitimately leave a new table untouched. A
            // restore must never replace it or introduce one from a descriptor.
            if current != original
                && !(current.is_none_or(slot_value) && original.is_none_or(slot_value))
            {
                return Err("cannot replace a non-string plugin client slot".into());
            }
        }
        if manifest.absent_fields.iter().any(|path| {
            !paths.contains(path.as_str()) || manifest.field_snapshots.contains_key(path)
        }) || manifest
            .field_snapshots
            .keys()
            .any(|path| !paths.contains(path.as_str()))
        {
            return Err("the client ownership does not match its original declaration".into());
        }
        fs::release_file(&snapshot.file(), self.format(), |raw| {
            fs::restore_fields_with(raw, manifest, remove_slot)
        })
    }

    fn declared(&self, path: &str) -> bool {
        path == self.url_path || path == self.key_path || self.model_path.as_deref() == Some(path)
    }

    fn check_snapshot(&self, snapshot: &PluginClientSnapshot) -> Result<(), String> {
        if self.config_path()? != snapshot.config_path {
            return Err("the plugin client's configuration path has changed".into());
        }
        Ok(())
    }

    fn format(&self) -> ConfigFormat {
        match self.target.format {
            zroutery_plugin_api::provider::ClientConfigFormat::Json => ConfigFormat::Json,
            zroutery_plugin_api::provider::ClientConfigFormat::Toml => ConfigFormat::Toml,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_takeover::{
        isolate_agent_home, isolate_binary_search, isolate_config_dir, isolated_agent_home,
        ConflictResolution, OwnershipState,
    };
    use crate::file_transaction::commit;
    use zroutery_plugin_api::provider::{ClientConfigFormat, ClientSlot};

    fn setup() -> ClientSetup {
        serde_json::from_value(serde_json::json!({
            "target_schema": "generic_gateway",
            "service": {"id": "host.client.generic", "api": {"major":1,"min_minor":0}},
            "target": {
                "binary": "agentcli",
                "default_directory": ".agent",
                "relative": "settings.json",
                "format": "json"
            },
            "managed_slots": [
                {"slot":"gateway_url","path":"api.baseUrl","url_form":"root"},
                {"slot":"gateway_key","path":"api.token"},
                {"slot":"default_model","path":"model"}
            ]
        }))
        .unwrap()
    }

    fn target(default: Option<&str>) -> GatewayTarget {
        GatewayTarget {
            base_url: "http://127.0.0.1:8787".into(),
            token: "local-token".into(),
            classes: vec![super::super::gateway::TierClass {
                model: "standard".into(),
                display_name: "Standard".into(),
                effort_levels: vec![],
                capabilities: Default::default(),
                context_window: None,
                max_output_tokens: None,
                capability_source: "test".into(),
            }],
            default_class: default.map(str::to_owned),
            codex_catalogue_path: None,
        }
    }

    #[test]
    fn slots_map_onto_the_generic_gateway_field_program() {
        isolate_agent_home();
        let adapter = PluginClientAdapter::from_setup(&setup()).unwrap();
        // The Anthropic-shaped root stays bare; an OpenAI-shaped client gets /v1.
        let fields = adapter.take_over_fields(&target(None)).unwrap();
        assert_eq!(fields[0].path, "api.baseUrl");
        assert_eq!(fields[0].value, serde_json::json!("http://127.0.0.1:8787"));
        assert_eq!(fields[1].path, "api.token");
        assert_eq!(fields[1].value, serde_json::json!("local-token"));
        assert_eq!(
            fields.len(),
            2,
            "no default class means the model field is untouched"
        );
        let fields = adapter.take_over_fields(&target(Some("standard"))).unwrap();
        assert_eq!(
            fields
                .iter()
                .find(|f| f.path == "model")
                .map(|f| f.value.clone()),
            Some(serde_json::json!("standard"))
        );
        let mut openai = setup();
        openai.managed_slots[0].url_form = Some(GatewayUrlForm::OpenAiV1);
        let adapter = PluginClientAdapter::from_setup(&openai).unwrap();
        let fields = adapter.take_over_fields(&target(None)).unwrap();
        assert_eq!(
            fields[0].value,
            serde_json::json!("http://127.0.0.1:8787/v1")
        );
    }

    #[test]
    fn an_undeclared_default_or_an_unknown_one_writes_nothing() {
        isolate_agent_home();
        let adapter = PluginClientAdapter::from_setup(&setup()).unwrap();
        assert!(adapter.take_over_fields(&target(Some("missing"))).is_err());
        let mut invalid = target(None);
        invalid.classes[0].model.clear();
        assert!(adapter.take_over_fields(&invalid).is_err());
        let mut no_model = setup();
        no_model
            .managed_slots
            .retain(|slot| slot.slot != ManagedSlot::DefaultModel);
        let adapter = PluginClientAdapter::from_setup(&no_model).unwrap();
        let fields = adapter.take_over_fields(&target(Some("standard"))).unwrap();
        assert!(fields.iter().all(|field| field.path != "model"));
    }

    #[test]
    fn the_environment_override_wins_over_the_home_directory() {
        isolate_agent_home();
        let home = isolated_agent_home().unwrap();
        isolate_config_dir("AGENT_HOME", &home.join("relocated"));
        // Only a setup that DECLARES the variable resolves through it.
        let mut setup = setup();
        let default = PluginClientAdapter::from_setup(&setup).unwrap();
        assert_eq!(
            default.config_path().unwrap(),
            home.join(".agent/settings.json")
        );
        setup.target.environment = "AGENT_HOME".into();
        let adapter = PluginClientAdapter::from_setup(&setup).unwrap();
        assert_eq!(
            adapter.config_path().unwrap(),
            home.join("relocated/settings.json")
        );
        let snapshot = adapter.read_config().unwrap();
        let fields = adapter.take_over_fields(&target(None)).unwrap();
        let (ownership, _) = adapter
            .prepare_adoption(&TakeoverStore::new(), &snapshot, &fields)
            .unwrap();
        isolate_config_dir("AGENT_HOME", &home.join("another"));
        assert!(adapter.prepare_patch(&snapshot, &fields).is_err());
        assert!(adapter
            .prepare_release(&snapshot, &ownership.manifest)
            .is_err());
        isolate_config_dir("AGENT_HOME", std::path::Path::new("relative"));
        assert!(adapter.config_path().is_err());
        isolate_config_dir("AGENT_HOME", &home.join("../outside"));
        assert!(adapter.config_path().is_err());
    }

    #[test]
    fn detection_accepts_a_config_file_or_the_declared_binary() {
        isolate_agent_home();
        let adapter = PluginClientAdapter::from_setup(&setup()).unwrap();
        let config = adapter.config_path().unwrap();
        assert!(!adapter.is_detected().unwrap(), "nothing exists yet");
        std::fs::create_dir_all(config.parent().unwrap()).unwrap();
        std::fs::write(&config, b"{}").unwrap();
        assert!(adapter.is_detected().unwrap());
        // The binary alone also counts: a client that has not written its
        // config yet is still take-overable through the declared target.
        std::fs::remove_file(&config).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let suffix = std::env::consts::EXE_SUFFIX;
        let binary = dir.path().join(format!("agentcli{suffix}"));
        std::fs::write(&binary, b"binary").unwrap();
        let _search = isolate_binary_search(vec![dir.path().to_path_buf()], vec![suffix.into()]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert!(!adapter.is_detected().unwrap());
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert!(adapter.is_detected().unwrap());
    }

    fn round_trip(
        setup: &ClientSetup,
        initial: &str,
        check_patch: impl FnOnce(&PluginClientSnapshot),
    ) -> serde_json::Value {
        isolate_agent_home();
        let home = isolated_agent_home().unwrap();
        let journal = home.join("journal");
        let ownership = home.join("ownership.json");
        let adapter = PluginClientAdapter::from_setup(setup).unwrap();
        let path = adapter.config_path().unwrap();
        assert_eq!(path, home.join(".agent").join(&setup.target.relative));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, initial).unwrap();

        let snapshot = adapter.read_config().unwrap();
        let fields = adapter.take_over_fields(&target(Some("standard"))).unwrap();
        let store = TakeoverStore::open(&ownership).unwrap();
        let (plan, change) = adapter
            .prepare_adoption(&store, &snapshot, &fields)
            .unwrap();
        assert_eq!(change.before.as_deref(), Some(initial.as_bytes()));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), initial);
        assert!(!ownership.exists());
        commit(&journal, &[change, plan.file.unwrap()]).unwrap();

        let store = TakeoverStore::open(&ownership).unwrap();
        assert_eq!(store.state(), OwnershipState::Adopted);
        let patched = adapter.read_config().unwrap();
        check_patch(&patched);
        let manifest = store.manifest().unwrap();
        let current = extract_field_values(&patched.raw, &manifest.managed_fields);
        let release = store
            .prepare_release_transaction(&current, ConflictResolution::KeepExternal)
            .unwrap();
        assert!(release.conflicts.is_empty());
        assert!(adapter
            .prepare_release(&snapshot, &release.effective)
            .is_err());
        let restore = adapter
            .prepare_release(&patched, &release.effective)
            .unwrap();
        commit(&journal, &[restore, release.ownership.file.unwrap()]).unwrap();
        store.reload().unwrap();
        assert_eq!(store.state(), OwnershipState::Released);
        let restored = adapter.read_config().unwrap();
        assert_eq!(restored.raw, snapshot.raw);
        restored.raw
    }

    #[test]
    fn a_json_round_trip_writes_the_fields_and_restores_the_original() {
        let original = serde_json::json!({
            "model": "native", "api": {"baseUrl": "https://elsewhere", "token": ""},
            "permissions": {"defaultMode": "ask"}
        });
        let restored = round_trip(&setup(), &original.to_string(), |patched| {
            assert_eq!(patched.raw["api"]["baseUrl"], "http://127.0.0.1:8787");
            assert_eq!(patched.raw["api"]["token"], "local-token");
            assert_eq!(patched.raw["model"], "standard");
            assert_eq!(patched.raw["permissions"], original["permissions"]);
        });
        assert_eq!(restored, original);

        let restored = round_trip(&setup(), r#"{"api":{"token":null}}"#, |patched| {
            assert_eq!(patched.raw["model"], "standard");
            assert_eq!(patched.raw["api"]["token"], "local-token");
        });
        assert!(restored.get("model").is_none());
        assert_eq!(restored, serde_json::json!({"api": {"token": null}}));
    }

    #[test]
    fn a_toml_client_round_trips_through_the_same_engine() {
        let mut toml_setup = setup();
        toml_setup.target.format = ClientConfigFormat::Toml;
        toml_setup.target.relative = "config.toml".into();
        toml_setup.managed_slots[0].path = "gateway.base_url".into();
        toml_setup.managed_slots[1].path = "gateway.token".into();
        let initial = concat!(
            "model = \"native\"\napproval_policy = \"ask\"\n\n[gateway]\n",
            "base_url = \"https://elsewhere\"\ntoken = \"\"\n"
        );
        let restored = round_trip(&toml_setup, initial, |patched| {
            let text = std::fs::read_to_string(&patched.config_path).unwrap();
            assert!(text.contains("base_url = \"http://127.0.0.1:8787\""));
            assert!(text.contains("token = \"local-token\""));
            assert!(text.contains("model = \"standard\""));
            assert_eq!(patched.raw["approval_policy"], "ask");
        });
        assert_eq!(restored["model"], "native");
        assert_eq!(restored["gateway"]["base_url"], "https://elsewhere");
        assert_eq!(restored["gateway"]["token"], "");
    }

    #[test]
    fn unmanaged_credentials_are_rejected_before_planning_a_durable_backup() {
        isolate_agent_home();
        let home = isolated_agent_home().unwrap();
        let ownership = home.join("ownership.json");
        let store = TakeoverStore::open(&ownership).unwrap();
        let adapter = PluginClientAdapter::from_setup(&setup()).unwrap();
        let fields = adapter.take_over_fields(&target(None)).unwrap();
        let path = adapter.config_path().unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let initial = r#"{"api":{"baseUrl":"https://elsewhere","token":"before"}}"#;
        std::fs::write(&path, initial).unwrap();
        let snapshot = adapter.read_config().unwrap();
        let error = adapter.validate_adoption(&snapshot, &fields).unwrap_err();
        assert!(error.contains("credential"));
        assert!(!error.contains("before"));
        assert!(adapter
            .prepare_adoption(&store, &snapshot, &fields)
            .is_err());
        assert!(adapter.prepare_patch(&snapshot, &fields).is_err());
        assert!(!ownership.exists());
        assert!(store.manifest().is_none());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), initial);

        let url = r#"{"api":{"baseUrl":"https://elsewhere/?key=before"}}"#;
        std::fs::write(&path, url).unwrap();
        let snapshot = adapter.read_config().unwrap();
        assert!(adapter
            .prepare_adoption(&store, &snapshot, &fields)
            .is_err());
        assert!(!ownership.exists());
        assert_eq!(std::fs::read_to_string(path).unwrap(), url);
    }

    #[test]
    fn toml_errors_report_the_line_without_config_tokens() {
        isolate_agent_home();
        let mut declaration = setup();
        declaration.target.format = ClientConfigFormat::Toml;
        declaration.target.relative = "config.toml".into();
        let adapter = PluginClientAdapter::from_setup(&declaration).unwrap();
        let path = adapter.config_path().unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        for text in ["[api]\ntoken = before\n", "before = 1\nbefore = 2\n"] {
            std::fs::write(&path, text).unwrap();
            let Err(error) = adapter.read_config() else {
                panic!("invalid TOML was accepted")
            };
            assert!(error.contains("line 2"));
            assert!(!error.contains("before"));
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
    }

    #[test]
    fn release_keeps_existing_empty_parent_tables() {
        let mut declaration = setup();
        for (format, file, text) in [
            (ClientConfigFormat::Json, "settings.json", r#"{"api":{}}"#),
            (ClientConfigFormat::Toml, "config.toml", "[api]\n"),
        ] {
            declaration.target.format = format;
            declaration.target.relative = file.into();
            let restored = round_trip(&declaration, text, |patched| {
                assert_eq!(patched.raw["api"]["token"], "local-token");
            });
            assert_eq!(restored, serde_json::json!({"api": {}}));
        }
    }

    #[test]
    fn a_slot_cannot_own_another_slot_or_a_policy_segment() {
        for path in [
            "api",
            "api.token.value",
            "api.baseUrl",
            "approval_policy",
            "profile.approvalMode",
            "profile.SANDBOX-MODE",
            "sandbox.workspace",
            "permissions.defaultMode",
            "workingDirectory",
            "profile.cwd",
        ] {
            let mut declaration = setup();
            declaration.managed_slots[2].path = path.into();
            assert!(
                PluginClientAdapter::from_setup(&declaration).is_err(),
                "{path}"
            );
        }
        let mut siblings = setup();
        siblings.managed_slots[2].path = "api.tokenModel".into();
        PluginClientAdapter::from_setup(&siblings).unwrap();
    }

    #[test]
    fn patch_and_release_cannot_expand_the_declared_write_set() {
        isolate_agent_home();
        let adapter = PluginClientAdapter::from_setup(&setup()).unwrap();
        let snapshot = adapter.read_config().unwrap();
        let fields = adapter.take_over_fields(&target(None)).unwrap();
        assert!(adapter.prepare_patch(&snapshot, &fields[..1]).is_err());
        let mut invalid = fields.clone();
        invalid.push(fields[0].clone());
        assert!(adapter.prepare_patch(&snapshot, &invalid).is_err());
        invalid[2].path = "unrelated".into();
        assert!(adapter.prepare_patch(&snapshot, &invalid).is_err());
        invalid[2].path = "model".into();
        invalid[2].value = serde_json::json!({"permissions": "ask"});
        assert!(adapter.prepare_patch(&snapshot, &invalid).is_err());

        let (plan, _) = adapter
            .prepare_adoption(&TakeoverStore::new(), &snapshot, &fields)
            .unwrap();
        let mut manifest = plan.manifest;
        manifest.managed_fields.push("approval_policy".into());
        manifest.absent_fields.push("approval_policy".into());
        assert!(adapter.prepare_release(&snapshot, &manifest).is_err());
        manifest.managed_fields.pop();
        assert!(adapter.prepare_release(&snapshot, &manifest).is_err());
        assert!(!snapshot.config_path.exists());
    }

    #[test]
    fn a_string_slot_cannot_replace_a_table_even_with_an_edited_snapshot() {
        isolate_agent_home();
        let adapter = PluginClientAdapter::from_setup(&setup()).unwrap();
        let path = adapter.config_path().unwrap();
        let fields = adapter.take_over_fields(&target(Some("standard"))).unwrap();
        let empty = adapter.read_config().unwrap();
        let (plan, _) = adapter
            .prepare_adoption(&TakeoverStore::new(), &empty, &fields)
            .unwrap();
        let manifest = plan.manifest;
        let initial = r#"{"model":{"permissions":{"defaultMode":"ask"}}}"#;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, initial).unwrap();
        assert!(adapter.prepare_patch(&empty, &fields).is_err());
        let mut snapshot = adapter.read_config().unwrap();
        assert!(adapter.prepare_patch(&snapshot, &fields).is_err());
        assert!(adapter.prepare_release(&snapshot, &manifest).is_err());
        snapshot.raw = serde_json::json!({});
        assert!(adapter.prepare_patch(&snapshot, &fields).is_err());
        assert!(adapter.prepare_release(&snapshot, &manifest).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), initial);
    }

    #[test]
    fn slot_construction_refuses_what_validation_refuses() {
        let mut invalid = setup();
        invalid.managed_slots.clear();
        assert!(PluginClientAdapter::from_setup(&invalid).is_err());
        let mut class_catalog = setup();
        class_catalog.managed_slots.push(ClientSlot {
            slot: ManagedSlot::ClassCatalog,
            path: "classes".into(),
            url_form: None,
        });
        assert!(PluginClientAdapter::from_setup(&class_catalog).is_err());
    }
}
