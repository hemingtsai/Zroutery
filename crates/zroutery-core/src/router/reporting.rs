//! Writing health back: observations, circuit state, and the counters everything else reads.

use std::time::{Duration, Instant};

use super::candidate::ModelHealth;
use super::helpers::classification_trace_label;
use super::tiers::HealthState;
use super::Router;
use crate::circuit_breaker::CircuitState;
use crate::config::RoutingConfig;
use crate::error::Error;
use crate::failure::{ClassifiedFailure, FailureClass};

/// Shortest provider gate for an empty upstream wallet.
///
/// The circuit breaker's timeout is tuned for transient faults, where a minute
/// is a long time. A wallet stays empty until it is topped up, so retrying it
/// on that timescale only spends requests: five minutes is the floor, and a
/// longer configured cooldown still wins.
const BALANCE_GATE_FLOOR: Duration = Duration::from_secs(300);

impl Router {
    /// Apply a canonical classified failure to the legacy health/circuit view.
    ///
    /// Observation and circuit accounting intentionally use separate impact
    /// bits. For example, a rate limit degrades observations but must not open
    /// the circuit; missing keys and local configuration failures do neither.
    pub fn report_classified_failure(
        &self,
        model_id: &str,
        failure: &ClassifiedFailure,
        routing: &RoutingConfig,
    ) {
        self.update_classified_health(model_id, failure, routing, None);
    }

    pub(super) fn update_classified_health(
        &self,
        model_id: &str,
        failure: &ClassifiedFailure,
        routing: &RoutingConfig,
        safe_message: Option<String>,
    ) {
        if !failure.affects_observation() && !failure.affects_circuit() {
            // A local failure (for example a missing secret) carries no evidence
            // about the model, so it must not create a health row. It is still a
            // terminal outcome for the attempt, so any half-open probe permit it
            // claimed is returned here. Otherwise the breaker stays HalfOpen with
            // no permit and cannot send again.
            self.release_half_open_permit(model_id);
            return;
        }
        let mut health = crate::sync::lock(&self.health);
        // A configuration hot swap reaches a model that already has a health
        // row through the routing config this report carries; a per-model
        // override reaches it through the override table rebuilt at the same
        // swap, so a tuned model never opens its breaker on the global cooldown.
        let breaker_config = self.breaker_config_for(model_id, routing);
        let h = health
            .entry(model_id.to_string())
            .or_insert_with(|| HealthState::new(breaker_config.clone()));
        h.breaker.set_config(breaker_config);
        if failure.affects_circuit() {
            h.breaker.record_failure();
        } else {
            // A neutral failure (rate limit, authentication, bad request) does
            // not change circuit health, but it does end the probe. Return the
            // permit so a later request can probe again instead of the model
            // being stuck at zero permits with no second cooldown. Turning the
            // rate limit into a circuit failure would be the wrong fix.
            h.breaker.release_half_open_permit();
        }
        if failure.affects_observation() || failure.affects_circuit() {
            h.total_failure += 1;
        }
        // Store only a fixed classification token for a caller-supplied
        // ClassifiedFailure. The legacy Error wrapper may provide its already
        // redacted `safe_message` explicitly below.
        h.last_error = Some(safe_message.unwrap_or_else(|| classification_trace_label(failure)));
    }

    /// Apply one canonical classified attempt to both router health views.
    /// This is the preferred adapter for a caller that has a provider id and
    /// owns the complete attempt result; it avoids separate classifiers and
    /// keeps circuit, observation, and stats decisions on one impact table.
    pub fn record_classified_attempt(
        &self,
        model_id: &str,
        provider_id: &str,
        failure: &ClassifiedFailure,
        routing: &RoutingConfig,
    ) {
        self.report_classified_failure(model_id, failure, routing);
        self.record_classified_failure(model_id, provider_id, failure);
        self.note_provider_gate(provider_id, failure, routing);
        if failure.class == FailureClass::RateLimit
            && !crate::sync::lock(&self.group_limited).contains(provider_id)
        {
            // The model gate lasts "the cooldown this model's breaker would
            // have used", which is the per-model override when one is set.
            let cooldown = self
                .breaker_config_for(model_id, routing)
                .timeout_secs
                .max(1);
            self.extend_model_gate(provider_id, model_id, Duration::from_secs(cooldown));
        }
    }

