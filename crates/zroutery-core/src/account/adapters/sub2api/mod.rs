//! Sub2API dashboard tokens, wallet probes and daily check-in extensions.
//!
//! Sub2API itself does not define a daily check-in API. Discovery reads the
//! known status routes and validates their payload before selecting one write.
//! Writes are never retried or used to discover a route. Sub2API Pro's contract
//! comes from jiangmuran/sub2api_pro at 3f8585707632c959ca36be84e13c5a738c005a83
//! (`backend/internal/handler/redeem_handler.go` and `server/routes/user.go`).
//! The user-checkin family also serves `/user/checkin/status`, with completion
//! fields that differ between deployments. Unknown payloads cannot authorize a
//! POST, and NewAPI credit units are never applied to Sub2API wallet amounts.

use std::time::Duration;

use reqwest::{Method, StatusCode};
use serde_json::Value;

use crate::account::{AccountId, CheckinFailure, CheckinPhase, CheckinReport};
use crate::config::RemoteIdentity;
use crate::error::{Error, Result};

mod checkin;
mod provider;
#[cfg(test)]
mod tests;

/// Configuration stays in memory; the dashboard token belongs in the secret store.
pub struct Sub2ApiConfig {
    pub base_url: String,
    pub access_token: String,
    pub connect_timeout_secs: u64,
    pub request_timeout_secs: u64,
}

impl Default for Sub2ApiConfig {
    fn default() -> Self {
        Self {
            base_url: String::new(),
            access_token: String::new(),
            connect_timeout_secs: 10,
            request_timeout_secs: 30,
        }
    }
}

pub struct Sub2ApiAdapter {
    base: String,
    token: String,
    client: reqwest::Client,
}

impl Sub2ApiAdapter {
    pub fn new(config: Sub2ApiConfig) -> Result<Self> {
        let base = crate::config::account_panel_root(&config.base_url, None);
        let url = reqwest::Url::parse(&base)
            .map_err(|_| Error::invalid("Sub2API panel root must be an HTTP(S) URL"))?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(Error::invalid(
                "Sub2API panel root must be HTTP(S), without credentials, query or fragment",
            ));
        }
        let token = config.access_token.trim();
        let token = token.strip_prefix("Bearer ").unwrap_or(token);
        if token.len() > 4096 || token.chars().any(char::is_whitespace) {
            return Err(Error::invalid("invalid Sub2API dashboard access token"));
        }
        if token.starts_with("sk-") {
            return Err(Error::invalid(
                "Sub2API check-in requires the dashboard access token, not an inference API key",
            ));
        }
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(config.connect_timeout_secs.max(1)))
            .timeout(Duration::from_secs(config.request_timeout_secs.max(1)))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .user_agent(concat!("zroutery/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| Error::internal("cannot build the Sub2API HTTP client"))?;
        Ok(Self {
            base,
            token: token.to_string(),
            client,
        })
    }

    /// The identity is read from the authenticated profile, never decoded JWT claims.
    pub async fn verify_identity(&self) -> Result<RemoteIdentity> {
        let data = self
            .request(Method::GET, "/api/v1/user/profile")
            .await
            .map_err(PanelError::into_core)?;
        let user_id = match data.get("id") {
            Some(Value::Number(id)) => id.as_u64().filter(|id| *id > 0).map(|id| id.to_string()),
            Some(Value::String(id)) => id
                .parse::<u64>()
                .ok()
                .filter(|id| *id > 0)
                .map(|id| id.to_string()),
            _ => None,
        }
        .ok_or_else(|| Error::BadUpstreamPayload("Sub2API profile has no user id".into()))?;
        Ok(RemoteIdentity {
            panel_root: self.base.clone(),
            user_id,
            username: data
                .get("username")
                .and_then(Value::as_str)
                .map(str::to_string),
            group: None,
            verified_at: chrono::Utc::now().timestamp(),
            source: "GET /api/v1/user/profile (Rust HTTP, accepted credential)".into(),
        })
    }

    async fn request(&self, method: Method, path: &str) -> std::result::Result<Value, PanelError> {
        if self.token.is_empty() {
            return Err(PanelError::AuthenticationExpired);
        }
        let mut response = self
            .client
            .request(method, format!("{}{path}", self.base))
            .bearer_auth(&self.token)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|_| PanelError::Network)?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            return Err(PanelError::AuthenticationExpired);
        }
        if matches!(status.as_u16(), 404 | 405) {
            return Err(PanelError::NotSupported);
        }
        // Do not retain error pages or arbitrary provider fields in a report.
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| PanelError::Network)? {
            if bytes.len() + chunk.len() > 256 * 1024 {
                return Err(PanelError::InvalidPayload);
            }
            bytes.extend_from_slice(&chunk);
        }
        let body: Value = match serde_json::from_slice(&bytes) {
            Ok(body) => body,
            Err(_) if status == StatusCode::FORBIDDEN => return Err(PanelError::Challenge),
            Err(_) => return Err(PanelError::InvalidPayload),
        };
        if !status.is_success() {
            return Err(
                match (status.as_u16(), body.get("reason").and_then(Value::as_str)) {
                    (403, Some("DAILY_CHECKIN_DISABLED" | "CHECKIN_DISABLED")) => {
                        PanelError::Disabled
                    }
                    (409, Some("DAILY_CHECKIN_ALREADY_DONE" | "CHECKIN_ALREADY_DONE")) => {
                        PanelError::AlreadyCompleted
                    }
                    _ => PanelError::Rejected(status.as_u16()),
                },
            );
        }
        if body.get("code").and_then(Value::as_i64) == Some(401) {
            return Err(PanelError::AuthenticationExpired);
        }
        if body.get("code").and_then(Value::as_i64) != Some(0) {
            return Err(PanelError::Rejected(status.as_u16()));
        }
        body.get("data")
            .filter(|data| data.is_object())
            .cloned()
            .ok_or(PanelError::InvalidPayload)
    }
}

