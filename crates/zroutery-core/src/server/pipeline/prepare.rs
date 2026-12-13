//! Candidate-specific shaping, auxiliary vision, encoding, and credentials.

use serde_json::Value;

use super::client::client_for;
use super::{auxiliary, credentials, effort, AppState, TRACE_TARGET};
use crate::budget::Verdict;
use crate::config::ClientIdentity;
use crate::error::{Error, Result};
use crate::ir::{Capability, ChatRequest, Dialect};
use crate::protocol::openai;
use crate::query::RequestKind;
use crate::router::Candidate;

/// Shape the request for one candidate before it is encoded.
///
/// Two documented remediations happen here, and only when the candidate was
/// admitted through them: a target known not to see gets its images described,
/// and a target whose thinking support is unknown gets the reasoning controls
/// removed. The returned clone leaves the shared request intact, so a failed
/// attempt does not carry its transform into the next candidate.
///
/// Both transforms are explicit configuration and both attempts arrive here
/// already marked degraded by the router; neither is a silent drop.
pub(super) async fn shape_for_candidate(
    state: &AppState,
    candidate: &Candidate,
    req: &ChatRequest,
    kind: RequestKind,
) -> Result<ChatRequest> {
    req.reply_headers.clear_upstream_response();
    // An unavailable main execution cannot justify a paid media preflight.
    state.accounting_ready()?;
    credentials::validate_execution(state, candidate)?;
    state
        .upstream_sessions
        .validate_thread_send(req, candidate)?;
    credentials::validate_budget_price(state, candidate, kind.is_main())?;
    let mut shaped = req.clone();
    // The classifier's transcript is the decision state. Generative media or
    // reasoning repairs would change the question or start an auxiliary call.
    if candidate.provider.kind.is_decision() {
        return Ok(shaped);
    }
    let config = state.config();
    // Both proactive repairs below answer to this provider's overrides over
    // the global rectifier configuration: the provider may opt out or in of a
    // repair for the requests it serves.
    let rectifier = candidate
        .provider
        .resolved_rectifier(&config.routing.rectifier);
    let media_fallback = rectifier.enabled && rectifier.media_fallback;
    // The client's output cap is a wish; the model's is a limit. Asking a
    // model for more than it can emit fails the whole request, so the smaller
    // of the two is what the upstream sees.
    if let (Some(requested), Some(cap)) = (shaped.max_tokens, candidate.entry.max_output_tokens) {
        if requested > cap {
            tracing::debug!(
                target: TRACE_TARGET,
                model = %candidate.model_id(),
                requested,
                cap,
                "lowered max_tokens to the model's output limit"
            );
            shaped.max_tokens = Some(cap);
        }
    }
    if shaped.anthropic_native_only {
        // Inspection projections do not own the native conversation prefix.
        // Do not start paid media preflights or mutate signed native history.
        return Ok(shaped);
    }
    if config.vision.enabled && !candidate.entry.capabilities.vision {
        let needs_vision = crate::media::collect::collect(&shaped);
        if !needs_vision.is_empty() {
            apply_vision_fallback(state, &mut shaped, "preflight").await;
            state.accounting_ready()?;
        }
    }
    if media_fallback {
        // A source the surface cannot represent is not the model's failing.
        // The same model sees the picture through another dialect; only the
        // images whose *source* has no slot here are replaced, and each one
        // says so in the transcript instead of failing the whole request.
        let unsupported: Vec<_> = crate::media::collect::collect(&shaped)
            .into_iter()
            .filter(|(_, source)| {
                !crate::protocol::carries_media_source(candidate.provider.dialect(), source)
            })
            .collect();
        if !unsupported.is_empty() {
            for (slot, _) in &unsupported {
                crate::media::transform::replace(
                    &mut shaped,
                    slot,
                    &crate::media::transform::Replacement::Placeholder(
                        config.vision.placeholder.clone(),
                    ),
                );
            }
            tracing::warn!(
                target: TRACE_TARGET,
                model = %candidate.model_id(),
                provider = candidate.provider.name.as_str(),
                dialect = ?candidate.provider.dialect(),
                images = unsupported.len(),
                "image source has no slot on this wire; replaced with the placeholder"
            );
        }
    }
    if rectifier.enabled
        && rectifier.thinking_fallback
        && !shaped.anthropic_native_only
        && shaped.reasoning.is_none()
        && !(rectifier.codex_auto && candidate.provider.dialect() == Dialect::OpenAIResponses)
        && !candidate.entry.capabilities.thinking
        && shaped.required_capabilities.contains(&Capability::Thinking)
    {
        tracing::debug!(
            target: TRACE_TARGET,
            model = %candidate.model_id(),
            upstream_model = %candidate.entry.upstream_model,
            "dropping reasoning controls for a target without declared thinking support"
        );
        shaped.drop_reasoning();
    }
    // Native effort is never inferred from a usage tier or silently clamped.
    if candidate.provider.dialect() != req.source_dialect {
        // `none` is explicit on the Responses wire, but it is not a portable
        // native effort value. A Chat/Anthropic fallback should receive no
        // reasoning knob rather than a vendor-specific `none` that it may
        // reject. Keep the original request intact so a later native Responses
        // candidate still sees the client's explicit disable instruction.
        if matches!(
            shaped.reasoning.as_ref(),
            Some(crate::ir::ReasoningRequest::Disabled)
        ) {
            shaped.reasoning = None;
            shaped.thinking = None;
        }
        if let (Some(reasoning), Some(source)) = (
            &req.reasoning,
            candidate.entry.reasoning_evidence(&candidate.provider),
        ) {
            if let Some(budget) = reasoning
                .effort()
                .and_then(|effort| source.effort_budgets.get(effort))
            {
                shaped.thinking = Some(crate::ir::ThinkingConfig {
                    enabled: *budget > 0,
                    budget_tokens: Some(*budget),
                });
            }
        }
    }
    Ok(shaped)
}

