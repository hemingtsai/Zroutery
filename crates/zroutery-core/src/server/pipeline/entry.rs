//! Chat ingress and native token counting.

use std::sync::Arc;

use axum::response::Response;
use serde_json::Value;

use super::client::{client_for, client_identity};
use super::continuation::expand_continuation;
use super::execution::{buffered_chat, stream_chat};
use super::planning::{plan_request, PlannedRequest};
use super::prepare::console_key;
use super::rejection::reject;
use super::{
    anthropic_native, codex_auto, credentials, error_response, safeguards, AppState, TRACE_TARGET,
};
use crate::error::{Error, Result};
use crate::ir::{ChatRequest, Dialect};
use crate::protocol::{self, openai};
use crate::query::RequestKind;

/// The native optional tokenizer endpoint does not perform inference or create
/// an accounting attempt. Only a missing endpoint falls back to the estimate.
pub(in crate::server) async fn native_count_tokens(
    state: &AppState,
    req: &ChatRequest,
    original: &Value,
) -> Result<Option<(Value, crate::ir::ReplyHeaders)>> {
    let registry = state.registry();
    let Ok(resolution) = registry.resolve(&req.model) else {
        return Ok(None);
    };
    let mut native_req = req.clone();
    native_req.anthropic_native_only = true;
    let registry = anthropic_native::registry_for(&native_req, &registry);
    let plan = match state.router.plan(&registry, &resolution, &[]) {
        Ok(plan) => plan,
        Err(_) => return Ok(None),
    };
    let plan = credentials::expand_inference_keys(state, plan, usize::MAX)?;
    let Some(candidate) = plan
        .into_iter()
        .find(|candidate| candidate.provider.dialect() == Dialect::Anthropic)
    else {
        return Ok(None);
    };
    credentials::validate_execution(state, &candidate)?;
    let mut client = client_for(req, &candidate.provider);
    let key = state.api_key(&candidate.provider)?;
    let key = console_key(state, &candidate, key, &mut client).await?;
    let mut body = original.clone();
    body["model"] = serde_json::json!(candidate.entry.upstream_model);
    crate::protocol::anthropic::apply_version(
        &mut body,
        crate::upstream::anthropic_version_for(&candidate.provider, req),
    )?;
    let url = format!(
        "{}/count_tokens",
        candidate.provider.chat_url().trim_end_matches('/')
    );
    match state
        .upstream
        .count_messages_tokens(&candidate.provider, key.as_deref(), &url, &body, &client)
        .await
    {
        Ok(body) => Ok(Some((body, req.reply_headers.clone()))),
        Err(Error::Upstream {
            status: 404 | 405, ..
        }) => Ok(None),
        Err(error) => Err(error),
    }
}

