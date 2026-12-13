//! NewAPI panel announcements, price previews and scoped fallback rates.

use std::sync::Arc;

use tauri::{AppHandle, State};
use zroutery_core::config::{AppConfig, ProviderConfig};

use crate::state::Desktop;
use crate::store;

use super::{announce_config, refreshed, Cmd};

/// Announcements the relay's panel publishes on `/api/status`.
///
/// Public and credential-free. This is an explicit action rather than part of
/// the snapshot: it is a network call, and an announcement that is days old
/// does not need to be re-fetched every poll.
#[cfg(feature = "newapi")]
#[tauri::command]
pub async fn fetch_newapi_announcements(
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: Option<String>,
) -> Cmd<Vec<zroutery_core::account::adapters::newapi::NewApiAnnouncement>> {
    let provider = desktop
        .core
        .config()
        .provider(&provider_id)
        .cloned()
        .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
    let adapter = newapi_adapter(&provider, account_id.as_deref())?;
    let status = adapter.probe_status().await.map_err(|e| e.to_string())?;
    Ok(if status.announcements_enabled == Some(false) {
        Vec::new()
    } else {
        status.announcements
    })
}

/// Read the panel's model prices, converted to USD per million tokens.
#[cfg(feature = "newapi")]
#[tauri::command]
pub async fn preview_newapi_pricing(
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: Option<String>,
) -> Cmd<Vec<zroutery_core::account::adapters::newapi::NewApiPrice>> {
    let provider = desktop
        .core
        .config()
        .provider(&provider_id)
        .cloned()
        .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
    let adapter = newapi_adapter(&provider, account_id.as_deref())?;
    adapter.probe_pricing().await.map_err(|e| e.to_string())
}

/// Explicitly adopt public panel prices as estimated account/key fallbacks.
/// Public group ratios are not evidence of the account's actual billed group.
#[cfg(feature = "newapi")]
#[tauri::command]
pub async fn import_newapi_pricing(
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    provider_id: String,
    account_id: Option<String>,
    group: Option<String>,
    inference_key_id: Option<String>,
) -> Cmd<crate::state::Snapshot> {
    let provider = desktop
        .core
        .config()
        .provider(&provider_id)
        .cloned()
        .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
    let adapter = newapi_adapter(&provider, account_id.as_deref())?;
    let prices = adapter.probe_pricing().await.map_err(|e| e.to_string())?;
    {
        let _migration = desktop.migration.lock().await;
        let mut config = (*desktop.core.config()).clone();
        if config.provider(&provider_id) != Some(&provider) {
            return Err(
                "the provider changed while reading its panel; read the panel again".into(),
            );
        }
        let account = account_id
            .as_deref()
            .ok_or("select the account whose fallback price will change")?;
        let group = group
            .as_deref()
            .filter(|group| !group.trim().is_empty())
            .ok_or("select a billing group explicitly")?;
        apply_newapi_prices(
            &mut config,
            &provider_id,
            account,
            inference_key_id.as_deref(),
            group,
            &prices,
        )?;
        store::save(&desktop.config_dir, &config)?;
        desktop.core.set_config(config);
    }
    announce_config(&app);
    Ok(refreshed(&app, &desktop).await)
}

#[cfg(feature = "newapi")]
fn apply_newapi_prices(
    config: &mut AppConfig,
    provider_id: &str,
    account_id: &str,
    inference_key_id: Option<&str>,
    group: &str,
    prices: &[zroutery_core::account::adapters::newapi::NewApiPrice],
) -> Cmd<usize> {
    use zroutery_core::billing::{EffectiveRate, RateSource, RATE_SCHEMA_VERSION};
    let provider = config
        .provider(provider_id)
        .ok_or("unknown price provider")?;
    let dialect = provider.dialect();
    let account = provider
        .accounts
        .iter()
        .find(|account| account.account_id == account_id)
        .ok_or("unknown price account")?;
    let binding = account
        .binding
        .as_ref()
        .ok_or("account has no versioned binding; save the account before assigning its price")?;
    if inference_key_id.is_some_and(|id| !account.inference_keys.iter().any(|key| key.id == id)) {
        return Err("unknown inference key for price scope".into());
    }
    let version = binding.version();
    let now = chrono::Utc::now().timestamp();
    let mut rates = Vec::new();
    for model in config
        .models
        .iter()
        .filter(|m| m.provider_id == provider_id)
    {
        let Some(price) = prices
            .iter()
            .find(|price| price.group == group && price.model == model.upstream_model)
        else {
            continue;
        };
        let (input, output) = match (
            price.per_request,
            price.input_per_mtok,
            price.output_per_mtok,
        ) {
            (Some(_), _, _) => (0.0, 0.0),
            (None, Some(input), Some(output)) => (input, output),
            _ => continue,
        };
        let pricing = zroutery_core::billing::Pricing {
            per_request: price.per_request,
            currency: "USD".into(),
            input_per_mtok: input,
            output_per_mtok: output,
            cache_read_per_mtok: price.cache_read_per_mtok,
            cache_write_per_mtok: price.cache_write_per_mtok,
            cache_write_5m_per_mtok: None,
            cache_write_1h_per_mtok: None,
        };
        if !pricing.problems().is_empty() {
            continue;
        }
        rates.push(EffectiveRate {
            schema_version: RATE_SCHEMA_VERSION,
            id: uuid::Uuid::new_v4().simple().to_string(),
            upstream_model: model.upstream_model.clone(), dialect,
            binding_version: version.clone(), inference_key_id: inference_key_id.map(str::to_string),
            group: Some(group.into()), source: RateSource::ManualFallback,
            observed_at: now, expires_at: Some(now + 86_400),
            evidence: "operator selected public NewAPI /api/pricing group as a fallback; actual key group and invoice unverified".into(),
            pricing,
        });
    }
    if rates.is_empty() {
        return Err(format!(
            "the panel published no usable token or per-request prices for this account in group `{group}`"
        ));
    }
    let matched = rates.len();
    let account = config
        .providers
        .iter_mut()
        .find(|provider| provider.id == provider_id)
        .and_then(|provider| {
            provider
                .accounts
                .iter_mut()
                .find(|account| account.account_id == account_id)
        })
        .ok_or("price account disappeared")?;
    account.effective_rates.retain(|previous| {
        previous.source != RateSource::ManualFallback
            || previous.inference_key_id.as_deref() != inference_key_id
            || !rates.iter().any(|rate| {
                rate.upstream_model == previous.upstream_model && rate.dialect == previous.dialect
            })
    });
    account.effective_rates.extend(rates);
    Ok(matched)
}