/// Prepare one attempt: resolve the key and encode the upstream body.
///
/// `mode` is derived from the request kind: classifier queries are encoded in
/// fidelity mode so the verdict protocol survives providers whose quirks would
/// drop the stop sequence or the frozen temperature.
pub(super) fn prepare(
    state: &AppState,
    candidate: &Candidate,
    req: &ChatRequest,
    mode: crate::upstream::EncodeMode,
) -> Result<(Option<String>, Value)> {
    state.accounting_ready()?;
    credentials::validate_execution(state, candidate)?;
    credentials::validate_budget_price(
        state,
        candidate,
        mode == crate::upstream::EncodeMode::Normal,
    )?;
    if !effort::permitted(req, candidate) {
        return Err(Error::NoCandidate(
            "the final candidate does not support the requested reasoning control".into(),
        ));
    }
    let key = state.api_key(&candidate.provider)?;
    // A decision endpoint is not asked a chat. It is asked a question, in its
    // own protocol, and the body is the decision shape: the state the client
    // sent, and the one typed question the Auto Mode's question becomes.
    if candidate.provider.kind.is_decision() {
        let (state_text, instructions) = crate::upstream::decision_question(req);
        // The model travels in the body, not the URL: a decision endpoint serves
        // several models at one path, and the one the operator configured is the
        // one that must answer.
        let body = crate::upstream::build_decision_body(
            &state_text,
            &instructions,
            &candidate.entry.upstream_model,
        );
        return Ok((key, body));
    }
    let body = crate::upstream::encode_for_mode(
        &candidate.provider,
        req,
        &candidate.entry.upstream_model,
        candidate.entry.max_output_tokens,
        mode,
    )?;
    let mut body = body;
    if req.source_dialect == Dialect::Anthropic
        && candidate.provider.dialect() != Dialect::Anthropic
        && req
            .anthropic_body
            .as_ref()
            .is_some_and(|body| body.get("safeguards").is_some_and(|value| !value.is_null()))
    {
        tracing::debug!(
            target: TRACE_TARGET,
            provider = %candidate.provider.id,
            "Anthropic server review is unavailable on this bridge; no safeguard verdict is fabricated");
    }
    if candidate.provider.dialect() == Dialect::OpenAI {
        // A cancelled or resumed tool round is the client's history, not a
        // reason to block the turn: close it with an explicit "not executed"
        // result before the strict pairing check, which still refuses orphan
        // results and duplicate ids.
        let closed = openai::close_abandoned_tool_rounds(&mut body);
        if closed > 0 {
            tracing::debug!(
                target: TRACE_TARGET,
                closed,
                "closed tool rounds the client left unanswered with an explicit not-executed result"
            );
        }
        openai::validate_tool_history(&body)?;
    }
    Ok((key, body))
}

/// The encoding fidelity a request kind needs.
pub(super) fn encode_mode_for(kind: RequestKind) -> crate::upstream::EncodeMode {
    match kind {
        RequestKind::Main => crate::upstream::EncodeMode::Normal,
        RequestKind::Side(_) => crate::upstream::EncodeMode::Classifier,
    }
}

