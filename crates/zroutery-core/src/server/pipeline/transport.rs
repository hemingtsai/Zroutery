//! The shared buffered send and decision-reply translation.

use serde_json::Value;

use super::AppState;
use crate::config::ClientIdentity;
use crate::error::{Error, Result};
#[cfg(feature = "opencode")]
use crate::protocol;
use crate::query::RequestKind;
use crate::router::Candidate;

/// Send one buffered request, folding an SSE-only upstream back into a response.
///
/// OpenCode's free tier forces `stream: true` (its gate rejects a non-streaming
/// request), so a non-streaming client's answer arrives as SSE. That case is
/// collected back into one [`crate::ir::ChatResponse`] here; every other provider
/// uses the plain buffered send.
pub(super) async fn buffered_upstream_once(
    state: &AppState,
    candidate: &Candidate,
    key: Option<&str>,
    body: &Value,
    client: &ClientIdentity,
    kind: RequestKind,
) -> Result<crate::ir::ChatResponse> {
    // A decision endpoint answers with a probability rather than a message, so
    // the answer is read as a probability and then *spoken back* in the
    // client's own protocol. Nothing downstream has to know which kind of
    // model answered, and the client sees exactly what a language model's
    // verdict would have looked like.
    if candidate.provider.kind.is_decision() {
        let reply = state
            .upstream
            .send_decision_with_identity(&candidate.provider, key, body, client)
            .await?;
        let threshold = candidate.provider.decision.threshold;
        let verdict = crate::classifier::verdict_from_decision(Some(reply.decision), threshold);
        let mut response = decision_response(kind, verdict, &candidate.entry.upstream_model);
        response.usage = reply.usage.unwrap_or_default();
        // Store structured evidence only. The synthetic response model above is
        // a configured name, not something the decision endpoint declared.
        crate::ir::capture_declaration_in_passthrough(&mut response.passthrough, &reply.declared);
        response.passthrough.insert(
            "zroutery.internal.decision_verdict".into(),
            serde_json::to_value(verdict)
                .map_err(|_| Error::internal("cannot represent decision verdict"))?,
        );
        return Ok(response);
    }
    #[cfg(feature = "opencode")]
    if client.profile == crate::config::ProviderClientProfile::OpenCodeCli
        && !client.native_anthropic
    {
        use futures_util::StreamExt as _;
        let mut stream = state
            .upstream
            .stream_with_identity_policy(
                &candidate.provider,
                key,
                body,
                &candidate.entry.upstream_model,
                client,
                true, // Pipeline owns every retry and its durable attempt ID.
            )
            .await?;
        let mut collector = protocol::StreamCollector::default();
        while let Some(event) = stream.next().await {
            // A mid-stream error is a real failure, not an empty answer.
            collector.push(&event?);
        }
        return Ok(collector.finish());
    }
    state
        .upstream
        .send_with_identity(&candidate.provider, key, body, client)
        .await
}

/// The answer a decision model's probability is spoken back as.
///
/// A decision endpoint has no message of its own — it has a probability — and
/// the client that asked the question expects a verdict in its own protocol.
/// So the verdict is written as the text a language model's answer would have
/// been, and the rest of the pipeline carries it unchanged.
pub(super) fn decision_response(
    kind: RequestKind,
    verdict: crate::classifier::ClassifierVerdict,
    model: &str,
) -> crate::ir::ChatResponse {
    crate::ir::ChatResponse {
        // An id of its own, and not a constant: the decision protocol has no
        // id to carry, and two answers that shared one would be two answers a
        // client could not tell apart.
        id: format!("zroutery-decision-{}", uuid::Uuid::new_v4().simple()),
        model: model.to_string(),
        content: vec![crate::ir::ContentBlock::text(
            crate::classifier::verdict_text_for(kind, verdict),
        )],
        stop_reason: crate::ir::StopReason::EndTurn,
        stop_sequence: None,
        usage: crate::ir::Usage::default(),
        passthrough: Default::default(),
    }
}
