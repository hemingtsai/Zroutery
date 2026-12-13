//! One reserved HTTP attempt and binding-checked publication for Sub2API.

use std::sync::Arc;

use zroutery_core::account::adapters::sub2api::{Sub2ApiAdapter, Sub2ApiConfig};
use zroutery_core::account::{checkin::as_resource_event, AccountId};
use zroutery_core::config::{AccountProbeKind, SecretStore};

use crate::state::{CheckinView, Desktop};

use super::SessionKey;

#[derive(PartialEq)]
struct Binding {
    version: String,
    panel_root: String,
    probe_kind: Option<AccountProbeKind>,
    key_ref: String,
    token: String,
    enabled: bool,
    connect_timeout_secs: u64,
    request_timeout_secs: u64,
}

impl Binding {
    fn read(desktop: &Desktop, provider_id: &str, account_id: &str) -> Result<Self, String> {
        let config = desktop.core.config();
        let provider = config
            .provider(provider_id)
            .ok_or("the provider was removed")?;
        let account = provider
            .accounts
            .iter()
            .find(|account| account.account_id == account_id)
            .ok_or("the account was removed")?;
        let key_ref = if account.key_ref.trim().is_empty() {
            &provider.key_ref
        } else {
            &account.key_ref
        };
        Ok(Self {
            version: super::super::checkin_commands::checkin_binding_version(
                desktop,
                provider_id,
                account_id,
            )?,
            panel_root: zroutery_core::config::account_panel_root(
                &provider.base_url,
                account.maintenance.panel_override(),
            ),
            probe_kind: account.probe_kind,
            key_ref: key_ref.clone(),
            token: desktop.secrets.get(key_ref).unwrap_or_default(),
            enabled: provider.enabled && account.enabled && account.maintenance.checkin_enabled,
            connect_timeout_secs: provider.connect_timeout_secs.max(1),
            request_timeout_secs: provider.timeout_secs.max(1),
        })
    }
}

pub(crate) async fn run(
    desktop: &Arc<Desktop>,
    provider_id: &str,
    account_id: &str,
) -> Result<CheckinView, String> {
    let _attempt = desktop
        .checkin
        .begin_api(SessionKey::new(provider_id, account_id))
        .await
        .map_err(|error| error.to_string())?;
    let (binding, adapter) = {
        let _publication = desktop.migration.lock().await;
        let binding = Binding::read(desktop, provider_id, account_id)?;
        if binding.probe_kind != Some(AccountProbeKind::Sub2Api) || !binding.enabled {
            return Err("Sub2API check-in is not enabled for this account".into());
        }
        if binding.token.trim().is_empty() {
            return Err("no Sub2API dashboard access token is stored".into());
        }
        let adapter = Sub2ApiAdapter::new(Sub2ApiConfig {
            base_url: binding.panel_root.clone(),
            access_token: binding.token.clone(),
            connect_timeout_secs: binding.connect_timeout_secs,
            request_timeout_secs: binding.request_timeout_secs,
        })
        .map_err(|error| error.safe_message())?;
        (binding, adapter)
    };
    let result = adapter
        .checkin_observed(&AccountId(account_id.to_string()))
        .await;
    // Config/binding publication uses this same lock. No old-identity event,
    // report or schedule timestamp can land after the declaration changes.
    let _publication = desktop.migration.lock().await;
    if Binding::read(desktop, provider_id, account_id)
        .ok()
        .as_ref()
        != Some(&binding)
    {
        return Err("the account binding changed during check-in; its result was not assigned to the new binding; inspect the previous panel account before retrying".into());
    }
    let mut report = result.map_err(|error| error.safe_message())?;
    report.provider_id = provider_id.to_string();
    if let Some(event) = as_resource_event(&report) {
        desktop.account_events.record(event);
    }
    let view = crate::checkin_commands::view_from_report(provider_id, account_id, &report);
    desktop.record_checkin_view(view.clone());
    if !report.phase.is_waiting_for_user() {
        super::scheduler::record_settlement(
            desktop,
            provider_id,
            account_id,
            chrono::Utc::now().timestamp(),
        );
    }
    Ok(view)
}

/// Observe a browser-driven check-in under the same reservation and binding
/// comparison as [`run`], without holding the publication lock across the read.
///
/// The browser phase has already ended, so this reserves the account against a
/// second check-in or capture for the whole observation and publication. A
/// rebind discards the result before any event or view is recorded; a dropped
/// future releases the reservation through [`super::ApiAttemptGuard`].
pub(crate) async fn observe_browser(
    desktop: &Arc<Desktop>,
    provider_id: &str,
    account_id: &str,
    started_at: i64,
) -> Option<zroutery_core::account::CheckinPhase> {
    let _attempt = desktop
        .checkin
        .begin_api(SessionKey::new(provider_id, account_id))
        .await
        .ok()?;
    let (binding, adapter) = {
        let _publication = desktop.migration.lock().await;
        let binding = Binding::read(desktop, provider_id, account_id).ok()?;
        if binding.probe_kind != Some(AccountProbeKind::Sub2Api) || !binding.enabled {
            return None;
        }
        if binding.token.trim().is_empty() {
            return None;
        }
        let adapter = Sub2ApiAdapter::new(Sub2ApiConfig {
            base_url: binding.panel_root.clone(),
            access_token: binding.token.clone(),
            connect_timeout_secs: binding.connect_timeout_secs,
            request_timeout_secs: binding.request_timeout_secs,
        })
        .ok()?;
        (binding, adapter)
    };
    let observed = adapter
        .observe_browser_checkin(&AccountId(account_id.to_string()))
        .await;
    // Config and binding publication use this lock. Re-read under it so an
    // event, view or schedule timestamp from the old identity cannot land
    // after the declaration changed. The network read above holds no lock.
    let _publication = desktop.migration.lock().await;
    if Binding::read(desktop, provider_id, account_id)
        .ok()
        .as_ref()
        != Some(&binding)
    {
        tracing::debug!(
            provider = %provider_id,
            account = %account_id,
            "the account binding changed during browser observation; its result was discarded"
        );
        return None;
    }
    let mut report = observed.ok()?;
    report.provider_id = provider_id.to_string();
    report.started_at = started_at;
    let phase = report.phase;
    if let Some(event) = as_resource_event(&report) {
        desktop.account_events.record(event);
    }
    desktop.record_checkin_view(crate::checkin_commands::view_from_report(
        provider_id,
        account_id,
        &report,
    ));
    Some(phase)
}
