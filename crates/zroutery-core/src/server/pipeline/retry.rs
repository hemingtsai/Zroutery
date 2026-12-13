//! Same-candidate retry and recovery before a buffered reply or stream handoff.

use std::time::Instant;

use serde_json::Value;

use super::lifecycle::RequestLifecycle;
use super::transport::{buffered_upstream_once, decision_response};
use super::{safeguards, AppState, TRACE_TARGET};
use crate::config::ClientIdentity;
use crate::error::Result;
use crate::ir::ChatRequest;
use crate::query::RequestKind;
use crate::router::Candidate;

/// Send one buffered call, retrying the same candidate when the failure is
/// one a replay can fix.
///
/// The candidate is not changed: a rate limit or a gateway blip is the same
/// upstream asking for a moment, and the next candidate is the fallback's job.
/// The policy lives in `upstream::retry_advice` so the streaming handshake and
/// this path cannot disagree about what is retryable.
#[allow(clippy::too_many_arguments)]
pub(super) async fn buffered_upstream(
    state: &AppState,
    candidate: &Candidate,
    key: Option<&str>,
    body: &Value,
    client: &ClientIdentity,
    kind: RequestKind,
    can_fail_over: bool,
    lifecycle: &mut RequestLifecycle,
) -> Result<crate::ir::ChatResponse> {
    let mut body = body.clone();
    let mut client = client.clone();
    let mut binding = state
        .upstream_sessions
        .resolve(candidate, &mut body, &mut client);
    let started = Instant::now();
    let deadline = std::time::Duration::from_secs(120).min(std::time::Duration::from_secs(
        candidate.provider.timeout_secs,
    ));
    let mut retries = 0;
    let mut rectified = false;
    loop {
        let attempt = Instant::now();
        lifecycle.begin_send(candidate, rectified)?;
        client.observation = Default::default();
        lifecycle.bind_transport(&client.observation);
        let result = buffered_upstream_once(state, candidate, key, &body, &client, kind).await;
        lifecycle.observe_transport(&client.observation);
        match result {
            Ok(response) => return Ok(response),
            Err(error) => {
                if retries < crate::upstream::MAX_TOTAL_RETRIES
                    && started.elapsed() < deadline
                    && safeguards::recover_rejected_review(state, &mut body, &mut client, &error)
                {
                    lifecycle.failed_attempt(attempt, &error);
                    state.accounting_ready()?;
                    client.reply_headers.clear_upstream_response();
                    lifecycle.attempted(candidate);
                    rectified = true;
                    retries += 1;
                    continue;
                }
                if lifecycle.routing().rectifier.enabled
                    && error.is_session_binding_invalidated()
                    && retries < crate::upstream::MAX_TOTAL_RETRIES
                    && started.elapsed() < deadline
                    && binding.refresh(&state.upstream_sessions, &mut body, &mut client)
                {
                    lifecycle.failed_attempt(attempt, &error);
                    state.accounting_ready()?;
                    lifecycle.attempted(candidate);
                    rectified = true;
                    retries += 1;
                    tracing::info!(
                        target: TRACE_TARGET,
                        model = candidate.model_id(),
                        "renewed upstream session binding"
                    );
                    continue;
                }
                let advice = crate::upstream::retry_advice(&error, retries, can_fail_over, 1);
                let Some(delay) = advice.filter(|delay| started.elapsed() + *delay < deadline)
                else {
                    return Err(error);
                };
                lifecycle.failed_attempt(attempt, &error);
                state.accounting_ready()?;
                tokio::time::sleep(delay).await;
                lifecycle.attempted(candidate);
                rectified = false;
                retries += 1;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn stream_upstream(
    state: &AppState,
    candidate: &Candidate,
    key: Option<&str>,
    body: &Value,
    client: &ClientIdentity,
    can_fail_over: bool,
    lifecycle: &mut RequestLifecycle,
    kind: RequestKind,
    req: &ChatRequest,
) -> Result<crate::upstream::EventStream> {
    if candidate.provider.kind.is_decision() {
        lifecycle.begin_send(candidate, false)?;
        lifecycle.bind_transport(&client.observation);
        let reply = state
            .upstream
            .send_decision_with_identity(&candidate.provider, key, body, client)
            .await?;
        let verdict = crate::classifier::verdict_from_decision(
            Some(reply.decision),
            candidate.provider.decision.threshold,
        );
        let mut response = decision_response(kind, verdict, &candidate.entry.upstream_model);
        response.usage = reply.usage.unwrap_or_default();
        lifecycle.note_declaration(&reply.declared);
        let text = crate::classifier::decision_text_for_request(req, kind, verdict);
        let events = vec![
            crate::ir::StreamEvent::Start {
                id: response.id,
                // The client encoder uses its stable exposed ID. An empty
                // internal model cannot fabricate a declaration from config.
                model: String::new(),
                usage: response.usage,
            },
            crate::ir::StreamEvent::TextDelta { index: 0, text },
            crate::ir::StreamEvent::BlockStop { index: 0 },
            crate::ir::StreamEvent::Stop {
                stop_reason: crate::ir::StopReason::EndTurn,
                stop_sequence: None,
                usage: response.usage,
            },
        ];
        return Ok(Box::pin(futures_util::stream::iter(
            events.into_iter().map(Ok),
        )));
    }
    let mut body = body.clone();
    let mut client = client.clone();
    let mut binding = state
        .upstream_sessions
        .resolve(candidate, &mut body, &mut client);
    let started = Instant::now();
    let deadline = std::time::Duration::from_secs(120).min(std::time::Duration::from_secs(
        candidate.provider.timeout_secs,
    ));
    let mut retries = 0;
    let mut rectified = false;
    loop {
        let attempt = Instant::now();
        lifecycle.begin_send(candidate, rectified)?;
        client.observation = Default::default();
        lifecycle.bind_transport(&client.observation);
        let result = state
            .upstream
            .stream_with_identity_policy(
                &candidate.provider,
                key,
                &body,
                &candidate.entry.upstream_model,
                &client,
                true,
            )
            .await;
        lifecycle.observe_transport(&client.observation);
        match result {
            Ok(events) => return Ok(events),
            Err(error) => {
                if retries < crate::upstream::MAX_TOTAL_RETRIES
                    && started.elapsed() < deadline
                    && safeguards::recover_rejected_review(state, &mut body, &mut client, &error)
                {
                    lifecycle.failed_attempt(attempt, &error);
                    state.accounting_ready()?;
                    client.reply_headers.clear_upstream_response();
                    lifecycle.attempted(candidate);
                    rectified = true;
                    retries += 1;
                    continue;
                }
                if lifecycle.routing().rectifier.enabled
                    && error.is_session_binding_invalidated()
                    && retries < crate::upstream::MAX_TOTAL_RETRIES
                    && started.elapsed() < deadline
                    && binding.refresh(&state.upstream_sessions, &mut body, &mut client)
                {
                    lifecycle.failed_attempt(attempt, &error);
                    state.accounting_ready()?;
                    lifecycle.attempted(candidate);
                    rectified = true;
                    retries += 1;
                    tracing::info!(
                        target: TRACE_TARGET,
                        model = candidate.model_id(),
                        "renewed upstream session binding"
                    );
                    continue;
                }
                let Some(delay) = crate::upstream::retry_advice(&error, retries, can_fail_over, 2)
                    .filter(|delay| started.elapsed() + *delay < deadline)
                else {
                    return Err(error);
                };
                lifecycle.failed_attempt(attempt, &error);
                state.accounting_ready()?;
                tokio::time::sleep(delay).await;
                lifecycle.attempted(candidate);
                rectified = false;
                retries += 1;
            }
        }
    }
}