    /// Refresh the set of providers whose rate limit covers every model.
    ///
    /// Called when the configuration is built or swapped. This set applies
    /// only to 429s; wallet gates also belong to ordinary paid providers and
    /// must survive a configuration save.
    pub fn set_group_limited_providers(&self, ids: impl IntoIterator<Item = String>) {
        let ids: std::collections::HashSet<String> = ids.into_iter().collect();
        *crate::sync::lock(&self.group_limited) = ids;
    }

    /// Rebuild the per-model breaker overrides from a configuration.
    ///
    /// Called where the configuration is swapped, next to the other router
    /// syncs. Report paths carry only the global `RoutingConfig`, so without
    /// this table a model tuned to a longer cooldown would open its breaker on
    /// the global one. Credential- and provider-scoped windows deliberately
    /// keep reading the global config: one model's tuning must not decide how
    /// long its siblings or its credentials stop serving.
    pub fn set_model_breaker_overrides(
        &self,
        models: &[crate::config::ModelEntry],
        global: &crate::circuit_breaker::CircuitBreakerConfig,
    ) {
        let overrides: std::collections::HashMap<
            String,
            crate::circuit_breaker::CircuitBreakerConfig,
        > = models
            .iter()
            .map(|model| (model.exposed_id(), model.effective_breaker(global)))
            .collect();
        *crate::sync::lock(&self.breaker_overrides) = overrides;
    }

    /// The breaker tunables a health row for `model_id` must use: the
    /// per-model override when one is configured, otherwise the global the
    /// caller carries.
    pub(super) fn breaker_config_for(
        &self,
        model_id: &str,
        routing: &RoutingConfig,
    ) -> crate::circuit_breaker::CircuitBreakerConfig {
        crate::sync::lock(&self.breaker_overrides)
            .get(model_id)
            .cloned()
            .unwrap_or_else(|| routing.circuit_breaker.clone())
    }

    /// Drop provider gates only when the provider itself is removed.
    pub fn retain_providers(&self, known: impl Fn(&str) -> bool) {
        crate::sync::lock(&self.provider_gates).retain(|id, _| known(id));
        crate::sync::lock(&self.model_gates).retain(|(provider, _), _| known(provider));
        crate::sync::lock(&self.key_rate_limit_gates).retain(|(provider, _, _), _| known(provider));
        self.retain_wallet_providers(&known);
    }

    /// Forget credential-scoped cooldowns for one inference key whose secret
    /// changed.
    ///
    /// Router gates are keyed by `(provider, account, key.id)`, not by the
    /// secret's reference. A rekey keeps that identity — publication writes the
    /// replacement under a fresh reference and repoints the key — so evidence
    /// gathered against the old secret would otherwise keep gating the new
    /// one: an authentication cooldown would outlive the credential it
    /// describes, and a key-level 429 window would answer locally for a secret
    /// the upstream never saw.
    ///
    /// Only the credential gates are dropped. An empty-wallet latch is a fact
    /// about the wallet, not about the secret, so a rekey must not release it;
    /// the operator releases that after topping up. Sibling keys are separate
    /// identities and keep their own windows.
    pub fn invalidate_key_cooldowns(&self, provider: &str, account: &str, key: &str) {
        let id = (provider.to_string(), account.to_string(), key.to_string());
        crate::sync::lock(&self.key_gates).remove(&id);
        crate::sync::lock(&self.key_rate_limit_gates).remove(&id);
    }

