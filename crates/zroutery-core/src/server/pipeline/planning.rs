//! Request-wide policy, admission, candidate selection, and credential expansion.

use std::borrow::Cow;
use std::sync::Arc;

use axum::http::HeaderMap;
use axum::response::Response;
use serde_json::Value;

use super::budget::classifier_admission_scopes;
use super::client::build_client_context;
#[cfg(feature = "ml")]
use super::ml_rank::apply_ml_ranking;
use super::rejection::reject;
use super::{
    anthropic_native, budget, credentials, effort, error_response, responses_native,
    AdmissionGuard, AppState, TRACE_TARGET,
};
use crate::budget::{BudgetScope, Verdict};
use crate::error::Error;
use crate::ir::{ChatRequest, Dialect};
#[cfg(feature = "ml")]
use crate::ml::ShadowInput;
use crate::policy::{self, ClientContext, RouteDecision, RoutingPolicy};
use crate::query::RequestKind;
use crate::registry::{Registry, Resolution};
use crate::router::Candidate;

/// A plan ready to dispatch, with admission held until settlement.
pub(super) struct PlannedRequest {
    pub(super) plan: Vec<Candidate>,
    pub(super) routing_decision: Option<RouteDecision>,
    pub(super) admission: AdmissionGuard,
    pub(super) codex_auto_enabled: bool,
    #[cfg(feature = "ml")]
    pub(super) shadow_input: Option<ShadowInput>,
}

