//! Reading and writing a client config file: atomic replacement, permission preservation, and the nested-path walk that makes a dotted manifest path real.

use super::clients::{AgentConfigSnapshot, AgentType, ManagedField};
use super::ownership::OwnershipManifest;

// ---------------------------------------------------------------------------

// Helpers
// ---------------------------------------------------------------------------

// Per-test override for the agent config root.
//
// The adapters below resolve their config path against the user home, and
// the tests used to exercise apply_patch/release against the real
// ~/.claude/settings.json, ~/.codex/config.toml and ~/.gemini/settings.json.
// That clobbered the developer own agent configuration and raced other
// tests reading the same files, so under cfg(test) a test can point the
// adapters at a private temp directory instead. The override is
// thread-local, matching how the test harness runs tests in parallel.
#[cfg(test)]
thread_local! {
    static TEST_AGENT_HOME: std::cell::RefCell<Option<tempfile::TempDir>> =
        const { std::cell::RefCell::new(None) };
    /// Per-test overrides for the config directories a client's own
    /// environment variable selects (see `config_dir_override`).
    static TEST_CONFIG_DIRS: std::cell::RefCell<Vec<(String, std::path::PathBuf)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// Give the current test thread its own agent config root.
///
/// The directory variables a client documents are repointed at the isolated
/// home as well, and that is the part the first version missed. An adapter
/// resolves its config path through `config_dir_override` **before** it falls
/// back to the home, so an ambient `XDG_CONFIG_HOME` moved OpenCode's path out
/// of the temp directory while the fixture wrote into it: the four OpenCode
/// tests read a config that did not exist, failed on CI, and passed on the
/// machine where the variables are unset. Naming the home in the fixtures and
/// leaving the override to the environment is the same "the test is only as
/// isolated as the machine is empty" gap the override itself was added to
/// close.
#[cfg(test)]
pub(crate) fn isolate_agent_home() {
    let home = tempfile::TempDir::new().expect("temp agent home");
    let root = home.path().to_path_buf();
    TEST_AGENT_HOME.with(|slot| {
        *slot.borrow_mut() = Some(home);
    });
    TEST_CONFIG_DIRS.with(|slot| {
        let mut dirs = slot.borrow_mut();
        dirs.clear();
        // Each entry is the value that variable's adapter joins its own path
        // onto, matching the default under the home: `XDG_CONFIG_HOME` names
        // the config root, `GEMINI_CLI_HOME` the home itself.
        dirs.push(("XDG_CONFIG_HOME".to_string(), root.join(".config")));
        dirs.push(("CLAUDE_CONFIG_DIR".to_string(), root.join(".claude")));
        dirs.push(("CODEX_HOME".to_string(), root.join(".codex")));
        dirs.push(("GEMINI_CLI_HOME".to_string(), root));
    });
}

/// Point a client's config directory override at `dir` for this test thread.
#[cfg(test)]
pub(crate) fn isolate_config_dir(env_key: &str, dir: &std::path::Path) {
    TEST_CONFIG_DIRS.with(|slot| {
        let mut dirs = slot.borrow_mut();
        dirs.retain(|(key, _)| key != env_key);
        dirs.push((env_key.to_string(), dir.to_path_buf()));
    });
}

/// The agent config root for this test thread, if one was installed.
#[cfg(test)]
pub(crate) fn isolated_agent_home() -> Option<std::path::PathBuf> {
    TEST_AGENT_HOME.with(|slot| slot.borrow().as_ref().map(|dir| dir.path().to_path_buf()))
}

/// Resolve the current user's home directory.
///
/// Checks `HOME` (Unix) then `USERPROFILE` (Windows).
pub(super) fn home_dir() -> Result<std::path::PathBuf, String> {
    #[cfg(test)]
    if let Some(root) = isolated_agent_home() {
        return Ok(root);
    }
    if let Ok(home) = std::env::var("HOME") {
        return Ok(std::path::PathBuf::from(home));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return Ok(std::path::PathBuf::from(profile));
    }
    Err("could not determine home directory (HOME/USERPROFILE not set)".into())
}

/// Resolve a client config directory from the environment variable that client
/// documents for relocating its configuration.
pub(super) fn config_dir_override(env_key: &str) -> Option<std::path::PathBuf> {
    #[cfg(test)]
    if let Some(dir) = TEST_CONFIG_DIRS.with(|slot| {
        slot.borrow()
            .iter()
            .find(|(key, _)| key == env_key)
            .map(|(_, dir)| dir.clone())
    }) {
        return Some(dir);
    }

    match std::env::var(env_key) {
        Ok(value) if !value.trim().is_empty() => Some(std::path::PathBuf::from(value)),
        _ => None,
    }
}

/// Write `bytes` to `path` atomically, preserving the permissions of the file
/// being replaced.
///
/// The replacement is staged in a temporary file in the same directory so the
/// rename is atomic, and that temporary file is created with restrictive
/// permissions (0600 on Unix) so a config holding credentials is never
/// readable more widely than the file it replaces. When the destination
/// already exists, its permission bits are re-applied to the staged file
/// before the rename: replacing an existing 0600 config must not silently
/// widen it to the umask default of 0644.
pub(crate) fn write_config_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create dir {}: {e}", parent.display()))?;
    }

    let original_permissions = std::fs::metadata(path).ok().map(|meta| meta.permissions());
    let tmp = temp_sibling(path);

    if let Err(err) = write_restricted(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }

    if let Some(permissions) = original_permissions {
        if let Err(e) = std::fs::set_permissions(&tmp, permissions) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!(
                "failed to preserve permissions for {}: {e}",
                path.display()
            ));
        }
    }

    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("failed to replace {}: {e}", path.display()));
    }

    Ok(())
}