    /// Operator-requested retry after replenishing funds or resolving a limit.
    pub fn reset_provider_gate(&self, provider_id: &str) {
        crate::sync::lock(&self.provider_gates).remove(provider_id);
        crate::sync::lock(&self.model_gates).retain(|(provider, _), _| provider != provider_id);
        crate::sync::lock(&self.account_gates).retain(|(provider, _), _| provider != provider_id);
        crate::sync::lock(&self.key_gates).retain(|(provider, _, _), _| provider != provider_id);
        crate::sync::lock(&self.key_rate_limit_gates)
            .retain(|(provider, _, _), _| provider != provider_id);
    }

    /// Credential failures belong to the wallet/key, not to the shared model
    /// circuit. Retain their classified statistics without blocking healthy
    /// credentials serving exactly the same exposed model.
    pub fn record_candidate_failure(
        &self,
        candidate: &super::Candidate,
        failure: &ClassifiedFailure,
        routing: &RoutingConfig,
    ) {
        let Some(credential) = &candidate.credential else {
            self.record_classified_attempt(
                candidate.model_id(),
                &candidate.provider.id,
                failure,
                routing,
            );
            return;
        };
        let cooldown = routing.circuit_breaker.timeout_secs.max(1);
        match failure.class {
            FailureClass::BalanceExhausted => {
                self.hold_empty_wallet(&candidate.provider.id, Some(&credential.account_id), None);
            }
            FailureClass::Authentication | FailureClass::RateLimit => {
                let key = (
                    candidate.provider.id.clone(),
                    credential.account_id.clone(),
                    credential.key_id.clone(),
                );
                let cooldown = if failure.class == FailureClass::Authentication {
                    cooldown.max(BALANCE_GATE_FLOOR.as_secs())
                } else {
                    cooldown
                };
                let until = Instant::now() + Duration::from_secs(cooldown);
                if failure.class == FailureClass::RateLimit {
                    crate::sync::lock(&self.key_rate_limit_gates)
                        .entry(key.clone())
                        .and_modify(|old| *old = (*old).max(until))
                        .or_insert(until);
                }
                crate::sync::lock(&self.key_gates)
                    .entry(key)
                    .and_modify(|old| *old = (*old).max(until))
                    .or_insert(until);
            }
            _ => {
                self.record_classified_attempt(
                    candidate.model_id(),
                    &candidate.provider.id,
                    failure,
                    routing,
                );
                return;
            }
        }
        self.release_half_open_permit(candidate.model_id());
        self.stats_store.record_classified_failure(
            candidate.model_id(),
            &candidate.provider.id,
            failure.class,
        );
    }

    pub fn is_account_gated(&self, provider: &str, account: &str) -> bool {
        if self.wallet_held(provider, Some(account), None) {
            return true;
        }
        let mut gates = crate::sync::lock(&self.account_gates);
        gates.retain(|_, until| *until > Instant::now());
        gates.contains_key(&(provider.to_string(), account.to_string()))
    }

    pub fn is_key_gated(&self, provider: &str, account: &str, key: &str) -> bool {
        if self.wallet_held(provider, Some(account), Some(key)) {
            return true;
        }
        let mut gates = crate::sync::lock(&self.key_gates);
        gates.retain(|_, until| *until > Instant::now());
        gates.contains_key(&(provider.to_string(), account.to_string(), key.to_string()))
    }

    /// Remaining cooldown for one explicit inference key. Reading this value
    /// also removes elapsed rows, but never consumes a circuit probe permit.
    pub(crate) fn key_rate_limit_remaining(
        &self,
        provider: &str,
        account: &str,
        key: &str,
    ) -> Option<Duration> {
        let now = Instant::now();
        let id = (provider.to_string(), account.to_string(), key.to_string());
        let mut gates = crate::sync::lock(&self.key_rate_limit_gates);
        match gates.get(&id).copied() {
            Some(until) if until > now => Some(until.saturating_duration_since(now)),
            Some(_) => {
                gates.remove(&id);
                None
            }
            None => None,
        }
    }