/// Describe the images in a request so a model that cannot see still
/// receives their content.
///
/// Called from two places with one body: the preflight (the target model is
/// known not to support vision, so describe before sending) and the
/// media-fallback retry (the upstream rejected the image, so describe and
/// retry the same candidate). Each image is described independently — one
/// blind image must not sink the others.
///
/// Images that cannot be described get the placeholder, never a silent drop:
/// a text model that receives nothing where an image was has no way to know
/// it is missing something.
///
/// The entire operation is bounded by a 30-second timeout to prevent
/// unbounded latency when the vision model is slow. On timeout, any
/// remaining images are replaced with the placeholder.
pub(super) async fn apply_vision_fallback(state: &AppState, req: &mut ChatRequest, reason: &str) {
    let timeout = std::time::Duration::from_secs(30);
    if tokio::time::timeout(timeout, apply_vision_fallback_inner(state, req, reason))
        .await
        .is_err()
    {
        // On timeout, apply placeholders to any images the inner loop
        // did not reach yet so the request can still proceed.
        let config = state.config();
        let remaining = crate::media::collect::collect(req);
        for (slot, _) in &remaining {
            crate::media::transform::replace(
                req,
                slot,
                &crate::media::transform::Replacement::Placeholder(
                    config.vision.placeholder.clone(),
                ),
            );
        }
        tracing::warn!(
            target: TRACE_TARGET,
            reason,
            images = remaining.len(),
            "vision fallback timed out after {}s; remaining images replaced with placeholder",
            timeout.as_secs()
        );
    }
}

