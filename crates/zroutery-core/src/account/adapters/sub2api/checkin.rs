use reqwest::Method;
use serde_json::Value;

use crate::account::{
    AccountId, CheckinConfirmation, CheckinFailure, CheckinPhase, CheckinReport, CheckinReward,
    ResourceAmount, RewardSource,
};

use super::{report, PanelError, Sub2ApiAdapter};

/// Read-only discovery. A missing route is the only reason to try the next pair.
const ROUTES: &[(&str, &str)] = &[
    ("/api/v1/redeem/checkin/status", "/api/v1/redeem/checkin"),
    ("/api/v1/user/checkin/status", "/api/v1/user/checkin"),
    ("/api/v1/user/checkin", "/api/v1/user/checkin"),
];

struct Snapshot {
    enabled: bool,
    checked: bool,
    reward: Option<f64>,
}

impl Snapshot {
    fn parse(data: &Value) -> std::result::Result<Self, PanelError> {
        let stats = data.get("stats").unwrap_or(data);
        let enabled = data
            .get("enabled")
            .and_then(Value::as_bool)
            .ok_or(PanelError::InvalidPayload)?;
        let checked = completion(stats)?.ok_or(PanelError::InvalidPayload)?;
        Ok(Self {
            enabled,
            checked,
            reward: amount(stats)?,
        })
    }
}

impl Sub2ApiAdapter {
    /// Discover by GET, consult today's state, then submit at most one POST.
    pub async fn checkin_observed(&self, account_id: &AccountId) -> crate::Result<CheckinReport> {
        let report = report(account_id);
        let (status_path, checkin_path, before) = match self.discover().await {
            Ok(found) => found,
            Err(error) => return Ok(error.report(report)),
        };
        if !before.enabled {
            return Ok(PanelError::Disabled.report(report));
        }
        if before.checked {
            return Ok(already_completed(report, before.reward));
        }
        let data = match self.request(Method::POST, checkin_path).await {
            Ok(data) => data,
            Err(
                PanelError::Network | PanelError::InvalidPayload | PanelError::Rejected(500..=599),
            ) => {
                return Ok(self.read_back(report, status_path, false).await);
            }
            Err(error) => return Ok(error.report(report)),
        };
        if let Some(new_reward) = data.get("new_reward") {
            match new_reward.as_bool() {
                Some(false) => return Ok(already_completed(report, None)),
                Some(true) => {}
                None => return Ok(unconfirmed(report)),
            }
        }
        let completion_data = data
            .get("status")
            .filter(|value| value.is_object())
            .unwrap_or(&data);
        if !matches!(completion(completion_data), Ok(None | Some(true))) {
            return Ok(unconfirmed(report));
        }
        let reward = match mutation_amount(&data) {
            Ok(reward) => reward,
            Err(_) => return Ok(unconfirmed(report)),
        };
        if let Some(reward) = reward {
            return Ok(confirmed(report, reward, RewardSource::ProviderResponse));
        }
        // A successful envelope alone establishes acceptance, not a reward.
        // Re-read this same status route; never retry the mutation elsewhere.
        Ok(self.read_back(report, status_path, true).await)
    }

    async fn read_back(
        &self,
        report: CheckinReport,
        status_path: &str,
        accepted: bool,
    ) -> CheckinReport {
        let after = self
            .request(Method::GET, status_path)
            .await
            .and_then(|data| Snapshot::parse(&data));
        if let Ok(after) = after {
            if after.checked {
                return match (accepted, after.reward) {
                    (true, Some(reward)) => confirmed(report, reward, RewardSource::ProviderRecord),
                    _ => completed(report),
                };
            }
        }
        unconfirmed(report)
    }

    /// Observe a browser's operation without issuing another check-in.
    pub async fn observe_browser_checkin(
        &self,
        account_id: &AccountId,
    ) -> crate::Result<CheckinReport> {
        let report = report(account_id);
        Ok(match self.discover().await {
            Ok((_, _, after)) if after.checked => completed(report),
            Ok(_) => {
                let mut report = report;
                report.confirmation = Some(CheckinConfirmation::ObservationPending);
                report.settle(
                    CheckinPhase::ObservationPending,
                    chrono::Utc::now().timestamp(),
                )
            }
            Err(error) => error.report(report),
        })
    }