enum PanelError {
    AuthenticationExpired,
    NotSupported,
    Disabled,
    AlreadyCompleted,
    Challenge,
    Network,
    InvalidPayload,
    Rejected(u16),
}

impl PanelError {
    fn into_core(self) -> Error {
        match self {
            Self::AuthenticationExpired => Error::Unauthorized,
            Self::InvalidPayload => Error::BadUpstreamPayload("invalid Sub2API response".into()),
            Self::Network => Error::internal("Sub2API panel could not be reached"),
            other => Error::Upstream {
                provider: "sub2api".into(),
                status: match other {
                    Self::NotSupported => 404,
                    Self::Rejected(status) => status,
                    _ => 403,
                },
                body: String::new(),
                retry_after: None,
            },
        }
    }

    fn report(self, mut report: CheckinReport) -> CheckinReport {
        let now = chrono::Utc::now().timestamp();
        let failure = match self {
            Self::NotSupported | Self::Disabled => {
                report.failure = Some(if matches!(self, Self::Disabled) {
                    CheckinFailure::Disabled
                } else {
                    CheckinFailure::NotSupported
                });
                return report.settle(CheckinPhase::NotSupported, now);
            }
            Self::AlreadyCompleted => return checkin::already_completed(report, None),
            Self::AuthenticationExpired => CheckinFailure::AuthenticationExpired,
            Self::Challenge => {
                report.failure = Some(CheckinFailure::WafBlocked);
                return report.settle(CheckinPhase::BlockedByWaf, now);
            }
            Self::Network => CheckinFailure::NetworkFailure,
            Self::InvalidPayload => CheckinFailure::Unknown {
                detail: "the Sub2API panel returned an invalid check-in response".into(),
            },
            Self::Rejected(status) => CheckinFailure::ProviderRejected {
                code: Some(format!("HTTP_{status}")),
                message: format!("Sub2API check-in returned HTTP {status}"),
            },
        };
        report.failed(failure, now)
    }
}

fn report(account_id: &AccountId) -> CheckinReport {
    CheckinReport::requested(
        "sub2api",
        account_id.clone(),
        chrono::Utc::now().timestamp(),
    )
}