#[cfg(all(test, feature = "newapi"))]
mod price_scope_tests {
    use super::*;
    use zroutery_core::billing::{Pricing, RateSource};
    use zroutery_core::config::{
        AccountBinding, AccountConfig, InferenceKeyConfig, ModelEntry, ProviderKind,
    };

    #[test]
    fn public_prices_are_scoped_estimates_and_accept_per_call_tariffs() {
        let mut config = AppConfig::default();
        let mut provider = ProviderConfig::new("p", "p", ProviderKind::OpenAICompatible);
        for id in ["a", "b"] {
            provider.accounts.push(AccountConfig {
                account_id: id.into(),
                enabled: true,
                binding: Some(AccountBinding::fresh()),
                inference_keys: vec![InferenceKeyConfig {
                    id: "key".into(),
                    key_ref: format!("inference-{id}"),
                    ..Default::default()
                }],
                ..Default::default()
            });
        }
        config.providers.push(provider);
        let mut model = ModelEntry::for_upstream("p", "m", None);
        model.pricing = Some(Pricing::new("CNY", 3.0, 9.0));
        config.models.push(model);
        let models_before = config.models.clone();
        let sibling_before = config.providers[0].accounts[1].clone();
        let prices = vec![zroutery_core::account::adapters::newapi::NewApiPrice {
            model: "m".into(),
            group: "vip".into(),
            input_per_mtok: None,
            output_per_mtok: None,
            cache_read_per_mtok: None,
            cache_write_per_mtok: None,
            per_request: Some(0.03),
        }];
        assert_eq!(
            apply_newapi_prices(&mut config, "p", "a", Some("key"), "vip", &prices).unwrap(),
            1
        );
        assert_eq!(config.models, models_before);
        assert_eq!(config.providers[0].accounts[1], sibling_before);
        let rate = &config.providers[0].accounts[0].effective_rates[0];
        assert_eq!(rate.source, RateSource::ManualFallback);
        assert_eq!(rate.inference_key_id.as_deref(), Some("key"));
        assert_eq!(rate.pricing.per_request, Some(0.03));
        assert_eq!(rate.expires_at, Some(rate.observed_at + 86_400));
        assert!(
            apply_newapi_prices(&mut config, "p", "a", Some("missing"), "vip", &prices).is_err()
        );
    }
}

#[cfg(feature = "newapi")]
fn newapi_adapter(
    provider: &ProviderConfig,
    account_id: Option<&str>,
) -> Result<zroutery_core::account::adapters::newapi::NewApiAdapter, String> {
    use zroutery_core::account::adapters::newapi::NewApiConfig;
    let account = match account_id {
        Some(id) => Some(
            provider
                .accounts
                .iter()
                .find(|account| account.account_id == id)
                .ok_or_else(|| format!("unknown account `{id}` on provider `{}`", provider.id))?,
        ),
        None => provider.accounts.iter().find(|account| account.enabled),
    };
    let config = NewApiConfig {
        base_url: zroutery_core::config::account_panel_root(
            &provider.base_url,
            account.and_then(|account| account.maintenance.panel_override()),
        ),
        connect_timeout_secs: provider.connect_timeout_secs,
        request_timeout_secs: provider.timeout_secs.min(30),
        ..NewApiConfig::default()
    };
    zroutery_core::account::adapters::newapi::NewApiAdapter::new(config).map_err(|e| e.to_string())
}
