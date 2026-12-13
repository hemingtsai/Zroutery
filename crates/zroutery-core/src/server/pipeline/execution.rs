//! Walk the candidate plan and settle a buffered response or hand off a stream.

use std::sync::Arc;
use std::time::Instant;

use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::Value;

use super::client::client_for;
use super::lifecycle::{RequestLifecycle, Settlement, TerminalKind};
use super::prepare::{console_key, encode_mode_for, prepare, shape_for_candidate};
use super::repair::{maybe_filter_stream, try_rectify_buffered, try_rectify_stream};
use super::response::{
    inject_cost_header, inject_routing_headers, register_in_flight, stream_response,
};
use super::retry::{buffered_upstream, stream_upstream};
use super::{error_response, safeguards, session_binding, AdmissionGuard, AppState, TRACE_TARGET};
use crate::error::Error;
use crate::ir::{ChatRequest, Dialect, StoredResponse};
#[cfg(feature = "ml")]
use crate::ml::ShadowInput;
use crate::policy::RouteDecision;
use crate::protocol;
use crate::query::RequestKind;
use crate::router::Candidate;

// Eleven arguments, and each one is a distinct piece of the request that this
// function would otherwise have to re-derive: the assembled body, the plan it
// executes, the admission guard that must outlive the call, and the shadow
// input held for the ML journal. Bundling them into a struct would move the
// same eleven fields one level down and add a type whose only purpose is to
// satisfy a lint, so the count is allowed here and named.
#[allow(clippy::too_many_arguments)]
pub(super) async fn buffered_chat(
    state: Arc<AppState>,
    dialect: Dialect,
    req: ChatRequest,
    plan: Vec<Candidate>,
    kind: RequestKind,
    input_items: Vec<Value>,
    previous_response_id: Option<String>,
    storage: protocol::responses::StoragePolicy,
    routing_decision: Option<RouteDecision>,
    // Held for the whole call, which is longer than the budget check and ends
    // only after the terminal transition has charged the ledger: the drop is
    // the release, so no early return in here can leak a scope.
    _admission: AdmissionGuard,
    server_review: Option<Arc<safeguards::ReviewContext>>,
    #[cfg(feature = "ml")] shadow_input: Option<ShadowInput>,
) -> Response {
    let mut lifecycle = RequestLifecycle::new(
        Arc::clone(&state),
        dialect,
        false,
        kind,
        &req.model,
        &req.client_headers,
        #[cfg(feature = "ml")]
        Some(req.clone()),
    );
    // The router's own decision supplies the planned identity, before any
    // attempt is made and before anything can fail.
    lifecycle.planned_from(routing_decision.as_ref(), &plan);
    // shadow-block-begin
    // Shadow evaluation runs before the attempt loop, over the snapshot taken
    // while ranking state was untouched. It is record-only: the engine contains
    // its own faults (catch_unwind + fault counter) and the store is the record
    // — the verdict is deliberately discarded here and never feeds back into
    // this request. Only the record's identity is retained, so the terminal
    // transition can attach what actually served.
    #[cfg(feature = "ml")]
    if let Some(input) = &shadow_input {
        lifecycle.shadow_evaluated(input);
    }
    // shadow-block-end
    let mode = encode_mode_for(kind);
    let mut last_error = Error::NoCandidate(req.model.clone());

    let attempt_limit = if kind.is_main() {
        if lifecycle.routing().failover {
            lifecycle.routing().max_attempts.max(1)
        } else {
            1
        }
    } else {
        state.config().classifier.max_attempts.max(1)
    } as usize;
    let mut attempts = 0usize;

    for (index, candidate) in plan.iter().enumerate() {
        if attempts >= attempt_limit {
            break;
        }
        if !state.router.credential_available(candidate) {
            continue;
        }
        attempts += 1;
        // A later candidate means this failure is failed over, not waited on.
        let can_fail_over = index + 1 < plan.len();
        lifecycle.attempted(candidate);
        if !kind.is_main() {
            // The three names the debugging session needs: what the client
            // asked for, which pool member was chosen, and what the provider
            // actually receives.
            tracing::debug!(
                target: TRACE_TARGET,
                kind = kind.as_str(),
                requested_model = %req.model,
                candidate_model = candidate.model_id(),
                upstream_model = %candidate.entry.upstream_model,
                "classifier attempt"
            );
        }
        let attempt_start = Instant::now();

        // Preflight: shape the request for this candidate without touching
        // the shared copy, so a failed attempt does not leak its transform
        // into the next one.
        let mut req = match shape_for_candidate(&state, candidate, &req, kind).await {
            Ok(shaped) => shaped,
            Err(error) => {
                if let Err(persistence) = lifecycle.begin_preparation(candidate) {
                    let _ = lifecycle
                        .finalize(TerminalKind::failed(&persistence), Settlement::default());
                    return error_response(dialect, &persistence);
                }
                lifecycle.failed_attempt(attempt_start, &error);
                last_error = error;
                continue;
            }
        };

        let (key, body) = match prepare(&state, candidate, &req, mode) {
            Ok(v) => v,
            Err(e) => {
                // The candidate was never reached, but the loop did try it, so
                // the attempt evidence records the same canonical failure the
                // router adapter accounts for.
                if let Err(error) = lifecycle.begin_preparation(candidate) {
                    let _ = lifecycle.finalize(TerminalKind::failed(&error), Settlement::default());
                    return error_response(dialect, &error);
                }
                lifecycle.failed_attempt(attempt_start, &e);
                state.router.record_candidate_failure(
                    candidate,
                    &e.classified(),
                    lifecycle.routing(),
                );
                if matches!(e, Error::InvalidRequest(_)) {
                    last_error = e;
                    break;
                }
                last_error = e;
                continue;
            }
        };

        let mut client = client_for(&req, &candidate.provider);
        let key = match console_key(&state, candidate, key, &mut client).await {
            Ok(key) => key,
            Err(e) => {
                if let Err(error) = lifecycle.begin_preparation(candidate) {
                    let _ = lifecycle.finalize(TerminalKind::failed(&error), Settlement::default());
                    return error_response(dialect, &error);
                }
                lifecycle.failed_attempt(attempt_start, &e);
                state.router.record_candidate_failure(
                    candidate,
                    &e.classified(),
                    lifecycle.routing(),
                );
                last_error = e;
                continue;
            }
        };
        // OAuth preparation may await. Claim the half-open slot only when the
        // send is ready; its final validation opens the accounting attempt.
        if !state.router.allow_candidate_request(candidate) {
            continue;
        }
        match buffered_upstream(
            &state,
            candidate,
            key.as_deref(),
            &body,
            &client,
            kind,
            can_fail_over,
            &mut lifecycle,
        )
        .await
        {
            Ok(mut resp) => {
                lifecycle.observed_attempt_usage(resp.usage);
                lifecycle.note_declared_response(&resp);
                if candidate.provider.kind.is_decision() {
                    if let Some(verdict) = resp
                        .passthrough
                        .get("zroutery.internal.decision_verdict")
                        .and_then(|value| {
                            serde_json::from_value::<crate::classifier::ClassifierVerdict>(
                                value.clone(),
                            )
                            .ok()
                        })
                    {
                        // Validate the canonical binary verdict first; the
                        // native severity representation is applied at egress.
                        resp.content = vec![crate::ir::ContentBlock::text(
                            crate::classifier::verdict_text_for(kind, verdict),
                        )];
                    }
                }
                // A placeholder we injected only to satisfy the gate must not
                // reach a client that never declared it.
                #[cfg(feature = "opencode")]
                if client.profile == crate::config::ProviderClientProfile::OpenCodeCli
                    && !client.native_anthropic
                {
                    let declared: Vec<String> =
                        req.tools.iter().map(|tool| tool.name.clone()).collect();
                    crate::opencode::strip_injected_tool_calls(&mut resp, &declared);
                }
                // A classifier answer is only a success when it carries a
                // verdict. HTTP 200 without `<block>…</block>` is not an
                // approval — the model failed to do its job, so the attempt
                // is reported, the failure is recorded and the next candidate
                // is tried. There is no "looks safe" fallback.
                if !kind.is_main() {
                    if (candidate.provider.kind.is_decision()
                        && crate::classifier::parse_verdict_for(kind, &resp.text())
                            != crate::classifier::ClassifierVerdict::Unparseable)
                        || crate::classifier::verdict_shape_valid(&req, kind, &resp.text())
                    {
                        tracing::debug!(
                            target: TRACE_TARGET,
                            kind = kind.as_str(),
                            candidate_model = candidate.model_id(),
                            verdict = "parsed",
                            "classifier response validated"
                        );
                    } else {
                        let unusable = Error::BadUpstreamPayload(format!(
                            "classifier response from `{}` carried no verdict",
                            candidate.model_id()
                        ));
                        lifecycle.failed_attempt(attempt_start, &unusable);
                        state.router.record_candidate_failure(
                            candidate,
                            &unusable.classified(),
                            lifecycle.routing(),
                        );
                        tracing::warn!(
                            target: TRACE_TARGET,
                            kind = kind.as_str(),
                            candidate_model = candidate.model_id(),
                            upstream_model = %candidate.entry.upstream_model,
                            "classifier response had no verdict; failing over"
                        );
                        last_error = unusable;
                        continue;
                    }
                }
                let latency_ms = attempt_start.elapsed().as_millis() as u64;
                state
                    .router
                    .report_success(candidate.model_id(), latency_ms, lifecycle.routing());
                state.router.record_classified_outcome(
                    candidate.model_id(),
                    &candidate.provider.id,
                    latency_ms as f64,
                    None,
                    true,
                    None,
                );
                lifecycle.served_attempt(attempt_start);
                lifecycle.note_response_id(&resp.id);
                // Capture the upstream's own declaration before anything that can
                // consume it. Two things happen to it, and the order matters:
                //
                // * `finalize` below is the terminal transition, and the durable
                //   trace is written *inside* it. Capturing after `finalize` records
                //   an identity that was already persisted, which is how this was
                //   silently wrong at first: the streaming path kept the right order
                //   only because its terminal transition happens later, when the body
                //   ends, so the two paths disagreed.
                // * `resp.model = exposed_id` below discards the value outright.
                // Judge the task while both the request's demands and the response's
                // content are still in hand. Only the verdict is kept — the response
                // body is never persisted — so this is the one place a task check can
                // honestly run. It must also precede `finalize`, which persists.
                #[cfg(feature = "ml")]
                lifecycle.note_task_evidence(&req, &resp, candidate);
                let mut wire = protocol::encode_response(dialect, &resp);
                if dialect == Dialect::Anthropic {
                    if let Some(review) = &server_review {
                        let parent = lifecycle.id().to_string();
                        let pending = lifecycle.pending_accounting();
                        review
                            .stamp_response(state.clone(), &mut wire, &parent, pending)
                            .await;
                    }
                }
                // The terminal transition below owns the charge, the record and
                // the outcome: booking here as well would spend twice.
                let committed = lifecycle.finalize(
                    TerminalKind::Served,
                    Settlement {
                        usage: resp.usage,
                        pricing: candidate.settled_pricing().cloned(),
                        provider_id: candidate.provider.id.clone(),
                        tier: candidate.entry.tier,
                    },
                );
                if let Err(error) = committed {
                    return error_response(dialect, &error);
                }
                // Report the model that actually answered, not the virtual id.
                resp.model = candidate.exposed_id.clone();
                if candidate.provider.kind.is_decision() {
                    if let Some(verdict) = resp
                        .passthrough
                        .get("zroutery.internal.decision_verdict")
                        .and_then(|value| {
                            serde_json::from_value::<crate::classifier::ClassifierVerdict>(
                                value.clone(),
                            )
                            .ok()
                        })
                    {
                        resp.content = vec![crate::ir::ContentBlock::text(
                            crate::classifier::decision_text_for_request(&req, kind, verdict),
                        )];
                    }
                }
                if dialect == Dialect::Anthropic
                    && req.anthropic_body.as_ref().is_some_and(|body| {
                        body.get("thread").is_some_and(|value| !value.is_null())
                    })
                    && resp.stop_reason != crate::ir::StopReason::Refusal
                    && !resp
                        .passthrough
                        .get("zroutery.internal.native_anthropic_response")
                        .and_then(|body| body.pointer("/usage/iterations"))
                        .and_then(Value::as_array)
                        .is_some_and(|iterations| {
                            iterations
                                .iter()
                                .any(|iteration| iteration["type"] == "fallback_message")
                        })
                {
                    state
                        .upstream_sessions
                        .remember_thread(&resp.id, candidate, &client);
                }
                if dialect != Dialect::Anthropic || server_review.is_none() {
                    wire = protocol::encode_response(dialect, &resp);
                } else if resp
                    .passthrough
                    .get("zroutery.internal.native_anthropic_response")
                    .is_none()
                {
                    wire["model"] = serde_json::json!(resp.model);
                }
                if dialect == Dialect::OpenAIResponses {
                    session_binding::annotate_response(&mut wire, &req.reply_headers);
                }
                if dialect == Dialect::OpenAIResponses {
                    protocol::responses::restore_response_tools(&mut wire, &req);
                }
                if dialect == Dialect::OpenAIResponses && storage.retains() {
                    let output = wire
                        .get("output")
                        .cloned()
                        .and_then(|v| v.as_array().cloned())
                        .unwrap_or_default();
                    let stored = StoredResponse::completed(
                        resp.id.clone(),
                        resp.model.clone(),
                        input_items.clone(),
                        output,
                        resp.usage,
                        previous_response_id.clone(),
                        lifecycle.decision(),
                    );
                    state.response_store.put(stored);
                }
                let mut response = Json(wire).into_response();
                inject_routing_headers(response.headers_mut(), candidate, kind);
                inject_cost_header(response.headers_mut(), lifecycle.last_attempt_cost());
                req.reply_headers.apply(response.headers_mut());
                return response;
            }
            Err(e) => {
                // The send that just failed is over: settle its attempt before
                // any repair send opens one of its own, so the request's
                // attempt list is exactly one complete entry per upstream
                // send. The repair retry itself is not a fresh probe, so the
                // half-open permit is given back and no health is recorded.
                lifecycle.failed_attempt(attempt_start, &e);
                // Rectifier cascade: try to repair the request and retry the
                // same provider without touching circuit-breaker health.
                let repair_start = Instant::now();
                match try_rectify_buffered(
                    &state,
                    candidate,
                    key.as_deref(),
                    &mut req,
                    &e,
                    &mut lifecycle,
                )
                .await
                {
                    Ok(Some(mut resp)) => {
                        lifecycle.observed_attempt_usage(resp.usage);
                        lifecycle.note_declared_response(&resp);
                        // The repaired retry is not a fresh probe: give the
                        // half-open permit back without recording health.
                        state.router.release_half_open_permit(candidate.model_id());
                        // A repaired classifier answer still has to carry a
                        // verdict; the same fail-closed rule as the direct
                        // path applies, minus the health report (this was a
                        // repaired retry, which never records health).
                        if !kind.is_main()
                            && !crate::classifier::verdict_shape_valid(&req, kind, &resp.text())
                        {
                            tracing::warn!(
                                target: TRACE_TARGET,
                                kind = kind.as_str(),
                                candidate_model = candidate.model_id(),
                                "rectified classifier response still had no verdict; failing over"
                            );
                            let verdict = Error::BadUpstreamPayload(format!(
                                "classifier response from `{}` carried no verdict",
                                candidate.model_id()
                            ));
                            lifecycle.failed_attempt(repair_start, &verdict);
                            last_error = verdict;
                            continue;
                        }
                        lifecycle.served_attempt(repair_start);
                        lifecycle.note_response_id(&resp.id);
                        let mut wire = protocol::encode_response(dialect, &resp);
                        if dialect == Dialect::Anthropic {
                            if let Some(review) = &server_review {
                                let parent = lifecycle.id().to_string();
                                let pending = lifecycle.pending_accounting();
                                review
                                    .stamp_response(state.clone(), &mut wire, &parent, pending)
                                    .await;
                            }
                        }
                        // Before `finalize`, which is the terminal transition that
                        // persists the trace. See the buffered path for why.
                        let committed = lifecycle.finalize(
                            TerminalKind::Served,
                            Settlement {
                                usage: resp.usage,
                                pricing: candidate.settled_pricing().cloned(),
                                provider_id: candidate.provider.id.clone(),
                                tier: candidate.entry.tier,
                            },
                        );
                        if let Err(error) = committed {
                            return error_response(dialect, &error);
                        }
                        resp.model = candidate.exposed_id.clone();
                        if dialect != Dialect::Anthropic || server_review.is_none() {
                            wire = protocol::encode_response(dialect, &resp);
                        } else if resp
                            .passthrough
                            .get("zroutery.internal.native_anthropic_response")
                            .is_none()
                        {
                            wire["model"] = serde_json::json!(resp.model);
                        }
                        if dialect == Dialect::OpenAIResponses {
                            session_binding::annotate_response(&mut wire, &req.reply_headers);
                        }
                        if dialect == Dialect::OpenAIResponses {
                            protocol::responses::restore_response_tools(&mut wire, &req);
                        }
                        if dialect == Dialect::OpenAIResponses && storage.retains() {
                            let output = wire
                                .get("output")
                                .cloned()
                                .and_then(|v| v.as_array().cloned())
                                .unwrap_or_default();
                            let stored = StoredResponse::completed(
                                resp.id.clone(),
                                resp.model.clone(),
                                input_items.clone(),
                                output,
                                resp.usage,
                                previous_response_id.clone(),
                                lifecycle.decision(),
                            );
                            state.response_store.put(stored);
                        }
                        let mut response = Json(wire).into_response();
                        inject_routing_headers(response.headers_mut(), candidate, kind);
                        inject_cost_header(response.headers_mut(), lifecycle.last_attempt_cost());
                        req.reply_headers.apply(response.headers_mut());
                        return response;
                    }
                    Ok(None) => {
                        // No repair was applied; the initial attempt is the
                        // failure this candidate contributes.
                        let failure = e.classified();
                        state.router.note_candidate_retry_after(candidate, &e);
                        state.router.record_candidate_failure(
                            candidate,
                            &failure,
                            lifecycle.routing(),
                        );
                        tracing::warn!(
                            target: TRACE_TARGET,
                            model = candidate.model_id(),
                            provider = candidate.provider.name.as_str(),
                            "upstream attempt failed: {e}"
                        );
                        // Whether to keep going is the classified impact
                        // table's answer, asked through the router adapter.
                        let keep_going =
                            state.router.should_fallback_candidate(candidate, &failure);
                        last_error = e;
                        if !keep_going {
                            break;
                        }
                    }
                    Err(rectified_err) => {
                        // The repair was its own attempt and it failed; that
                        // attempt was settled where the send happened. The
                        // canonical classification of that failure is what the
                        // router and the outcome both record.
                        let failure = rectified_err.classified();
                        state
                            .router
                            .note_candidate_retry_after(candidate, &rectified_err);
                        state.router.record_candidate_failure(
                            candidate,
                            &failure,
                            lifecycle.routing(),
                        );
                        tracing::warn!(
                            target: TRACE_TARGET,
                            model = candidate.model_id(),
                            provider = candidate.provider.name.as_str(),
                            "rectifier retry failed: {rectified_err}"
                        );
                        let keep_going =
                            state.router.should_fallback_candidate(candidate, &failure);
                        last_error = rectified_err;
                        if !keep_going {
                            break;
                        }
                    }
                }
            }
        }
    }

    if let Err(error) = lifecycle.finalize(TerminalKind::failed(&last_error), Settlement::default())
    {
        return error_response(dialect, &error);
    }
    error_response(dialect, &last_error)
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn stream_chat(
    state: Arc<AppState>,
    dialect: Dialect,
    req: ChatRequest,
    plan: Vec<Candidate>,
    kind: RequestKind,
    include_usage: bool,
    input_items: Vec<Value>,
    previous_response_id: Option<String>,
    storage: protocol::responses::StoragePolicy,
    routing_decision: Option<RouteDecision>,
    admission: AdmissionGuard,
    server_review: Option<Arc<safeguards::ReviewContext>>,
    #[cfg(feature = "ml")] shadow_input: Option<ShadowInput>,
) -> Response {
    let mut lifecycle = RequestLifecycle::new(
        Arc::clone(&state),
        dialect,
        true,
        kind,
        &req.model,
        &req.client_headers,
        #[cfg(feature = "ml")]
        Some(req.clone()),
    );
    // Same correlation as the buffered path: the router's decision fixes the
    // planned identity before the first handshake.
    lifecycle.planned_from(routing_decision.as_ref(), &plan);
    // shadow-block-begin
    // Same record-only shadow hook as the buffered path: before the attempt
    // loop, over the pre-attempt snapshot, verdict discarded, record identity
    // retained for the terminal transition.
    #[cfg(feature = "ml")]
    if let Some(input) = &shadow_input {
        lifecycle.shadow_evaluated(input);
    }
    // shadow-block-end
    let mode = encode_mode_for(kind);
    let mut last_error = Error::NoCandidate(req.model.clone());

    let attempt_limit = if kind.is_main() {
        if lifecycle.routing().failover {
            lifecycle.routing().max_attempts.max(1)
        } else {
            1
        }
    } else {
        state.config().classifier.max_attempts.max(1)
    } as usize;
    let mut attempts = 0usize;

    for (index, candidate) in plan.iter().enumerate() {
        if attempts >= attempt_limit {
            break;
        }
        if !state.router.credential_available(candidate) {
            continue;
        }
        attempts += 1;
        // A later candidate means this failure is failed over, not waited on.
        let can_fail_over = index + 1 < plan.len();
        lifecycle.attempted(candidate);
        if !kind.is_main() {
            tracing::debug!(
                target: TRACE_TARGET,
                kind = kind.as_str(),
                requested_model = %req.model,
                candidate_model = candidate.model_id(),
                upstream_model = %candidate.entry.upstream_model,
                "classifier stream attempt"
            );
        }
        let attempt_start = Instant::now();

        // Preflight: shape the request for this candidate without touching
        // the shared copy, so a failed attempt does not leak its transform
        // into the next one.
        let mut req = match shape_for_candidate(&state, candidate, &req, kind).await {
            Ok(shaped) => shaped,
            Err(error) => {
                if let Err(persistence) = lifecycle.begin_preparation(candidate) {
                    let _ = lifecycle
                        .finalize(TerminalKind::failed(&persistence), Settlement::default());
                    return error_response(dialect, &persistence);
                }
                lifecycle.failed_attempt(attempt_start, &error);
                last_error = error;
                continue;
            }
        };

        let (key, body) = match prepare(&state, candidate, &req, mode) {
            Ok(v) => v,
            Err(e) => {
                if let Err(error) = lifecycle.begin_preparation(candidate) {
                    let _ = lifecycle.finalize(TerminalKind::failed(&error), Settlement::default());
                    return error_response(dialect, &error);
                }
                lifecycle.failed_attempt(attempt_start, &e);
                state.router.record_candidate_failure(
                    candidate,
                    &e.classified(),
                    lifecycle.routing(),
                );
                if matches!(e, Error::InvalidRequest(_)) {
                    last_error = e;
                    break;
                }
                last_error = e;
                continue;
            }
        };

        let mut client = client_for(&req, &candidate.provider);
        let key = match console_key(&state, candidate, key, &mut client).await {
            Ok(key) => key,
            Err(e) => {
                if let Err(error) = lifecycle.begin_preparation(candidate) {
                    let _ = lifecycle.finalize(TerminalKind::failed(&error), Settlement::default());
                    return error_response(dialect, &error);
                }
                lifecycle.failed_attempt(attempt_start, &e);
                state.router.record_candidate_failure(
                    candidate,
                    &e.classified(),
                    lifecycle.routing(),
                );
                last_error = e;
                continue;
            }
        };
        if !state.router.allow_candidate_request(candidate) {
            continue;
        }
        // Only a handshake can be retried. Its send opens the attempt after
        // the final check; the SSE body settles it once bytes are flowing.
        match stream_upstream(
            &state,
            candidate,
            key.as_deref(),
            &body,
            &client,
            can_fail_over,
            &mut lifecycle,
            kind,
            &req,
        )
        .await
        {
            Ok(events) => {
                let thread = req
                    .anthropic_body
                    .as_ref()
                    .is_some_and(|body| body.get("thread").is_some_and(|value| !value.is_null()));
                let events = if dialect == Dialect::Anthropic && thread {
                    let candidate = candidate.clone();
                    let client = client.clone();
                    let state = state.clone();
                    let mut id: Option<String> = None;
                    let mut storable = true;
                    use futures_util::StreamExt as _;
                    Box::pin(events.map(move |event| {
                        if let Ok(crate::ir::StreamEvent::Native {
                            event: kind, data, ..
                        }) = &event
                        {
                            let kind = kind
                                .as_deref()
                                .or_else(|| data.get("type").and_then(Value::as_str));
                            if kind == Some("message_start") {
                                id = data
                                    .pointer("/message/id")
                                    .and_then(Value::as_str)
                                    .map(str::to_string);
                            }
                            if data.pointer("/delta/stop_reason").and_then(Value::as_str)
                                == Some("refusal")
                                || data.pointer("/content_block/type").and_then(Value::as_str)
                                    == Some("fallback")
                                || data
                                    .pointer("/usage/iterations")
                                    .and_then(Value::as_array)
                                    .is_some_and(|iterations| {
                                        iterations.iter().any(|iteration| {
                                            iteration["type"] == "fallback_message"
                                        })
                                    })
                            {
                                storable = false;
                            }
                            if kind == Some("message_stop") && storable {
                                if let Some(id) = &id {
                                    state
                                        .upstream_sessions
                                        .remember_thread(id, &candidate, &client);
                                }
                            }
                        }
                        event
                    })) as crate::upstream::EventStream
                } else {
                    events
                };
                // Health is reported once, here: the handshake is the part a
                // routing decision can act on (responsiveness and reachability),
                // while total stream duration mostly measures how long the answer
                // was. Reporting again when the stream ends would double-count
                // every streaming request in the EWMA.
                state.router.report_success(
                    candidate.model_id(),
                    attempt_start.elapsed().as_millis() as u64,
                    lifecycle.routing(),
                );
                // For streaming, handshake time approximates TTFT.
                let handshake_ms = attempt_start.elapsed().as_millis() as f64;
                state.router.record_classified_outcome(
                    candidate.model_id(),
                    &candidate.provider.id,
                    handshake_ms,
                    Some(handshake_ms),
                    true,
                    None,
                );
                let (response_id, cancel_rx) = register_in_flight(&state, dialect, storage);
                return stream_response(
                    &state,
                    candidate,
                    kind,
                    dialect,
                    include_usage,
                    lifecycle,
                    maybe_filter_stream(events, &client, &req),
                    storage,
                    response_id,
                    cancel_rx,
                    input_items.clone(),
                    previous_response_id.clone(),
                    admission,
                    crate::classifier::uses_severity(&req),
                    &req.reply_headers,
                    server_review.clone(),
                );
            }
            Err(e) => {
                // The handshake that just failed is over: settle its attempt
                // before any repair handshake opens one of its own, so every
                // upstream send has exactly one complete attempt entry.
                lifecycle.failed_attempt(attempt_start, &e);
                // Rectifier cascade for handshake failures. A successful repaired
                // stream is served to the client without reporting health.
                match try_rectify_stream(
                    &state,
                    candidate,
                    key.as_deref(),
                    &mut req,
                    &e,
                    &mut lifecycle,
                )
                .await
                {
                    Ok(Some(events)) => {
                        // The repaired stream is not a fresh half-open probe.
                        state.router.release_half_open_permit(candidate.model_id());
                        // The repair handshake opened its own attempt inside the
                        // cascade; the stream's terminal state settles it.
                        let (response_id, cancel_rx) = register_in_flight(&state, dialect, storage);
                        return stream_response(
                            &state,
                            candidate,
                            kind,
                            dialect,
                            include_usage,
                            lifecycle,
                            events,
                            storage,
                            response_id,
                            cancel_rx,
                            input_items,
                            previous_response_id,
                            admission,
                            crate::classifier::uses_severity(&req),
                            &req.reply_headers,
                            server_review.clone(),
                        );
                    }
                    Ok(None) => {
                        // No repair was applied; the settled attempt above is
                        // this candidate's contribution.
                        let failure = e.classified();
                        state.router.note_candidate_retry_after(candidate, &e);
                        state.router.record_candidate_failure(
                            candidate,
                            &failure,
                            lifecycle.routing(),
                        );
                        tracing::warn!(
                            target: TRACE_TARGET,
                            model = candidate.model_id(),
                            "upstream stream handshake failed: {e}"
                        );
                        let keep_going =
                            state.router.should_fallback_candidate(candidate, &failure);
                        last_error = e;
                        if !keep_going {
                            break;
                        }
                    }
                    Err(rectified_err) => {
                        // Every repair handshake was its own attempt and each
                        // failure was settled where the send happened.
                        let failure = rectified_err.classified();
                        state
                            .router
                            .note_candidate_retry_after(candidate, &rectified_err);
                        state.router.record_candidate_failure(
                            candidate,
                            &failure,
                            lifecycle.routing(),
                        );
                        tracing::warn!(
                            target: TRACE_TARGET,
                            model = candidate.model_id(),
                            "rectifier stream retry failed: {rectified_err}"
                        );
                        let keep_going =
                            state.router.should_fallback_candidate(candidate, &failure);
                        last_error = rectified_err;
                        if !keep_going {
                            break;
                        }
                    }
                }
            }
        }
    }

    if let Err(error) = lifecycle.finalize(TerminalKind::failed(&last_error), Settlement::default())
    {
        return error_response(dialect, &error);
    }
    error_response(dialect, &last_error)
}