    async fn discover(
        &self,
    ) -> std::result::Result<(&'static str, &'static str, Snapshot), PanelError> {
        for &(status, checkin) in ROUTES {
            match self.request(Method::GET, status).await {
                Ok(data) => return Ok((status, checkin, Snapshot::parse(&data)?)),
                Err(PanelError::NotSupported) => continue,
                Err(error) => return Err(error),
            }
        }
        Err(PanelError::NotSupported)
    }
}

fn completion(data: &Value) -> std::result::Result<Option<bool>, PanelError> {
    let mut result = None;
    for field in [
        "checked_in_today",
        "today_checked_in",
        "claimed_today",
        "checked_in",
    ] {
        if let Some(value) = data.get(field) {
            if result.is_some() {
                return Err(PanelError::InvalidPayload);
            }
            result = Some(value.as_bool().ok_or(PanelError::InvalidPayload)?);
        }
    }
    Ok(result)
}

/// These fields are wallet amounts, unlike NewAPI's quota_awarded credit units.
fn amount(data: &Value) -> std::result::Result<Option<f64>, PanelError> {
    for field in ["reward_amount", "today_amount", "balance_awarded"] {
        if let Some(value) = data.get(field).filter(|value| !value.is_null()) {
            let amount = value
                .as_f64()
                .filter(|amount| amount.is_finite() && *amount >= 0.0)
                .ok_or(PanelError::InvalidPayload)?;
            return Ok(Some(amount));
        }
    }
    Ok(None)
}

fn mutation_amount(data: &Value) -> std::result::Result<Option<f64>, PanelError> {
    // Xingchi returns a decimal wallet award and its updated claimed_today
    // status. FreeAPI reports the same wallet amount directly.
    if let Some(status) = data.get("status") {
        if status.get("claimed_today").and_then(Value::as_bool) != Some(true) {
            return Err(PanelError::InvalidPayload);
        }
        return data
            .get("amount")
            .filter(|value| !value.is_null())
            .map(decimal_amount)
            .transpose();
    }
    if let Some(value) = data.get("amount") {
        return decimal_amount(value).map(Some);
    }
    amount(data)
}

fn decimal_amount(value: &Value) -> std::result::Result<f64, PanelError> {
    value
        .as_f64()
        .or_else(|| {
            value.as_str().and_then(|text| {
                let mut parts = text.split('.');
                let whole = parts.next()?;
                let decimal = parts.next();
                let digits =
                    |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
                (digits(whole) && decimal.is_none_or(digits) && parts.next().is_none())
                    .then(|| text.parse::<f64>().ok())
                    .flatten()
            })
        })
        .filter(|amount| amount.is_finite() && *amount >= 0.0)
        .ok_or(PanelError::InvalidPayload)
}

fn reward(amount: f64, source: RewardSource) -> CheckinReward {
    CheckinReward {
        amount: ResourceAmount::normalised(amount, "USD").with_provider_value(amount),
        source,
    }
}

fn confirmed(mut report: CheckinReport, amount: f64, source: RewardSource) -> CheckinReport {
    report.confirmation = Some(CheckinConfirmation::Confirmed {
        reward: reward(amount, source),
    });
    report.settle(CheckinPhase::Confirmed, chrono::Utc::now().timestamp())
}

fn completed(mut report: CheckinReport) -> CheckinReport {
    report.confirmation = Some(CheckinConfirmation::Completed {
        source: RewardSource::ProviderRecord,
    });
    report.settle(CheckinPhase::Completed, chrono::Utc::now().timestamp())
}

fn unconfirmed(report: CheckinReport) -> CheckinReport {
    report.failed(
        CheckinFailure::ObservationTimeout,
        chrono::Utc::now().timestamp(),
    )
}

pub(super) fn already_completed(mut report: CheckinReport, amount: Option<f64>) -> CheckinReport {
    report.confirmation = Some(CheckinConfirmation::AlreadyCompleted {
        reward: amount.map(|amount| reward(amount, RewardSource::ProviderRecord)),
    });
    report.settle(
        CheckinPhase::AlreadyCompleted,
        chrono::Utc::now().timestamp(),
    )
}