/// Create `path` with restrictive permissions and write `bytes` into it.
#[cfg(unix)]
pub(super) fn write_restricted(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("failed to create {}: {e}", path.display()))?;
    file.write_all(bytes)
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    file.sync_all()
        .map_err(|e| format!("failed to flush {}: {e}", path.display()))?;
    Ok(())
}

/// Create `path` and write `bytes` into it.
#[cfg(not(unix))]
pub(super) fn write_restricted(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| format!("failed to create {}: {error}", path.display()))?;
    file.write_all(bytes)
        .map_err(|error| format!("failed to write {}: {error}", path.display()))?;
    file.sync_all()
        .map_err(|error| format!("failed to flush {}: {error}", path.display()))
}

/// A unique temporary file name next to `path`, in the same directory so the
/// final rename cannot cross a filesystem boundary.
pub(super) fn temp_sibling(path: &std::path::Path) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config".to_string());
    path.with_file_name(format!(".{name}.{}.{sequence}.tmp", std::process::id()))
}

/// Compute a hex-encoded hash of the given byte slice for change detection.
pub(super) fn compute_hash(data: &[u8]) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    data.hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

/// Set a nested JSON value by dotted path (e.g. "model.temperature").
///
/// Missing intermediate tables are created, but an existing non-table on the
/// path is a type conflict and reported as an error. Quietly skipping the write
/// would report success while changing nothing, and replacing the value with a
/// table would destroy an existing setting.
pub(super) fn set_nested(
    root: &mut serde_json::Value,
    path: &str,
    value: serde_json::Value,
) -> Result<(), String> {
    let parts: Vec<&str> = path.split('.').collect();
    if parts.iter().any(|part| part.is_empty()) {
        return Err(format!("invalid field path `{path}`"));
    }

    if !root.is_object() {
        return Err(format!(
            "cannot set `{path}`: the config root is not a table"
        ));
    }

    let mut current = root;

    // Navigate to the parent, creating intermediate tables as needed.
    for part in &parts[..parts.len() - 1] {
        let obj = current.as_object_mut().unwrap();
        if !obj.contains_key(*part) {
            obj.insert(
                part.to_string(),
                serde_json::Value::Object(serde_json::Map::new()),
            );
        }
        current = obj.get_mut(*part).unwrap();
        if !current.is_object() {
            return Err(type_conflict(path, part));
        }
    }

    // Set the leaf value.
    let leaf = parts.last().unwrap();
    current
        .as_object_mut()
        .unwrap()
        .insert(leaf.to_string(), value);

    Ok(())
}