pub(in crate::server) async fn handle_chat(
    state: Arc<AppState>,
    dialect: Dialect,
    headers: axum::http::HeaderMap,
    body: Value,
) -> Response {
    if let Err(error) = state.accounting_ready() {
        return error_response(dialect, &error);
    }
    let include_usage = dialect == Dialect::OpenAI && openai::wants_stream_usage(&body);

    let mut req = match protocol::decode_request(dialect, body.clone()) {
        Ok(r) => r,
        Err(e) => return error_response(dialect, &e),
    };
    // The auth middleware already validated the gateway credential. Receiving
    // this client's chat confirms connectivity regardless of upstream success;
    // waiting for a terminal record leaves long streams and failed sends
    // incorrectly labelled as an unconfirmed client route.
    state
        .stats
        .observe_client(&crate::client::identify(&headers, None), chrono::Utc::now());
    // Client identity is request context. It is carried alongside the IR so
    // every provider attempt, including retries and auxiliary calls, can use
    // the provider's resolved client profile, and so that the profile's
    // passthrough set can be resolved from the real inbound headers.
    req.client_identity = client_identity(&headers);
    req.client_headers = headers.clone();

    // Retention policy, read from the decoded request rather than the raw
    // body, and honoured by every path that could write a response snapshot.
    let storage = protocol::responses::StoragePolicy::from_request(&req);

    let registry = state.registry();
    let config = registry.config();

    // Routing intent: is this the client's main conversation, or a side query
    // (today: Claude Code's Auto Mode classifier) issued alongside it? The
    // classifier arrives with the same model string as main traffic, so the
    // answer comes from the request's shape, never from the model name — and
    // when classifier routing is off, everything is a main request.
    let kind = if config.classifier.enabled {
        let detection = crate::classifier::detect(&headers, &body, &config.classifier.detection);
        if !detection.kind.is_main() {
            tracing::info!(
                target: TRACE_TARGET,
                requested_model = %req.model,
                signature = detection.matched.as_deref().unwrap_or_default(),
                confidence = %format!("{:.2}", detection.confidence),
                "classifier request detected"
            );
        }
        detection.kind
    } else {
        RequestKind::Main
    };
    // Capture the unshaped conversation once. Media/compatibility repairs must
    // not erase the user's constraints from the security review's transcript.
    let server_review = safeguards::ReviewContext::for_request(&req, &registry);
    let review_scopes = server_review
        .as_ref()
        .map(|review| review.admission_scopes())
        .unwrap_or_default();

    // The Responses API lifecycle fields. A continuation is either accepted —
    // the prior conversation is replayed into this request's messages — or the
    // request is rejected with the reason; `previous_response_id` is an
    // instruction to include history, and answering without it is the one
    // outcome that is never allowed. The input items kept for storage are the
    // items as they arrived, normalized so a string `input` is the user turn it
    // means rather than an empty list.
    let (input_items, previous_response_id) = if dialect == Dialect::OpenAIResponses {
        // Capability requirements are derived after history expansion, because
        // a continued conversation can carry images or tools the current turn
        // does not mention.
        match expand_continuation(&registry, &state.response_store, &body, &mut req) {
            Ok(fields) => fields,
            Err(e) => {
                reject(
                    Arc::clone(&state),
                    dialect,
                    req.stream,
                    kind,
                    &req.model,
                    &req.client_headers,
                    &e,
                );
                return error_response(dialect, &e);
            }
        }
    } else {
        (Vec::new(), None)
    };
    req.required_capabilities = req.compute_required_capabilities();

    let PlannedRequest {
        plan,
        routing_decision,
        admission,
        codex_auto_enabled,
        #[cfg(feature = "ml")]
        shadow_input,
    } = match plan_request(
        &state,
        dialect,
        &headers,
        &req,
        &registry,
        kind,
        &review_scopes,
    )
    .await
    {
        Ok(planned) => planned,
        Err(response) => return *response,
    };

    let tool_bridge = req.stream
        && req.responses_tools.as_ref().is_some_and(|tools| {
            tools
                .names
                .values()
                .any(|name| name.custom || name.namespace.is_some())
        });
    if dialect == Dialect::OpenAIResponses && kind.is_main() && (codex_auto_enabled || tool_bridge)
    {
        // Freeform/namespace tools need complete arguments to reverse the
        // bridge even when automatic history cleanup and retries are disabled.
        return codex_auto::handle(
            state,
            req,
            plan,
            input_items,
            previous_response_id,
            storage,
            routing_decision,
            admission,
            #[cfg(feature = "ml")]
            shadow_input,
        )
        .await;
    }
    let reply_headers = req.reply_headers.clone();
    let mut response = if req.stream {
        stream_chat(
            state,
            dialect,
            req,
            plan,
            kind,
            include_usage,
            input_items,
            previous_response_id,
            storage,
            routing_decision,
            admission,
            server_review,
            #[cfg(feature = "ml")]
            shadow_input,
        )
        .await
    } else {
        buffered_chat(
            state,
            dialect,
            req,
            plan,
            kind,
            input_items,
            previous_response_id,
            storage,
            routing_decision,
            admission,
            server_review,
            #[cfg(feature = "ml")]
            shadow_input,
        )
        .await
    };
    if dialect == Dialect::Anthropic && !response.status().is_success() {
        if let Some(body) = reply_headers.native_error(response.status().as_u16()) {
            response
                .headers_mut()
                .remove(axum::http::header::CONTENT_LENGTH);
            *response.body_mut() = axum::body::Body::from(body.to_string());
        }
    }
    reply_headers.apply(response.headers_mut());
    response
}
