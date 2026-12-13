//! Shared keychain I/O for account bindings and inference credentials.

use std::collections::BTreeSet;
use std::sync::Arc;

use zroutery_core::config::AppConfig;

use crate::state::Desktop;

/// Write a secret into the system credential store.
///
/// Keychain I/O blocks, so it is kept off the async worker thread.
pub(crate) async fn write_account_secret(
    desktop: &Desktop,
    key_ref: &str,
    secret: &str,
) -> Result<(), String> {
    let secrets = Arc::clone(&desktop.secrets);
    let key_ref = key_ref.to_string();
    let secret = secret.to_string();
    tauri::async_runtime::spawn_blocking(move || secrets.set(&key_ref, &secret))
        .await
        .map_err(|e| e.to_string())??;
    Ok(())
}

/// Delete the candidate references nothing in `remaining` names any more.
///
/// Warnings rather than failures: the configuration change has already landed,
/// and a credential left behind is something the operator can remove by hand.
/// Reverting the change to delete a secret would be the worse trade.
pub(crate) async fn forget_unreferenced(
    desktop: &Desktop,
    candidates: &[String],
    remaining: &AppConfig,
) -> Vec<String> {
    let live = crate::secret_refs::referenced_secrets(remaining);
    let orphans: Vec<String> = candidates
        .iter()
        .filter(|key_ref| !key_ref.is_empty() && !live.contains(*key_ref))
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if orphans.is_empty() {
        return Vec::new();
    }
    let secrets = Arc::clone(&desktop.secrets);
    match tauri::async_runtime::spawn_blocking(move || {
        let mut warnings = Vec::new();
        for key_ref in orphans {
            if let Err(e) = secrets.delete(&key_ref) {
                warnings.push(format!("`{key_ref}` could not be removed ({e})"));
            }
        }
        warnings
    })
    .await
    {
        Ok(warnings) => warnings,
        Err(e) => vec![format!("the credential store task failed ({e})")],
    }
}