/// Inner implementation of the vision fallback, extracted so it can be
/// wrapped in an aggregate timeout.
async fn apply_vision_fallback_inner(state: &AppState, req: &mut ChatRequest, reason: &str) {
    let config = state.config();
    let images = crate::media::collect::collect(req);
    if images.is_empty() {
        return;
    }
    let target = crate::media::vision::resolve(&config);
    if target.is_none() {
        // No vision model configured: every image becomes the honest
        // placeholder rather than an error, so the request can still go.
        for (slot, _) in &images {
            crate::media::transform::replace(
                req,
                slot,
                &crate::media::transform::Replacement::Placeholder(
                    config.vision.placeholder.clone(),
                ),
            );
        }
        tracing::warn!(
            target: TRACE_TARGET,
            images = images.len(),
            reason,
            "no vision model configured; images replaced with the placeholder"
        );
        return;
    }
    let target = target.unwrap();
    let candidate = Candidate {
        exposed_id: target.entry.exposed_id(),
        entry: target.entry.clone(),
        provider: target.provider.clone(),
        degraded: false,
        credential: None,
        rate_quote: None,
    };
    let selected = state
        .router
        .execution_options(&config, &candidate)
        .into_iter()
        .next();
    let Some(candidate) = selected.filter(|candidate| {
        credentials::validate_execution(state, candidate).is_ok()
            && credentials::validate_budget_price(state, candidate, true).is_ok()
    }) else {
        for (slot, _) in &images {
            crate::media::transform::replace(
                req,
                slot,
                &crate::media::transform::Replacement::Placeholder(
                    config.vision.placeholder.clone(),
                ),
            );
        }
        return;
    };
    let target = crate::media::vision::VisionTarget {
        entry: candidate.entry.clone(),
        provider: candidate.provider.clone(),
    };

    let mut described = 0;
    let mut placeholders = 0;
    let mut refused_by_budget = 0;
    for (slot, source) in &images {
        // Every description is its own paid call to the vision provider, so
        // every one is gated like any other request before it leaves: the
        // shared verdict covers global, the provider it will actually reach,
        // and that provider's tier. A fixed vision target cannot follow a
        // degrade to another tier, so anything short of an allowance means
        // "not this call" — and because a charge lands in the ledger
        // immediately, the image that crosses the line completes while the
        // next one is already stopped.
        //
        // Admission residual, deliberately accepted: this auxiliary call does
        // not take a permit of its own. The request that made it already holds
        // the permits for its own resolution, and acquiring the vision
        // provider's scope here — possibly ordered before one already held —
        // could invert the canonical order and deadlock two requests that
        // crossed. So the vision provider's own budget is checked and charged
        // but not serialised by its own permit: two requests that both call the
        // same vision provider, with no shared global or provider scope in
        // their resolution, can overshoot that one budget by more than one
        // call. A global limit still serialises them, because the calling
        // request holds the global permit across this loop.
        let verdict =
            state.budget_verdict(std::slice::from_ref(&target.provider.id), target.entry.tier);
        if !matches!(verdict, Verdict::Allow) {
            refused_by_budget += 1;
            tracing::warn!(
                target: TRACE_TARGET,
                reason,
                vision_model = target.entry.exposed_id(),
                vision_provider = target.provider.id.as_str(),
                verdict = ?verdict,
                "vision fallback skipped by budget; image replaced with the placeholder"
            );
            crate::media::transform::replace(
                req,
                slot,
                &crate::media::transform::Replacement::Placeholder(
                    config.vision.placeholder.clone(),
                ),
            );
            continue;
        }

        let body = crate::media::vision::encode_description(
            &target,
            source,
            req.client_identity.as_deref(),
            &req.client_headers,
        );
        let Ok(body) = body else {
            crate::media::transform::replace(
                req,
                slot,
                &crate::media::transform::Replacement::Placeholder(
                    config.vision.placeholder.clone(),
                ),
            );
            placeholders += 1;
            continue;
        };
        let mut identity = client_for(req, &candidate.provider);
        let key = match state.api_key(&candidate.provider) {
            Ok(key) => key,
            Err(_) => {
                crate::media::transform::replace(
                    req,
                    slot,
                    &crate::media::transform::Replacement::Placeholder(
                        config.vision.placeholder.clone(),
                    ),
                );
                placeholders += 1;
                continue;
            }
        };
        let key = match console_key(state, &candidate, key, &mut identity).await {
            Ok(key) => key,
            Err(_) => {
                crate::media::transform::replace(
                    req,
                    slot,
                    &crate::media::transform::Replacement::Placeholder(
                        config.vision.placeholder.clone(),
                    ),
                );
                placeholders += 1;
                continue;
            }
        };
        if credentials::validate_execution(state, &candidate).is_err()
            || credentials::validate_budget_price(state, &candidate, true).is_err()
            || !state.router.credential_available(&candidate)
        {
            crate::media::transform::replace(
                req,
                slot,
                &crate::media::transform::Replacement::Placeholder(
                    config.vision.placeholder.clone(),
                ),
            );
            placeholders += 1;
            continue;
        }
        let mut attempt = match auxiliary::AuxiliaryAttempt::begin(
            state,
            &candidate,
            identity.observation.clone(),
        ) {
            Ok(attempt) => attempt,
            Err(_) => break,
        };
        let started = std::time::Instant::now();
        let outcome = state
            .upstream
            .send_with_identity(&target.provider, key.as_deref(), &body, &identity)
            .await;
        if attempt.finish(&outcome).is_err() {
            break;
        }
        let latency_ms = started.elapsed().as_millis() as f64;
        let model_id = target.entry.exposed_id();
        let replacement = match outcome {
            Ok(resp) => {
                described += 1;
                // The vision model is real traffic to a real provider, so
                // its attempt is reported through the same canonical
                // adapters as any other: a success keeps the health view
                // from being failure-only, which would otherwise open the
                // breaker for a model that answers far more often than it
                // fails.
                state
                    .router
                    .report_success(&model_id, latency_ms as u64, &state.config().routing);
                state.router.record_classified_outcome(
                    &model_id,
                    &target.provider.id,
                    latency_ms,
                    None,
                    true,
                    None,
                );
                // The auxiliary attempt already committed its own exact quote
                // and charge. The main request must not charge it again.
                crate::media::transform::Replacement::Description(
                    crate::media::vision::description_text(&resp),
                )
            }
            Err(e) => {
                placeholders += 1;
                // An auxiliary failure is still an observed failure of the
                // model that was asked, reported through the same canonical
                // adapter as any other attempt.
                state.router.note_candidate_retry_after(&candidate, &e);
                state.router.record_candidate_failure(
                    &candidate,
                    &e.classified(),
                    &state.config().routing,
                );
                tracing::warn!(
                    target: TRACE_TARGET,
                    vision_model = model_id.as_str(),
                    error = %e,
                    "vision description failed; using the placeholder for this image"
                );
                crate::media::transform::Replacement::Placeholder(config.vision.placeholder.clone())
            }
        };
        crate::media::transform::replace(req, slot, &replacement);
    }
    tracing::info!(
        target: TRACE_TARGET,
        reason,
        vision_model = target.entry.exposed_id(),
        vision_provider = target.provider.id.as_str(),
        described,
        placeholders,
        refused_by_budget,
        "vision fallback applied"
    );
}

/// Replace a request's key with the resolved OpenCode Console access token and
/// set the billing org on the identity. A no-op for every other provider, so the
/// key the secret store produced is used unchanged.
#[allow(unused_variables, unused_mut)] // used only under the `opencode` feature
pub(super) async fn console_key(
    state: &AppState,
    candidate: &Candidate,
    key: Option<String>,
    client: &mut ClientIdentity,
) -> Result<Option<String>> {
    #[cfg(feature = "opencode")]
    if candidate.provider.kind == crate::config::ProviderKind::OpenCodeConsole {
        let (token, org) = state.console_credential(&candidate.provider).await?;
        client.org_id = org;
        return Ok(Some(token));
    }
    Ok(key)
}