    pub fn allow_candidate_request(&self, candidate: &super::Candidate) -> bool {
        self.credential_available(candidate) && self.allow_request(candidate.model_id())
    }

    /// Read-only send planning check; unlike allow_request it claims no probe.
    pub fn credential_available(&self, candidate: &super::Candidate) -> bool {
        if let Some(credential) = &candidate.credential {
            if self.is_account_gated(&candidate.provider.id, &credential.account_id)
                || self.is_key_gated(
                    &candidate.provider.id,
                    &credential.account_id,
                    &credential.key_id,
                )
            {
                return false;
            }
        } else if self
            .model_rate_limit_remaining(&candidate.provider.id, candidate.model_id())
            .is_some()
        {
            return false;
        }
        !self.is_provider_gated(&candidate.provider.id)
    }

    pub fn should_fallback_candidate(
        &self,
        candidate: &super::Candidate,
        failure: &ClassifiedFailure,
    ) -> bool {
        failure.fallbackable()
            || (candidate.credential.is_some() && failure.class == FailureClass::Authentication)
    }

    pub fn retain_credentials(&self, config: &crate::config::AppConfig) {
        crate::sync::lock(&self.account_gates).retain(|(provider, account), _| {
            config
                .provider(provider)
                .is_some_and(|p| p.accounts.iter().any(|a| &a.account_id == account))
        });
        crate::sync::lock(&self.key_gates).retain(|(provider, account, key), _| {
            config.provider(provider).is_some_and(|p| {
                p.accounts.iter().any(|a| {
                    &a.account_id == account && a.inference_keys.iter().any(|k| &k.id == key)
                })
            })
        });
        crate::sync::lock(&self.key_rate_limit_gates).retain(|(provider, account, key), _| {
            config.provider(provider).is_some_and(|p| {
                p.accounts.iter().any(|a| {
                    &a.account_id == account && a.inference_keys.iter().any(|k| &k.id == key)
                })
            })
        });
    }

    /// Is this provider's shared cooldown still running?
    ///
    /// Consumes nothing — unlike [`Self::allow_request`] it never claims a
    /// half-open probe — so eligibility filtering can ask it freely. An
    /// elapsed window is dropped as it is read.
    pub fn is_provider_gated(&self, provider_id: &str) -> bool {
        if self.wallet_held(provider_id, None, None) {
            return true;
        }
        let now = Instant::now();
        let mut gates = crate::sync::lock(&self.provider_gates);
        match gates.get(provider_id) {
            Some(until) if now < *until => true,
            Some(_) => {
                // The window elapsed; drop the row so the map does not retain
                // every provider that was ever rate limited.
                gates.remove(provider_id);
                false
            }
            None => false,
        }
    }

    /// Open the provider-wide gate for a failure that makes the whole provider
    /// unusable, not only the model that answered.
    ///
    /// Two failures qualify, for different reasons:
    ///
    /// * A rate limit on a provider configured as group-limited: the shared
    ///   quota covers every model it serves, so the gate blocks the provider
    ///   for the cooldown the circuit breaker would have used. When the window
    ///   elapses the next request probes normally; a still-exhausted quota
    ///   answers 429 again and reopens it.
    /// * An empty upstream wallet ([`FailureClass::BalanceExhausted`]): no
    ///   model on that provider can be paid for, so gating only the model that
    ///   happened to answer would let the next request spend another attempt on
    ///   a sibling and return the same 402. A wallet does not refill on the
    ///   circuit breaker's transient-fault timescale, so the gate lasts at
    ///   least [`BALANCE_GATE_FLOOR`]. After the window new traffic may try it
    ///   again; another payment failure reopens the gate.
    fn note_provider_gate(
        &self,
        provider_id: &str,
        failure: &ClassifiedFailure,
        routing: &RoutingConfig,
    ) {
        let cooldown = match failure.class {
            FailureClass::RateLimit => {
                if !crate::sync::lock(&self.group_limited).contains(provider_id) {
                    return;
                }
                routing.circuit_breaker.timeout_secs.max(1)
            }
            FailureClass::BalanceExhausted => {
                self.hold_empty_wallet(provider_id, None, None);
                return;
            }
            FailureClass::Capability
                if failure.status == Some(403)
                    && crate::sync::lock(&self.group_limited).contains(provider_id) =>
            {
                routing
                    .circuit_breaker
                    .timeout_secs
                    .max(BALANCE_GATE_FLOOR.as_secs())
            }
            _ => return,
        };
        let until = Instant::now() + Duration::from_secs(cooldown);
        crate::sync::lock(&self.provider_gates)
            .entry(provider_id.to_string())
            .and_modify(|previous| *previous = (*previous).max(until))
            .or_insert(until);
    }