/// Record a refusal here, before dropping any permits held by this stage.
pub(super) async fn plan_request(
    state: &Arc<AppState>,
    dialect: Dialect,
    headers: &HeaderMap,
    req: &ChatRequest,
    registry: &Registry,
    kind: RequestKind,
    review_scopes: &[BudgetScope],
) -> Result<PlannedRequest, Box<Response>> {
    let config = registry.config();
    // Build task profile and client context for policy resolution.
    let task_profile = policy::TaskProfile::from_request(req);
    let header_pairs: Vec<(&str, &str)> = headers
        .iter()
        .filter_map(|(name, value)| {
            let val = value.to_str().ok()?;
            Some((name.as_str(), val))
        })
        .collect();
    let client_ctx = build_client_context(headers, &req.model, &header_pairs);
    let policy_config = &config.routing.policies;
    let matched_policy = resolve_policy(policy_config, &client_ctx, &task_profile);

    let registry = match state.upstream_sessions.thread_registry(req, registry) {
        Ok(registry) => registry,
        Err(error) => {
            reject(
                Arc::clone(state),
                dialect,
                req.stream,
                kind,
                &req.model,
                &req.client_headers,
                &error,
            );
            return Err(Box::new(error_response(dialect, &error)));
        }
    };
    if kind.is_main() {
        if let Ok(resolution) = registry.resolve(&req.model) {
            if let Err(error) = anthropic_native::validate_resolution(req, &registry, &resolution) {
                reject(
                    Arc::clone(state),
                    dialect,
                    req.stream,
                    kind,
                    &req.model,
                    &req.client_headers,
                    &error,
                );
                return Err(Box::new(error_response(dialect, &error)));
            }
        }
        let fallback = matched_policy
            .as_ref()
            .map(|policy| &policy.fallback)
            .unwrap_or(&policy::PolicyFallback::Reject);
        if let Err(error) = anthropic_native::validate_scope(req, &registry, fallback) {
            reject(
                Arc::clone(state),
                dialect,
                req.stream,
                kind,
                &req.model,
                &req.client_headers,
                &error,
            );
            return Err(Box::new(error_response(dialect, &error)));
        }
        if let Err(error) = effort::validate_scope(req, &registry, fallback) {
            reject(
                Arc::clone(state),
                dialect,
                req.stream,
                kind,
                &req.model,
                &req.client_headers,
                &error,
            );
            return Err(Box::new(error_response(dialect, &error)));
        }
    }
    let registry = effort::registry_for(req, &registry);
    let registry = responses_native::registry_for(req, &registry);
    // Independent permission requests may be translated into SystemOne state.
    // Embedded server review remains main traffic and retains the native wire.
    let registry = if kind.is_main() {
        anthropic_native::registry_for(req, &registry)
    } else {
        registry
    };
    let config = registry.config();

    // Admission permits for every budgeted scope this request occupies. Taken
    // before the budget check and held until the request settles: the streaming
    // path moves the guard into the body stream, because that response outlives
    // this function, and every other path drops it after the terminal
    // transition has charged the ledger.
    let admission: AdmissionGuard;

    let (plan, routing_decision) = match kind {
        RequestKind::Main => {
            // Fallback Contract:
            //
            // 1. POLICY FALLBACK (before any request is sent):
            //    - Escalation/degradation happens at the candidate selection level
            //    - No upstream request has been made yet
            //    - Safe to try any eligible candidate
            //
            // 2. TRANSPORT RETRY (after request sent, before streaming output):
            //    - Connection failure or timeout before first token
            //    - Can retry same candidate or failover to next
            //    - Rectifier cascade applies here
            //
            // 3. NO FALLBACK (after streaming output has been sent to client):
            //    - Once tokens have been sent to the client
            //    - Once tool calls have been executed
            //    - Once terminal events have been sent
            //    - The response cannot be transparently retried
            let result = match registry.resolve(&req.model) {
                Ok(resolution) => {
                    match responses_native::validate_resolution(req, &registry, &resolution) {
                        Ok(()) => budget::apply_budgets_with_scopes(
                            state,
                            &registry,
                            resolution,
                            review_scopes,
                        )
                        .await
                        .and_then(|(resolution, guard)| {
                            // Resolution::Direct skips policy: the client named an exact
                            // model, so policy filtering would be surprising.
                            // Resolution::Tier uses policy-aware routing when a policy is
                            // resolved (via client profile, matchers, or default).
                            let planned = match &resolution {
                                Resolution::Direct(_) => state
                                    .router
                                    .plan(&registry, &resolution, &{
                                        let entry = match &resolution {
                                            Resolution::Direct(id) => registry.entry(id),
                                            _ => unreachable!(),
                                        };
                                        entry
                                            .and_then(|entry| registry.provider_of(entry))
                                            .map(|provider| {
                                                effort::direct_requirements(req, provider.dialect())
                                            })
                                            .unwrap_or_else(|_| req.required_capabilities.clone())
                                    })
                                    .map(|plan| (plan, None)),
                                Resolution::Tier(_) => match &matched_policy {
                                    Some(policy) => {
                                        let explicit = matches!(policy, Cow::Borrowed(_));
                                        tracing::debug!(
                                            target: TRACE_TARGET,
                                            policy_id = %policy.id,
                                            "using policy-aware routing"
                                        );
                                        let policy =
                                            responses_native::policy(req, &registry, policy);
                                        responses_native::plan(
                                            state,
                                            &registry,
                                            &resolution,
                                            req,
                                            &policy,
                                            &task_profile,
                                            explicit,
                                        )
                                        .map(
                                            |(plan, mut decision)| {
                                                decision.policy_id = policy.id.clone();
                                                decision.policy_revision.policy_id =
                                                    policy.id.clone();
                                                decision.policy_revision.policy_enabled =
                                                    policy.enabled;
                                                (plan, Some(decision))
                                            },
                                        )
                                    }
                                    None if req.responses_native_only => {
                                        responses_native::plan_without_policy(
                                            state,
                                            &registry,
                                            &resolution,
                                            req,
                                            &task_profile,
                                        )
                                        .map(|(plan, decision)| (plan, Some(decision)))
                                    }
                                    None => state
                                        .router
                                        .plan(&registry, &resolution, &req.required_capabilities)
                                        .map(|plan| (plan, None)),
                                },
                            };
                            planned.map(|(plan, decision)| (plan, decision, guard))
                        }),
                        Err(error) => Err(error),
                    }
                }
                Err(e) => Err(e),
            };
            match result {
                Ok((plan, decision, guard)) => {
                    admission = guard;
                    (plan, decision)
                }
                Err(e) => {
                    // Terminal before any candidate was tried: one record, one
                    // outcome, one canonical classification.
                    reject(
                        Arc::clone(state),
                        dialect,
                        req.stream,
                        kind,
                        &req.model,
                        &req.client_headers,
                        &e,
                    );
                    return Err(Box::new(error_response(dialect, &e)));
                }
            }
        }
        // The classifier pool is resolved directly: the model the client named
        // (e.g. `claude-opus-4-8[1m]`) is irrelevant to *which model judges*,
        // and may not even exist in the registry. The class (tier) budget is
        // deliberately not applied: the pool is not chosen by tier policy, so a
        // class budget neither degrades nor rejects a side request. That
        // exception is only for the class scope. Global and per-provider limits
        // are still spend limits, so every candidate whose provider (or the
        // global scope) is already used up is dropped before it can be sent.
        RequestKind::Side(_) => {
            let classifier = config.classifier.clone();
            match state.router.plan_classifier(&registry, &classifier) {
                Ok(plan) => {
                    // Admission before the check, exactly as for main traffic:
                    // a side request is real spend, and its permits cover every
                    // provider the pool could fail over to.
                    let guard = state
                        .admit(&classifier_admission_scopes(config, &plan))
                        .await;
                    let mut allowed = Vec::new();
                    let mut refusal: Option<String> = None;
                    for candidate in plan {
                        let provider_ids = [candidate.provider.id.clone()];
                        match state.classifier_budget_verdict(&provider_ids) {
                            Verdict::Allow => allowed.push(candidate),
                            Verdict::Reject { because } => {
                                tracing::warn!(
                                    target: TRACE_TARGET,
                                    requested_model = %req.model,
                                    candidate_model = candidate.model_id(),
                                    "classifier candidate skipped: {because}"
                                );
                                refusal.get_or_insert(because);
                            }
                            Verdict::Degrade { because, .. } => {
                                // The classifier pool has no cheaper tier to
                                // follow, so a degrade verdict can only mean
                                // "not this candidate".
                                tracing::warn!(
                                    target: TRACE_TARGET,
                                    requested_model = %req.model,
                                    candidate_model = candidate.model_id(),
                                    "classifier candidate skipped: {because}"
                                );
                                refusal.get_or_insert(because);
                            }
                        }
                    }
                    if allowed.is_empty() {
                        let e = Error::OverBudget(refusal.unwrap_or_else(|| {
                            "the classifier budget has no candidate left".to_string()
                        }));
                        reject(
                            Arc::clone(state),
                            dialect,
                            req.stream,
                            kind,
                            &req.model,
                            &req.client_headers,
                            &e,
                        );
                        return Err(Box::new(error_response(dialect, &e)));
                    }
                    admission = guard;
                    (allowed, None)
                }
                Err(e) => {
                    reject(
                        Arc::clone(state),
                        dialect,
                        req.stream,
                        kind,
                        &req.model,
                        &req.client_headers,
                        &e,
                    );
                    return Err(Box::new(error_response(dialect, &e)));
                }
            }
        }
    };

    let plan = match effort::filter(req, plan) {
        Ok(plan) => plan,
        Err(error) => {
            reject(
                Arc::clone(state),
                dialect,
                req.stream,
                kind,
                &req.model,
                &req.client_headers,
                &error,
            );
            return Err(Box::new(error_response(dialect, &error)));
        }
    };
    // Log a summary of the routing decision for diagnostics.
    if let Some(ref decision) = routing_decision {
        tracing::debug!(
            target: TRACE_TARGET,
            decision_id = %decision.decision_id,
            policy_id = %decision.policy_id,
            selected = ?decision.selected,
            candidates = decision.candidates.len(),
            fallback_chain = ?decision.fallback_chain,
            reason = ?decision.reason,
            "routing decision recorded"
        );
    }

    // shadow-block-begin
    // The decision-time snapshot: what the ML stack saw when the decision was
    // made.
    //
    // Built once, here, and shared. Both the shadow record and the ML ranking
    // read this same value, which is not an optimisation — if the two each built
    // their own snapshot they could disagree about a candidate set, and every
    // comparison between what production served and what the model would have
    // served would then be comparing two different questions.
    //
    // Taken after routing and before any attempt, so no observation a request
    // itself produced can leak into the features that judged it.
    //
    // Direct-resolution and classifier requests carry no routing decision and
    // therefore have no policy evidence to snapshot, so they are out of scope by
    // construction.
    //
    // Built only when something will read it. Feature extraction walks every
    // candidate and every observation, and a deployment with neither the shadow
    // nor an active model has no use for the result, so paying for it on every
    // request would be a cost for a record nothing would keep.
    // Built only when something will read it, and in the non-`ml` build there is
    // nothing that can: the shadow and the ranking are both behind the feature,
    // so the snapshot is not taken at all and no feature vector is extracted.
    #[cfg(feature = "ml")]
    let decision_snapshot = if state.shadow().enabled() || state.ml_routing().is_attached() {
        routing_decision.as_ref().map(|decision| {
            ShadowInput::from_policy_plan(
                state.router().observations(),
                &state.router().stats_store,
                &plan,
                decision,
                &task_profile,
                req.messages.len(),
            )
        })
    } else {
        None
    };
    #[cfg(feature = "ml")]
    let shadow_input = decision_snapshot.clone();
    // shadow-block-end

    // ml-ranking-block-begin
    // The learned model re-orders the executable plan.
    //
    // Placement is deliberate. Eligibility, the circuit breaker and the attempt
    // cap have already narrowed `plan`, so what ML chooses between is a set of
    // candidates that are all legal to serve; ML never re-derives any of those
    // filters and cannot widen them. The plan is also still the router's own, so
    // when nothing can be ranked — no model, a prediction that is not finite, a
    // selection the plan does not contain — the order below is exactly the one
    // the router produced.
    //
    // The decision is amended as well as the plan. `RouteDecision.selected` is
    // what the outcome records as the planned identity, so leaving it alone
    // would produce traces in which the request says it planned one provider and
    // was served by another. The learning loop reads those traces, so a mismatch
    // here would be a systematic label error in the training data.
    #[cfg(feature = "ml")]
    let (plan, routing_decision) = {
        let ranked = apply_ml_ranking(state, plan, routing_decision, decision_snapshot);
        (ranked.0, ranked.1)
    };
    // ml-ranking-block-end

    // Credentials are selected only after ranking: policy and ML still see one
    // candidate per model, while the transport may fail over between account
    // keys without inventing extra model identities.
    let limit = if kind.is_main() {
        if config.routing.failover {
            config.routing.max_attempts.max(1)
        } else {
            1
        }
    } else if config.classifier.failover {
        config.classifier.max_attempts.max(1)
    } else {
        1
    } as usize;
    // Thread ownership is checked before the attempt cap: a newly preferred
    // sibling key must not hide the original thread's still-valid credential.
    let threaded = req.anthropic_body.as_ref().is_some_and(|body| {
        body.pointer("/thread/type").and_then(Value::as_str) == Some("continue")
    });
    let plan = match credentials::expand_inference_keys(
        state,
        plan,
        if threaded { usize::MAX } else { limit },
    ) {
        Ok(plan) => plan,
        Err(error) => {
            reject(
                Arc::clone(state),
                dialect,
                req.stream,
                kind,
                &req.model,
                &req.client_headers,
                &error,
            );
            return Err(Box::new(error_response(dialect, &error)));
        }
    };
    let plan = match state.upstream_sessions.thread_plan(req, plan) {
        Ok(plan) => plan,
        Err(error) => {
            reject(
                Arc::clone(state),
                dialect,
                req.stream,
                kind,
                &req.model,
                &req.client_headers,
                &error,
            );
            return Err(Box::new(error_response(dialect, &error)));
        }
    };

    Ok(PlannedRequest {
        plan,
        routing_decision,
        admission,
        codex_auto_enabled: config.routing.rectifier.enabled && config.routing.rectifier.codex_auto,
        #[cfg(feature = "ml")]
        shadow_input,
    })
}