/// Describe a patch that would have to overwrite an existing non-table value.
pub(super) fn type_conflict(path: &str, part: &str) -> String {
    format!("cannot set `{path}`: `{part}` already holds a non-table value of a different type")
}

/// Restore a manifest's managed fields into `raw`.
///
/// Fields that already existed at adoption time are set back to their captured
/// value; fields recorded in [`OwnershipManifest::absent_fields`] are removed
/// so a value Zroutery introduced does not outlive the ownership.
pub(super) fn restore_fields(
    raw: &mut serde_json::Value,
    manifest: &OwnershipManifest,
) -> Result<(), String> {
    restore_fields_with(raw, manifest, remove_nested)
}

pub(super) fn restore_fields_with(
    raw: &mut serde_json::Value,
    manifest: &OwnershipManifest,
    remove: fn(&mut serde_json::Value, &str),
) -> Result<(), String> {
    for field_path in &manifest.managed_fields {
        if manifest
            .absent_fields
            .iter()
            .any(|absent| absent == field_path)
        {
            remove(raw, field_path);
        } else if let Some(original_value) = manifest.field_snapshots.get(field_path) {
            set_nested(raw, field_path, original_value.clone())?;
        }
    }
    Ok(())
}

/// Apply managed field patches to `raw`.
pub(super) fn apply_fields(
    raw: &mut serde_json::Value,
    fields: &[ManagedField],
) -> Result<(), String> {
    for field in fields {
        if field.removes_env() {
            remove_nested(raw, &field.path);
        } else {
            set_nested(raw, &field.path, field.value.clone())?;
        }
    }
    Ok(())
}

/// Re-read the config a snapshot was taken from, refusing to touch a file that
/// changed underneath the caller.
///
/// `apply_patch` used to serialize the patched *old* snapshot over the file, so
/// an external edit to a field Zroutery does not manage (another tool, the user
/// editing by hand) was silently reverted. The hash recorded by `read_config`
/// is the version the caller based its patch on; when the file no longer
/// matches, the write is refused and the caller has to re-read and retry.
fn reread_raw(file: &ConfigFile<'_>, format: ConfigFormat) -> Result<serde_json::Value, String> {
    let path = file.path;

    if !path.exists() {
        if file.hash.is_empty() && file.raw.as_object().is_some_and(serde_json::Map::is_empty) {
            return Ok(serde_json::Value::Object(serde_json::Map::new()));
        }
        return Err(format!(
            "config {} disappeared since it was read; refusing to write it",
            path.display()
        ));
    }

    let data = std::fs::read_to_string(path)
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    if compute_hash(data.as_bytes()) != file.hash {
        return Err(format!(
            "config {} changed on disk since it was read; refusing to overwrite it",
            path.display()
        ));
    }

    // Slot checks and ownership capture use the parsed snapshot. Neither may
    // be based on a different document carrying the same byte fingerprint.
    let raw = parse_config(format, &data)
        .map_err(|e| format!("failed to parse {}: {e}", path.display()))?;
    if &raw != file.raw {
        return Err("client configuration does not match the preview; refresh it".into());
    }
    Ok(raw)
}

/// Patch managed fields into the current on-disk config and write it back.
pub(super) fn apply_patch_to_disk(
    snapshot: &AgentConfigSnapshot,
    fields: &[ManagedField],
    format: ConfigFormat,
) -> Result<AgentConfigSnapshot, String> {
    let (next, change) = prepare_patch(snapshot, fields, format)?;
    write_config_atomic(&change.path, change.after.as_deref().unwrap())?;
    Ok(next)
}