    /// The transport must not retry earlier than an upstream's Retry-After.
    /// Carry it into the shared gate as well as returning it to the caller.
    pub fn note_candidate_retry_after(&self, candidate: &super::Candidate, error: &Error) {
        if error.classified().class != FailureClass::RateLimit {
            return;
        }
        let Error::Upstream {
            retry_after: Some(wait),
            ..
        } = error
        else {
            return;
        };
        self.note_candidate_rate_limit_wait(candidate, *wait);
    }

    /// Extend the exact availability scope; a shorter observation never resets
    /// an already-known longer window.
    pub fn note_candidate_rate_limit_wait(&self, candidate: &super::Candidate, wait: Duration) {
        let Some(until) = Instant::now().checked_add(wait) else {
            return;
        };
        if let Some(credential) = &candidate.credential {
            let key = (
                candidate.provider.id.clone(),
                credential.account_id.clone(),
                credential.key_id.clone(),
            );
            crate::sync::lock(&self.key_gates)
                .entry(key.clone())
                .and_modify(|previous| *previous = (*previous).max(until))
                .or_insert(until);
            crate::sync::lock(&self.key_rate_limit_gates)
                .entry(key)
                .and_modify(|previous| *previous = (*previous).max(until))
                .or_insert(until);
        } else if crate::sync::lock(&self.group_limited).contains(&candidate.provider.id) {
            crate::sync::lock(&self.provider_gates)
                .entry(candidate.provider.id.clone())
                .and_modify(|previous| *previous = (*previous).max(until))
                .or_insert(until);
        } else {
            self.extend_model_gate(&candidate.provider.id, candidate.model_id(), wait);
        }
    }

    /// Alias for [`Self::record_classified_attempt`] used by report-oriented
    /// adapters.
    pub fn report_classified_attempt(
        &self,
        model_id: &str,
        provider_id: &str,
        failure: &ClassifiedFailure,
        routing: &RoutingConfig,
    ) {
        self.record_classified_attempt(model_id, provider_id, failure, routing);
    }

    /// Record a canonical failure in observation/statistics stores without
    /// touching the legacy circuit breaker. The caller can pair this with
    /// [`Self::report_classified_failure`] when it owns both health views.
    ///
    /// Circuit *health* is untouched, but a failure that does not affect the
    /// circuit still terminates an in-flight attempt, so any half-open probe
    /// permit that attempt claimed is returned. This is idempotent and is what
    /// keeps a neutral failure from parking the model in `HalfOpen` with no
    /// permit.
    pub fn record_classified_failure(
        &self,
        model_id: &str,
        provider_id: &str,
        failure: &ClassifiedFailure,
    ) {
        if !failure.affects_circuit() {
            self.release_half_open_permit(model_id);
        }
        if failure.affects_observation() {
            self.observations.record_failure(model_id, provider_id);
        }
        self.stats_store
            .record_classified_failure(model_id, provider_id, failure.class);
    }

