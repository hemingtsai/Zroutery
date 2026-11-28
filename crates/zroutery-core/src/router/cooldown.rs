//! Time-bounded rate limits are availability gates, not model-health failures.

use std::time::{Duration, Instant};

use super::Router;
use crate::config::{ModelEntry, ProviderConfig};

impl Router {
    /// Operator-requested cooldown: stop sending to this model until the
    /// window expires (a manual trip, "trip this model for N minutes").
    ///
    /// A manual trip is a decision, not an observation, so it is kept as a
    /// gate and never spends breaker evidence: the breaker's failure counters,
    /// error-rate totals and half-open permits are untouched, and expiry
    /// simply re-admits the model with the health it had. [`Router::reset`]
    /// clears the window early. A second trip extends rather than resets, the
    /// way every other gate here treats a longer known window.
    pub fn trip_model(&self, model_id: &str, secs: u64) {
        let Some(until) = Instant::now().checked_add(Duration::from_secs(secs)) else {
            return;
        };
        crate::sync::lock(&self.manual_gates)
            .entry(model_id.to_string())
            .and_modify(|previous| *previous = (*previous).max(until))
            .or_insert(until);
    }

    /// Remaining manual cooldown for a model, if any. Reading this also drops
    /// an elapsed window, but never touches breaker evidence.
    pub fn manual_cooldown_remaining(&self, model_id: &str) -> Option<Duration> {
        let now = Instant::now();
        let mut gates = crate::sync::lock(&self.manual_gates);
        match gates.get(model_id).copied() {
            Some(until) if until > now => Some(until.saturating_duration_since(now)),
            Some(_) => {
                gates.remove(model_id);
                None
            }
            None => None,
        }
    }

    pub(super) fn extend_model_gate(&self, provider: &str, model: &str, wait: Duration) {
        let Some(until) = Instant::now().checked_add(wait) else {
            return;
        };
        crate::sync::lock(&self.model_gates)
            .entry((provider.to_string(), model.to_string()))
            .and_modify(|previous| *previous = (*previous).max(until))
            .or_insert(until);
    }

    /// Read-only availability check: consumes no half-open circuit permit.
    pub fn model_rate_limit_remaining(&self, provider: &str, model: &str) -> Option<Duration> {
        let now = Instant::now();
        let mut gates = crate::sync::lock(&self.model_gates);
        gates.retain(|_, until| *until > now);
        gates
            .get(&(provider.to_string(), model.to_string()))
            .map(|until| until.saturating_duration_since(now))
    }

    /// A default credential's window cannot block independently selected Keys.
    pub(super) fn default_model_rate_limit(
        &self,
        model: &ModelEntry,
        provider: &ProviderConfig,
    ) -> Option<Duration> {
        if provider
            .accounts
            .iter()
            .any(|account| !account.inference_keys.is_empty())
        {
            return None;
        }
        self.model_rate_limit_remaining(&provider.id, &model.exposed_id())
    }

    pub(super) fn rate_limited_pool(
        &self,
        registry: &crate::registry::Registry,
        members: &[&ModelEntry],
        scope: String,
    ) -> crate::error::Error {
        let waits: Option<Vec<_>> = members
            .iter()
            .map(|model| {
                let provider = registry.provider_of(model).ok()?;
                self.default_model_rate_limit(model, provider)
            })
            .collect();
        match waits.and_then(|waits| waits.into_iter().min()) {
            Some(retry_after) => crate::error::Error::RateLimited { scope, retry_after },
            None => crate::error::Error::NoCandidate(scope),
        }
    }
}

pub(super) fn remaining_secs(wait: Duration) -> u64 {
    wait.as_secs()
        .saturating_add(u64::from(wait.subsec_nanos() > 0))
}