pub(super) fn prepare_patch(
    snapshot: &AgentConfigSnapshot,
    fields: &[ManagedField],
    format: ConfigFormat,
) -> Result<(AgentConfigSnapshot, crate::file_transaction::FileChange), String> {
    let (raw, hash, change) = patch_file(&snapshot.file(), fields, format)?;
    Ok((
        AgentConfigSnapshot {
            agent_type: snapshot.agent_type,
            config_path: snapshot.config_path.clone(),
            raw,
            config_hash: hash,
        },
        change,
    ))
}

/// Patch managed fields into the current on-disk config, returning the patched
/// document, its serialized hash and the exact-byte file change to commit later.
pub(super) fn patch_file(
    file: &ConfigFile<'_>,
    fields: &[ManagedField],
    format: ConfigFormat,
) -> Result<
    (
        serde_json::Value,
        String,
        crate::file_transaction::FileChange,
    ),
    String,
> {
    let mut raw = reread_raw(file, format)?;
    apply_fields(&mut raw, fields)?;

    let text = serialize_config(format, &raw)?;
    let hash = compute_hash(text.as_bytes());
    let change = file_change(file, text.into_bytes())?;
    Ok((raw, hash, change))
}

/// Restore a manifest's original values into the current config and write it.
pub(super) fn release_to_disk(
    snapshot: &AgentConfigSnapshot,
    manifest: &OwnershipManifest,
    format: ConfigFormat,
) -> Result<(), String> {
    let change = prepare_release(snapshot, manifest, format)?;
    write_config_atomic(&change.path, change.after.as_deref().unwrap())
}

pub(super) fn prepare_release(
    snapshot: &AgentConfigSnapshot,
    manifest: &OwnershipManifest,
    format: ConfigFormat,
) -> Result<crate::file_transaction::FileChange, String> {
    release_file(&snapshot.file(), format, |raw| {
        restore_fields(raw, manifest)
    })
}

/// Restore a manifest's original values into the config at `file`, staged as an
/// exact-byte file change without writing anything.
pub(super) fn release_file(
    file: &ConfigFile<'_>,
    format: ConfigFormat,
    restore: impl FnOnce(&mut serde_json::Value) -> Result<(), String>,
) -> Result<crate::file_transaction::FileChange, String> {
    let mut raw = reread_raw(file, format)?;
    restore(&mut raw)?;

    let text = serialize_config(format, &raw)?;
    file_change(file, text.into_bytes())
}

/// Keep exact bytes for the transaction CAS; parsed equality alone would lose
/// comments/formatting or an unrelated edit made after the preview was read.
fn file_change(
    file: &ConfigFile<'_>,
    after: Vec<u8>,
) -> Result<crate::file_transaction::FileChange, String> {
    let before = match std::fs::read(file.path) {
        Ok(bytes) => {
            if compute_hash(&bytes) != file.hash {
                return Err(
                    "client config changed while preparing its write; refresh the preview".into(),
                );
            }
            Some(bytes)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && file.hash.is_empty() => None,
        Err(error) => return Err(format!("cannot stage client configuration: {error}")),
    };
    Ok(crate::file_transaction::FileChange {
        path: file.path.to_path_buf(),
        before,
        after: Some(after),
    })
}

/// Remove a nested JSON value by dotted path, pruning the tables the removal
/// leaves empty.
///
/// Pruning is the part that makes absence honest. A field Zroutery introduced
/// sits inside tables it usually also introduced — `providers.zroutery
/// .settings.apiKey` implies three of them. Removing only the leaf would leave
/// an empty husk behind, and a husked provider entry is not "nothing": in
/// OpenCode's merge, a native entry — any native entry — shadows the legacy
/// block for the same id, so the husk would keep the released client pointed
/// at a broken half-definition instead of handing effect back to what was
/// there before. Empty tables and absent tables are equivalent to every
/// config reader involved, so pruning cannot lose a setting; it can only
/// remove scaffolding Zroutery itself stood up.
pub(super) fn remove_nested(root: &mut serde_json::Value, path: &str) {
    let parts: Vec<&str> = path.split('.').collect();
    if parts.is_empty() || parts.iter().any(|part| part.is_empty()) {
        return;
    }
    remove_and_prune(root, &parts);
}

/// Remove `parts` from `current`; return whether `current`'s entry for the
/// next level up is now gone, so the caller can prune it in turn.
fn remove_and_prune(current: &mut serde_json::Value, parts: &[&str]) -> bool {
    let Some((head, rest)) = parts.split_first() else {
        return false;
    };
    let Some(object) = current.as_object_mut() else {
        return false;
    };

    if rest.is_empty() {
        object.remove(*head);
        return true;
    }

    // The child must be a table to descend into; anything else means the path
    // does not resolve, and there is nothing to remove or prune.
    let descends = match object.get_mut(*head) {
        Some(child) if child.is_object() => remove_and_prune(child, rest),
        _ => return false,
    };
    if descends
        && object
            .get(*head)
            .is_some_and(|value| value.as_object().is_some_and(serde_json::Map::is_empty))
    {
        object.remove(*head);
        return true;
    }
    false
}

/// Get a nested JSON value by dotted path (e.g. "model.temperature").
#[cfg(feature = "plugin")]
pub(super) fn get_nested<'a>(
    root: &'a serde_json::Value,
    path: &str,
) -> Option<&'a serde_json::Value> {
    path.split('.').try_fold(root, |value, key| value.get(key))
}