    pub fn report_success(&self, model_id: &str, latency_ms: u64, routing: &RoutingConfig) {
        let mut health = crate::sync::lock(&self.health);
        let breaker_config = self.breaker_config_for(model_id, routing);
        let h = health
            .entry(model_id.to_string())
            .or_insert_with(|| HealthState::new(breaker_config.clone()));
        h.breaker.set_config(breaker_config);
        h.breaker.record_success();
        h.total_success += 1;
        h.last_error = None;
        h.avg_latency_ms = if h.avg_latency_ms == 0.0 {
            latency_ms as f64
        } else {
            h.avg_latency_ms * 0.7 + latency_ms as f64 * 0.3
        };
    }

    pub fn report_failure(&self, model_id: &str, error: &Error, routing: &RoutingConfig) {
        // Keep the legacy Error-shaped API, but make the canonical classified
        // result the sole input to every health decision.
        let failure = error.classified();
        self.update_classified_health(model_id, &failure, routing, Some(error.safe_message()));
    }

    /// Whether a request may actually be sent to this model.
    ///
    /// This is the router-level wrapper around [`CircuitBreaker::allow_request`].
    /// It is called by the pipeline right before an upstream send, so half-open
    /// probes are limited to one in flight per model. A manual trip refuses
    /// here too: the operator's window outranks the breaker, which is why it is
    /// checked before the breaker is even consulted.
    pub fn allow_request(&self, model_id: &str) -> bool {
        if self.manual_cooldown_remaining(model_id).is_some() {
            return false;
        }
        let health = crate::sync::lock(&self.health);
        match health.get(model_id) {
            Some(h) => h.breaker.allow_request(),
            // Models without health data are new and therefore closed.
            None => true,
        }
    }

    /// [`Self::allow_request`] plus the provider's shared rate-limit gate.
    ///
    /// A provider whose quota is exhausted refuses every model it serves, so
    /// the send-time check has to see the gate the per-model breaker knows
    /// nothing about.
    pub fn allow_request_for(&self, model_id: &str, provider_id: &str) -> bool {
        !self.is_provider_gated(provider_id)
            && self
                .model_rate_limit_remaining(provider_id, model_id)
                .is_none()
            && self.allow_request(model_id)
    }

    /// Release a half-open probe permit after a rectifier retry.
    pub fn release_half_open_permit(&self, model_id: &str) {
        let health = crate::sync::lock(&self.health);
        if let Some(h) = health.get(model_id) {
            h.breaker.release_half_open_permit();
        }
    }

    /// Record a successful request outcome in the observation store.
    ///
    /// Updates both latency and health signals for the given model/provider pair.
    /// The pipeline calls this alongside [`report_success`] so that the policy
    /// scorer can use runtime observations instead of legacy EWMA values.
    pub fn record_outcome(
        &self,
        model_id: &str,
        provider_id: &str,
        latency_ms: f64,
        ttft_ms: Option<f64>,
    ) {
        self.observations
            .record_success(model_id, provider_id, latency_ms, ttft_ms);
    }

    /// Record a failed request outcome in the observation store.
    ///
    /// Updates the health signal for the given model/provider pair. The pipeline
    /// calls this alongside [`report_failure`] so that the policy scorer can use
    /// runtime observations instead of legacy circuit-breaker state.
    pub fn record_failure(&self, model_id: &str, provider_id: &str) {
        self.observations.record_failure(model_id, provider_id);
    }

    /// Record a classified outcome in both observation and stats stores.
    ///
    /// On success, both stores receive latency and TTFT data. On failure, the
    /// classification determines whether the observation store is updated (client
    /// errors are skipped), while the stats store always records the failure class.
    pub fn record_classified_outcome(
        &self,
        model_id: &str,
        provider_id: &str,
        latency_ms: f64,
        ttft_ms: Option<f64>,
        success: bool,
        failure_class: Option<crate::failure::FailureClass>,
    ) {
        if success {
            self.observations
                .record_success(model_id, provider_id, latency_ms, ttft_ms);
            self.stats_store
                .record_success(model_id, provider_id, latency_ms, ttft_ms);
        } else if let Some(class) = failure_class {
            // Compatibility shape for existing pipeline callers. The class is
            // already canonical; constructing the envelope here avoids a
            // second status/body classifier while routing the actual impact
            // through the same adapter as `ClassifiedFailure` callers.
            let failure = ClassifiedFailure {
                class,
                status: None,
                message: String::new(),
                impact: class.impact(),
            };
            self.record_classified_failure(model_id, provider_id, &failure);
        }
    }

