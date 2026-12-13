//! Provider and account operations, including credential and wallet actions.

use std::sync::Arc;

use tauri::{AppHandle, State};
use zroutery_core::config::{ProviderConfig, SecretStore};
use zroutery_core::upstream::{DiscoveredModel, Upstream};

use crate::state::{Desktop, Snapshot};
#[cfg(feature = "account")]
use crate::store;

#[cfg(feature = "account")]
use super::credentials::forget_unreferenced;
use super::{announce_config, refreshed, Cmd};

/// Probe every declared account and return what the reconciler did.
///
/// Registered only in an account build, which is why the dashboard must consult
/// [`Snapshot::account_available`] rather than discovering the absence by calling
/// this and reading an error: to the webview a command that does not exist and a
/// command that failed look identical, and "this build has no account subsystem"
/// is a fact worth stating rather than a failure to guess at.
///
/// The returned report is Core's own `ReconcileReport`, not a summary shaped for
/// the dashboard. One entry per declared enabled account, including the ones no
/// backend could reach, because an account absent from the report is one that is
/// disabled while an account present as `Unknown` is one that was probed and
/// established nothing. A panel that collapses the two renders a deliberately
/// disabled account as an unhealthy one.
#[cfg(feature = "account")]
#[tauri::command]
pub async fn reconcile_accounts(
    desktop: State<'_, Arc<Desktop>>,
) -> Cmd<zroutery_core::ReconcileReport> {
    Ok(desktop.reconcile_accounts().await)
}