// ---------------------------------------------------------------------------
// Config formats
// ---------------------------------------------------------------------------

/// On-disk syntax of a client's configuration file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ConfigFormat {
    /// JSON, used by Claude and OpenCode.
    Json,
    /// TOML, used by Codex (`config.toml`).
    Toml,
}

/// The config file a patch was planned against: its path and the hash of the
/// exact bytes that were read. One identity for both the built-in adapters and
/// the plugin-declared clients, so every write path shares one CAS.
pub(super) struct ConfigFile<'a> {
    pub path: &'a std::path::Path,
    pub hash: &'a str,
    pub raw: &'a serde_json::Value,
}

/// Parse config text in `format` into JSON.
pub(super) fn parse_config(format: ConfigFormat, text: &str) -> Result<serde_json::Value, String> {
    match format {
        ConfigFormat::Json => serde_json::from_str(text).map_err(|e| format!("invalid JSON: {e}")),
        ConfigFormat::Toml => crate::agent_takeover::toml::parse_toml_subset(text),
    }
}

/// Serialize `raw` as config text in `format`.
pub(super) fn serialize_config(
    format: ConfigFormat,
    raw: &serde_json::Value,
) -> Result<String, String> {
    match format {
        ConfigFormat::Json => {
            serde_json::to_string_pretty(raw).map_err(|e| format!("serialize failed: {e}"))
        }
        ConfigFormat::Toml => crate::agent_takeover::toml::serialize_toml_subset(raw),
    }
}

/// Read and parse a client config, hashing the raw bytes for change detection.
pub(super) fn read_config_file(
    path: &std::path::Path,
    format: ConfigFormat,
) -> Result<(serde_json::Value, String), String> {
    if path.exists() {
        let data = std::fs::read_to_string(path)
            .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
        let hash = compute_hash(data.as_bytes());
        let parsed = parse_config(format, &data)
            .map_err(|e| format!("failed to parse {}: {e}", path.display()))?;
        Ok((parsed, hash))
    } else {
        Ok((
            serde_json::Value::Object(serde_json::Map::new()),
            String::new(),
        ))
    }
}

/// Read and parse a client config, hashing the raw bytes for change detection.
pub(super) fn read_snapshot(
    agent_type: AgentType,
    path: std::path::PathBuf,
    format: ConfigFormat,
) -> Result<AgentConfigSnapshot, String> {
    let (raw, hash) = read_config_file(&path, format)?;
    Ok(AgentConfigSnapshot {
        agent_type,
        config_path: path,
        raw,
        config_hash: hash,
    })
}

// ---------------------------------------------------------------------------