    /// Canonical-failure variant for callers that already performed structural
    /// classification. It intentionally shares the same observation/statistics
    /// path as the legacy class-shaped compatibility method above.
    pub fn record_classified_failure_outcome(
        &self,
        model_id: &str,
        provider_id: &str,
        failure: &ClassifiedFailure,
    ) {
        self.record_classified_failure(model_id, provider_id, failure);
    }

    /// Clear circuit breaker state for one model (GUI "retry now").
    ///
    /// This is also the early exit from a manual trip: the window is a gate
    /// beside the breaker, so releasing the model means dropping both.
    pub fn reset(&self, model_id: &str) {
        crate::sync::lock(&self.model_gates).retain(|(_, model), _| model != model_id);
        crate::sync::lock(&self.manual_gates).remove(model_id);
        let mut health = crate::sync::lock(&self.health);
        if let Some(h) = health.get_mut(model_id) {
            h.breaker.reset();
            h.last_error = None;
        }
    }

    /// Push a routing config's circuit-breaker tunables onto every existing
    /// health row.
    ///
    /// Health rows are keyed by model id and outlive a configuration reload, and
    /// the breaker used to copy its parameters only when the row was first
    /// created. A saved threshold, success threshold or cooldown therefore had no
    /// effect on a model that had ever been seen. This makes the new parameters
    /// take effect for those rows too. The recorded evidence is preserved:
    /// counts, error-rate totals and the `Open`/`HalfOpen` state are kept, so a
    /// config change never resets a tripped breaker behind the operator's back.
    ///
    /// Each row receives its own effective tunables: the per-model override
    /// when the override table has one for it, the global otherwise.
    pub fn apply_routing_config(&self, routing: &RoutingConfig) {
        let mut health = crate::sync::lock(&self.health);
        for (id, h) in health.iter_mut() {
            h.breaker.set_config(self.breaker_config_for(id, routing));
        }
    }

    /// Drop health entries for models that no longer exist.
    ///
    /// Called when the configuration changes: without this the map only ever
    /// grew, and entries for deleted models kept showing up in the GUI snapshot
    /// for as long as the process lived. History that still matters survives —
    /// a re-added model id simply starts fresh, like a new install would.
    pub fn retain_models(&self, known: impl Fn(&str) -> bool) {
        crate::sync::lock(&self.model_gates).retain(|(_, model), _| known(model));
        crate::sync::lock(&self.manual_gates).retain(|id, _| known(id));
        let mut health = crate::sync::lock(&self.health);
        health.retain(|id, _| known(id));
    }

    pub fn is_cooling(&self, model_id: &str) -> bool {
        crate::sync::lock(&self.health)
            .get(model_id)
            .map(|h| h.breaker.state() == CircuitState::Open)
            .unwrap_or(false)
    }

    /// Read-only check: is the circuit breaker in Open state?
    ///
    /// Unlike [`allow_request`], this does not consume half-open probe permits
    /// and is safe to call during eligibility filtering where side effects are
    /// not desired. This is the raw state, including an Open breaker whose
    /// cooldown has already elapsed; eligibility filtering wants
    /// [`Self::is_circuit_blocked`] instead.
    pub fn is_circuit_open(&self, model_id: &str) -> bool {
        crate::sync::lock(&self.health)
            .get(model_id)
            .map(|h| h.breaker.state() == CircuitState::Open)
            .unwrap_or(false)
    }