/// Resolve the routing policy for this request.
///
/// Resolution order:
/// 1. Client profile match (first matching profile's `policy_id`)
/// 2. Policy matchers (first policy whose matchers all pass)
/// 3. Explicit default policy by id; the implicit fallback retains traces and
///    escalation while the configured tier/global strategy owns its order.
fn resolve_policy<'a>(
    config: &'a policy::PolicyConfig,
    client_ctx: &ClientContext,
    task: &policy::TaskProfile,
) -> Option<Cow<'a, RoutingPolicy>> {
    // Step 1: Try client profiles.
    if let Some(profile) = policy::resolve_client(&config.clients, client_ctx) {
        if let Some(policy) = config
            .policies
            .iter()
            .find(|p| p.id == profile.policy_id && p.enabled)
        {
            tracing::debug!(
                target: TRACE_TARGET,
                client_profile = %profile.id,
                policy_id = %policy.id,
                "policy resolved via client profile"
            );
            return Some(Cow::Borrowed(policy));
        }
    }

    // Step 2: Try policy matchers.
    let match_ctx = policy::MatchContext {
        client_id: client_ctx.client_id,
        application: client_ctx.application,
        model: client_ctx.model,
        streaming: task.streaming,
        has_tools: task.has_tools,
        has_vision: task.has_vision,
        task: Some(task),
    };
    for policy in &config.policies {
        if policy.matches(&match_ctx) {
            tracing::debug!(
                target: TRACE_TARGET,
                policy_id = %policy.id,
                "policy resolved via matchers"
            );
            return Some(Cow::Borrowed(policy));
        }
    }

    // Step 3: Fall back to default policy.
    if let Some(ref default_id) = config.default_policy {
        if let Some(policy) = config
            .policies
            .iter()
            .find(|p| p.id == *default_id && p.enabled)
        {
            tracing::debug!(
                target: TRACE_TARGET,
                policy_id = %policy.id,
                "policy resolved via default_policy config"
            );
            return Some(Cow::Borrowed(policy));
        }
    }

    Some(Cow::Owned(policy::default_policy()))
}
