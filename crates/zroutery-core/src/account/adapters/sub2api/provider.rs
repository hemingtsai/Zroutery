use reqwest::Method;
use serde_json::Value;

use crate::account::{
    AccountCapabilities, AccountId, AccountOpResult, AccountProvider, AccountQuota, AccountRuntime,
    AccountStatus, CheckinPhase,
};
use crate::error::{Error, Result};

use super::{PanelError, Sub2ApiAdapter};

impl AccountProvider for Sub2ApiAdapter {
    fn provider_id(&self) -> &str {
        "sub2api"
    }

    fn capabilities(&self) -> AccountCapabilities {
        AccountCapabilities {
            supports_refresh: true,
            supports_quota: true,
            supports_checkin: true,
            supports_health_check: true,
            ..Default::default()
        }
    }

    async fn refresh(&self, account_id: &AccountId) -> Result<AccountRuntime> {
        let data = self
            .request(Method::GET, "/api/v1/user/profile")
            .await
            .map_err(PanelError::into_core)?;
        let remaining = data
            .get("balance")
            .and_then(Value::as_f64)
            .filter(|amount| amount.is_finite())
            .ok_or_else(|| {
                Error::BadUpstreamPayload("Sub2API profile has no wallet balance".into())
            })?;
        let status = match data.get("status").and_then(Value::as_str) {
            Some("active") => AccountStatus::Active,
            Some("disabled") => AccountStatus::Suspended,
            _ => AccountStatus::Unknown,
        };
        let now = chrono::Utc::now().timestamp();
        Ok(AccountRuntime {
            account_id: account_id.clone(),
            provider_id: "sub2api".into(),
            capabilities: self.capabilities(),
            status,
            quota: Some(AccountQuota {
                total: remaining,
                used: 0.0,
                remaining,
                unit: "USD".into(),
                resets_at: None,
            }),
            last_success: Some(now),
            last_sync: Some(now),
            ..Default::default()
        })
    }

    async fn fetch_quota(&self, account_id: &AccountId) -> Result<AccountQuota> {
        self.refresh(account_id)
            .await?
            .quota
            .ok_or_else(|| Error::BadUpstreamPayload("Sub2API wallet balance missing".into()))
    }

    async fn health_check(&self, account_id: &AccountId) -> Result<AccountStatus> {
        match self.refresh(account_id).await {
            Ok(runtime) => Ok(runtime.status),
            Err(Error::Unauthorized) => Ok(AccountStatus::AuthenticationExpired),
            Err(error) => Err(error),
        }
    }

    async fn checkin(&self, account_id: &AccountId) -> Result<AccountOpResult> {
        let report = self.checkin_observed(account_id).await?;
        Ok(match report.phase {
            CheckinPhase::Confirmed | CheckinPhase::Completed | CheckinPhase::AlreadyCompleted => {
                AccountOpResult::Success
            }
            CheckinPhase::NotSupported => AccountOpResult::NotSupported,
            _ => AccountOpResult::Failed("Sub2API check-in was not confirmed".into()),
        })
    }
}