    /// Read-only check: would the router refuse a request to this model right
    /// now?
    ///
    /// This is [`Self::is_circuit_open`] narrowed to the part of the Open state
    /// that is still serving its cooldown. Once the configured timeout has
    /// elapsed the breaker is ready to admit a half-open probe, so eligibility
    /// filtering must treat the model as available — rejecting it here would
    /// keep the model out forever because the Open → HalfOpen transition only
    /// happens inside [`Self::allow_request`]. The single probe permit is still
    /// claimed atomically at the point of send, so this predicate is a
    /// classification, not a reservation.
    ///
    /// A manual trip blocks here too: eligibility filtering asks "may this
    /// model serve at all", and an operator's window answers no regardless of
    /// what the breaker's own state machine is doing underneath.
    pub fn is_circuit_blocked(&self, model_id: &str) -> bool {
        if self.manual_cooldown_remaining(model_id).is_some() {
            return true;
        }
        crate::sync::lock(&self.health)
            .get(model_id)
            .map(|h| h.breaker.state() == CircuitState::Open && !h.breaker.can_probe())
            .unwrap_or(false)
    }

    pub fn health_snapshot(&self) -> Vec<ModelHealth> {
        let now = Instant::now();
        let rate_limits: std::collections::HashMap<String, u64> = {
            let mut gates = crate::sync::lock(&self.model_gates);
            gates.retain(|_, until| *until > now);
            gates
                .iter()
                .map(|((_, model), until)| {
                    (
                        model.clone(),
                        super::cooldown::remaining_secs(until.saturating_duration_since(now)),
                    )
                })
                .collect()
        };
        let health = crate::sync::lock(&self.health);
        let mut out: Vec<ModelHealth> = health
            .iter()
            .map(|(id, h)| {
                let state = h.breaker.state();
                let rate_limit_remaining_secs = rate_limits.get(id).copied().unwrap_or_default();
                let manual_cooldown_remaining_secs = super::cooldown::remaining_secs(
                    self.manual_cooldown_remaining(id).unwrap_or_default(),
                );
                ModelHealth {
                    model_id: id.clone(),
                    state,
                    consecutive_failures: h.breaker.consecutive_failures(),
                    total_success: h.total_success,
                    total_failure: h.total_failure,
                    avg_latency_ms: h.avg_latency_ms,
                    cooldown_remaining_secs: h
                        .breaker
                        .open_remaining_secs()
                        .max(rate_limit_remaining_secs)
                        .max(manual_cooldown_remaining_secs),
                    rate_limit_remaining_secs,
                    manual_cooldown_remaining_secs,
                    last_error: h.last_error.clone(),
                }
            })
            .collect();
        // A manual trip is an operator decision and may land on a model that
        // has never served traffic, so no health row exists for it yet. The
        // dashboard must still see the window it just opened: emit a row for
        // every manual gate without one, carrying no breaker evidence.
        let seen: std::collections::HashSet<&str> =
            out.iter().map(|row| row.model_id.as_str()).collect();
        let manual: Vec<String> = {
            let mut gates = crate::sync::lock(&self.manual_gates);
            gates.retain(|_, until| *until > now);
            gates
                .keys()
                .filter(|id| !seen.contains(id.as_str()))
                .cloned()
                .collect()
        };
        for id in manual {
            let manual_cooldown_remaining_secs = super::cooldown::remaining_secs(
                self.manual_cooldown_remaining(&id).unwrap_or_default(),
            );
            out.push(ModelHealth {
                model_id: id,
                state: CircuitState::Closed,
                consecutive_failures: 0,
                total_success: 0,
                total_failure: 0,
                avg_latency_ms: 0.0,
                cooldown_remaining_secs: manual_cooldown_remaining_secs,
                rate_limit_remaining_secs: 0,
                manual_cooldown_remaining_secs,
                last_error: None,
            });
        }
        out.sort_by(|a, b| a.model_id.cmp(&b.model_id));
        out
    }
}