/// A narrow read-modify-write under the configuration mutex, so a tray toggle
/// cannot overwrite edits from the dashboard's older full snapshot.
#[tauri::command]
pub async fn set_provider_enabled(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    enabled: bool,
) -> Cmd<Snapshot> {
    desktop.set_provider_enabled(&provider_id, enabled).await?;
    announce_config(&app);
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn set_provider_key(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    api_key: String,
) -> Cmd<Snapshot> {
    desktop
        .write_provider_key(&provider_id, Some(&api_key))
        .await?;
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn clear_provider_key(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
) -> Cmd<Snapshot> {
    desktop.write_provider_key(&provider_id, None).await?;
    Ok(refreshed(&app, &desktop).await)
}

/// Provider credentials can also be inherited panel tokens. Serialize writes
/// with configuration and check-in publication, including blocking keychain I/O.
impl Desktop {
    pub(crate) async fn write_provider_key(
        self: &Arc<Self>,
        provider_id: &str,
        key: Option<&str>,
    ) -> Cmd<()> {
        let key = key.map(str::trim);
        if key == Some("") {
            return Err("the API key is empty".into());
        }
        if key.is_some_and(|key| key.len() > 4096) {
            return Err("the API key exceeds 4096 bytes".into());
        }
        let desktop = Arc::clone(self);
        let provider_id = provider_id.to_string();
        let key = key.map(str::to_string);
        // The owned task retains the guard until blocking I/O ends, even if the
        // invoking command is dropped while the native credential store is writing.
        tauri::async_runtime::spawn(async move {
            let _publication = desktop.migration.lock().await;
            let config = desktop.core.config();
            let key_ref = match config.provider(&provider_id) {
                Some(provider) => provider.key_ref.clone(),
                None if key.is_none() => format!("provider:{provider_id}"),
                None => return Err(format!("unknown provider `{provider_id}`")),
            };
            let secrets = Arc::clone(&desktop.secrets);
            tauri::async_runtime::spawn_blocking(move || match key {
                Some(key) => secrets.set(&key_ref, &key),
                None => secrets.delete(&key_ref),
            })
            .await
            .map_err(|error| error.to_string())?
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

/// Store one account's own credential and point its declaration at it.
///
/// An account whose `key_ref` is empty (or equal to the provider's own
/// reference) resolves to the provider's key, which is the common
/// single-account case; this command exists for the case where the account
/// must not share it. The declaration is patched here rather than edited from
/// the dashboard because the reference and the stored secret must agree, and
/// only this command sees both.
#[cfg(feature = "account")]
#[tauri::command]
pub async fn set_account_key(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: String,
    api_key: String,
) -> Cmd<Snapshot> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("the API key is empty".into());
    }
    if key.len() > 4096 {
        return Err("the API key exceeds 4096 bytes".into());
    }
    let preview = desktop
        .stage_account_binding(&provider_id, &account_id, key, None, None, None)
        .await?;
    if preview.identity_changed {
        desktop
            .discard_account_binding(&preview.publication_id)
            .await?;
        return Err("the token belongs to a different remote identity; use the binding preview and explicitly confirm the identity change".into());
    }
    desktop
        .publish_account_binding(&preview.publication_id, false)
        .await?;
    announce_config(&app);
    Ok(refreshed(&app, &desktop).await)
}

#[cfg(feature = "account")]
#[tauri::command]
pub async fn stage_account_key(
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: String,
    api_key: String,
    user_id: Option<String>,
) -> Cmd<crate::account_binding::BindingPreview> {
    desktop
        .stage_account_binding(
            &provider_id,
            &account_id,
            &api_key,
            user_id.as_deref(),
            None,
            None,
        )
        .await
}

#[cfg(feature = "account")]
#[tauri::command]
pub async fn publish_account_key(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    publication_id: String,
    confirm_identity_change: bool,
) -> Cmd<Snapshot> {
    desktop
        .publish_account_binding(&publication_id, confirm_identity_change)
        .await?;
    announce_config(&app);
    Ok(refreshed(&app, &desktop).await)
}

#[cfg(feature = "account")]
#[tauri::command]
pub async fn discard_account_key(
    desktop: State<'_, Arc<Desktop>>,
    publication_id: String,
) -> Cmd<()> {
    desktop.discard_account_binding(&publication_id).await
}

/// Drop one account's own credential and let it resolve to the provider's key
/// again.
///
/// The stored secret is deleted only when nothing else references it; a
/// reference shared with another declaration survives, because clearing one
/// account must not rekey another. A missing declaration is an error, unlike
/// [`clear_provider_key`]: this command also edits the configuration, and
/// editing a document that does not contain the account would silently do
/// nothing while reporting success.
#[cfg(feature = "account")]
#[tauri::command]
pub async fn clear_account_key(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: String,
) -> Cmd<Snapshot> {
    let _migration = desktop.migration.lock().await;
    let mut config = (*desktop.core.config()).clone();
    let key_ref = {
        let config = desktop.core.config();
        let provider = config
            .provider(&provider_id)
            .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
        let declaration = provider
            .accounts
            .iter()
            .find(|a| a.account_id == account_id)
            .ok_or_else(|| format!("unknown account `{account_id}` on provider `{provider_id}`"))?;
        if declaration.key_ref.is_empty() || declaration.key_ref == provider.key_ref {
            // Nothing of its own to clear: the account follows the provider's
            // key already, and clearing is a no-op rather than an error.
            return Ok(refreshed(&app, &desktop).await);
        }
        declaration.key_ref.clone()
    };
    if let Some(declaration) = config
        .providers
        .iter_mut()
        .find(|p| p.id == provider_id)
        .and_then(|p| p.accounts.iter_mut().find(|a| a.account_id == account_id))
    {
        // Empty is a missing panel token, not consent to borrow a provider key.
        declaration.key_ref = format!(
            "provider:{provider_id}:account:{account_id}:missing:{}",
            uuid::Uuid::new_v4().simple()
        );
        let mut binding = declaration
            .binding
            .clone()
            .unwrap_or_else(zroutery_core::config::AccountBinding::fresh);
        binding.credential_revision += 1;
        binding.verification = zroutery_core::config::BindingVerification::Pending;
        binding.reason = Some("panel token removed".into());
        declaration.binding = Some(binding);
    }
    store::save(&desktop.config_dir, &config)?;
    desktop.core.set_config(config.clone());
    if !crate::secret_refs::referenced_secrets(&config).contains(&key_ref) {
        let secrets = Arc::clone(&desktop.secrets);
        tauri::async_runtime::spawn_blocking(move || secrets.delete(&key_ref))
            .await
            .map_err(|error| error.to_string())??;
    }
    Ok(refreshed(&app, &desktop).await)
}

/// Remove one account declaration, and the credential only it referenced.
///
/// Mirrors [`remove_provider`]'s discipline: the declaration's real `key_ref`
/// is read before the configuration changes, a reference another declaration
/// still holds is left alone, and an account that followed the provider's key
/// deletes nothing. The probe and check-in stores key their runtime state by
/// `(provider_id, account_id)`, so a re-added account with the same pair starts
/// from observations of the previous one — recorded here rather than hidden.
#[cfg(feature = "account")]
#[tauri::command]
pub async fn remove_account(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: String,
) -> Cmd<Snapshot> {
    // Both credentials the account may hold: its panel token and every
    // inference key. The deletion below is decided against the post-removal
    // document, so a reference a sibling account still names survives.
    let candidates = {
        let config = desktop.core.config();
        let provider = config
            .provider(&provider_id)
            .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
        let declaration = provider
            .accounts
            .iter()
            .find(|a| a.account_id == account_id)
            .ok_or_else(|| format!("unknown account `{account_id}` on provider `{provider_id}`"))?;
        let mut candidates: Vec<String> = declaration
            .inference_keys
            .iter()
            .map(|key| key.key_ref.clone())
            .collect();
        candidates.push(declaration.key_ref.clone());
        candidates
    };
    let mut config = (*desktop.core.config()).clone();
    let provider = config
        .providers
        .iter_mut()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
    let index = provider
        .accounts
        .iter()
        .position(|a| a.account_id == account_id)
        .ok_or_else(|| format!("unknown account `{account_id}` on provider `{provider_id}`"))?;
    provider.accounts.remove(index);
    desktop.apply_config(config.clone()).await?;
    announce_config(&app);
    let warnings = forget_unreferenced(&desktop, &candidates, &config).await;
    if !warnings.is_empty() {
        desktop.set_warning(Some(format!(
            "account `{account_id}` was removed, but a stored secret could not be removed: {}",
            warnings.join("; ")
        )));
    }
    Ok(refreshed(&app, &desktop).await)
}

/// Remove a provider, its models and the credential only it referenced.
///
/// The backend reads the provider's real `key_ref` before changing the
/// configuration, so a custom reference is cleared instead of the
/// name-derived guess, and a reference another provider still holds is left
/// alone. A credential that cannot be removed is reported on the returned
/// snapshot rather than swallowed.
#[tauri::command]
pub async fn remove_provider(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
) -> Cmd<Snapshot> {
    desktop.remove_provider(&provider_id).await?;
    announce_config(&app);
    Ok(refreshed(&app, &desktop).await)
}

/// Ask a provider what credit is left. The stored answer, including a failure,
/// comes back in the snapshot.
#[tauri::command]
pub async fn refresh_balance(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
) -> Cmd<Snapshot> {
    // The error is already recorded against the provider, so the command itself
    // succeeds and the dashboard renders the reason next to the provider.
    let _ = desktop.refresh_balance(&provider_id).await;
    Ok(refreshed(&app, &desktop).await)
}

#[tauri::command]
pub async fn refresh_balances(app: AppHandle, desktop: State<'_, Arc<Desktop>>) -> Cmd<Snapshot> {
    let _ = desktop.refresh_all_balances().await;
    // The same press refreshes both levels, and deliberately so. Attaching account
    // probing here rather than to a timer of its own is what stops it from
    // multiplying one provider's API traffic by the number of its accounts every
    // minute, unasked. One button, one reading per account, one snapshot back.
    // `account`, not `newapi`: this calls `Desktop::reconcile_accounts`, which is
    // gated on `account`, and `newapi` does not enable that in this crate even
    // though it does in zroutery-core. A build with newapi and without account was
    // legal on the command line and did not compile.
    #[cfg(feature = "account")]
    let _ = desktop.reconcile_accounts().await;
    Ok(refreshed(&app, &desktop).await)
}

/// Ask a provider for its model list. Works on unsaved providers too, so the
/// user can test before committing.
#[tauri::command]
pub async fn fetch_provider_models(
    desktop: State<'_, Arc<Desktop>>,
    provider: ProviderConfig,
) -> Cmd<Vec<DiscoveredModel>> {
    // Serialized provider DTOs cannot carry a verified PluginBinding. Reattach
    // by the host's current instance ID before any native cache/keyring path.
    #[cfg(feature = "plugin")]
    let provider = {
        let config = desktop.core.config();
        if config.plugin_instances.iter().any(|i| i.id == provider.id) {
            let current = config
                .provider(&provider.id)
                .ok_or("plugin instance is unavailable")?;
            desktop
                .core
                .upstream()
                .list_models(current, None)
                .await
                .map_err(|e| e.to_string())?
        } else {
            // Native path retains unsaved form previews, as before.
            return fetch_native_provider_models(&desktop, provider).await;
        }
    };
    #[cfg(feature = "plugin")]
    return Ok(provider);
    #[cfg(not(feature = "plugin"))]
    fetch_native_provider_models(&desktop, provider).await
}

async fn fetch_native_provider_models(
    desktop: &Desktop,
    provider: ProviderConfig,
) -> Cmd<Vec<DiscoveredModel>> {
    // The Console tier publishes no `/models` route; its catalog comes from the
    // Console config endpoint, which needs the stored OAuth token.
    #[cfg(feature = "opencode")]
    if provider.kind == zroutery_core::config::ProviderKind::OpenCodeConsole {
        return zroutery_core::opencode::console::discover(desktop.secrets.as_ref(), &provider)
            .await
            .map_err(|e| e.to_string());
    }
    // Keychain I/O blocks; keep it off the async worker thread.
    let secrets = Arc::clone(&desktop.secrets);
    let key_ref = provider.key_ref.clone();
    let key = tauri::async_runtime::spawn_blocking(move || secrets.get(&key_ref))
        .await
        .map_err(|e| e.to_string())?;
    let bypass_proxy = desktop.core.config().server.bypass_proxy;
    let connect_timeout_secs = desktop
        .core
        .config()
        .providers
        .first()
        .map(|p| p.connect_timeout_secs)
        .unwrap_or(15);
    Upstream::new(bypass_proxy, connect_timeout_secs)
        .list_models(&provider, key.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn release_wallet_hold(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: Option<String>,
    key_id: Option<String>,
) -> Cmd<Snapshot> {
    if desktop.core.config().provider(&provider_id).is_none() {
        return Err(format!("unknown provider `{provider_id}`"));
    }
    desktop
        .core
        .router()
        .release_wallet(&provider_id, account_id.as_deref(), key_id.as_deref())?;
    Ok(refreshed(&app, &desktop).await)
}

#[cfg(all(test, feature = "account"))]
mod tests {
    use zroutery_core::config::{AppConfig, ProviderConfig, ProviderKind};

    /// Where an account's own credential lives, when it does not share the
    /// provider's. Derived rather than chosen, so two accounts on one provider can
    /// never collide and the reference is reproducible from the pair alone.
    fn account_key_ref(provider_id: &str, account_id: &str) -> String {
        format!("provider:{provider_id}:account:{account_id}")
    }

    /// Resolve where one account's own credential would live.
    ///
    /// `(key_ref, repoint)`. A declaration whose reference is empty or equal to the
    /// provider's is sharing the provider key: storing an account secret has to
    /// point it at the derived reference. A reference the operator set by hand is
    /// kept and its stored value replaced.
    fn account_secret_target(
        config: &AppConfig,
        provider_id: &str,
        account_id: &str,
    ) -> Result<(String, bool), String> {
        let provider = config
            .provider(provider_id)
            .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
        let declaration = provider
            .accounts
            .iter()
            .find(|a| a.account_id == account_id)
            .ok_or_else(|| format!("unknown account `{account_id}` on provider `{provider_id}`"))?;
        if declaration.key_ref.is_empty() || declaration.key_ref == provider.key_ref {
            Ok((account_key_ref(provider_id, account_id), true))
        } else {
            Ok((declaration.key_ref.clone(), false))
        }
    }

    #[test]
    fn an_account_sharing_the_provider_key_is_repointed_to_its_own() {
        let mut cfg = AppConfig::default();
        let mut provider = ProviderConfig::new("relay", "Relay", ProviderKind::OpenAICompatible);
        provider.key_ref = "provider:relay".into();
        provider.accounts.push(Default::default());
        cfg.providers.push(provider);
        cfg.providers[0].accounts[0].account_id = "alice".into();

        let (key_ref, repoint) =
            account_secret_target(&cfg, "relay", "alice").expect("the account is declared");
        assert_eq!(key_ref, "provider:relay:account:alice");
        assert!(
            repoint,
            "the declaration has to move off the provider's key"
        );
    }

    #[test]
    fn an_account_with_its_own_reference_keeps_it() {
        let mut cfg = AppConfig::default();
        let mut provider = ProviderConfig::new("relay", "Relay", ProviderKind::OpenAICompatible);
        provider.accounts.push(Default::default());
        cfg.providers.push(provider);
        cfg.providers[0].accounts[0].account_id = "alice".into();
        cfg.providers[0].accounts[0].key_ref = "custom:alice".into();

        let (key_ref, repoint) =
            account_secret_target(&cfg, "relay", "alice").expect("the account is declared");
        assert_eq!(key_ref, "custom:alice");
        assert!(!repoint, "a hand-set reference is not moved");
    }

    #[test]
    fn an_undeclared_account_has_no_secret_target() {
        let cfg = AppConfig::default();
        assert!(account_secret_target(&cfg, "relay", "alice").is_err());
    }
}
