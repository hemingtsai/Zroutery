//! Recover the Responses conversation before computing routing requirements.

use std::collections::HashSet;

use serde_json::Value;

use super::responses_native;
use crate::config::ModelTier;
use crate::error::{Error, Result};
use crate::ir::{ChatRequest, Dialect, Message, ResponseStatus, ResponseStore, StoredResponse};
use crate::protocol;
use crate::registry::{Registry, Resolution};

/// How many prior turns a `previous_response_id` chain may replay.
/// The chain is walked newest to oldest, so this is also the bound on how much
/// work a single continuation request can create before any upstream call.
const MAX_CONTINUATION_TURNS: usize = 32;

/// The byte budget for one continuation's replayed history.
///
/// Measured over the stored input and output items that are about to become
/// messages, so an oversized chain is refused before it reaches a provider.
const MAX_CONTINUATION_BYTES: usize = 1 << 20;

/// Size of one stored item list, as the bytes a request would carry.
fn items_bytes(items: &[Value]) -> usize {
    items.iter().map(|item| item.to_string().len()).sum()
}

/// The wire name of a stored response's status, for a refusal message.
fn response_status_name(status: ResponseStatus) -> &'static str {
    match status {
        ResponseStatus::Queued => "queued",
        ResponseStatus::InProgress => "in progress",
        ResponseStatus::Completed => "completed",
        ResponseStatus::Failed => "failed",
        ResponseStatus::Cancelled => "cancelled",
    }
}

/// Resolve a Responses API continuation, expanding the prior conversation.
///
/// Returns the input items to store for *this* request (normalized from the raw
/// body, never the expanded history — a chain must not duplicate itself) and the
/// prior id when one was accepted.
///
/// `previous_response_id` is only accepted when the prior response exists and
/// may actually be continued, and its conversation is then replayed into the
/// request's messages ahead of the current turn. Every way that can fail is an
/// explicit error: an unknown or deleted prior, one that was never retained, a
/// non-completed prior, a chain longer than [`MAX_CONTINUATION_TURNS`] or
/// larger than [`MAX_CONTINUATION_BYTES`], and a chain that loops. Silently
/// ignoring the field would answer the wrong question with the right status.
pub(super) fn expand_continuation(
    registry: &Registry,
    store: &ResponseStore,
    body: &Value,
    req: &mut ChatRequest,
) -> Result<(Vec<Value>, Option<String>)> {
    let config = registry.config();
    let native = registry
        .resolve(&req.model)
        .ok()
        .is_some_and(|resolution| match resolution {
            Resolution::Direct(id) => registry
                .entry(&id)
                .ok()
                .and_then(|entry| config.provider(&entry.provider_id))
                .is_some_and(|provider| provider.dialect() == Dialect::OpenAIResponses),
            Resolution::Tier(tier) => ModelTier::ALL
                .into_iter()
                .skip_while(|candidate| *candidate < tier)
                .any(|candidate| responses_native::tier_has_native_candidate(registry, candidate)),
        });
    let input_items = protocol::responses::input_items(body);
    let Some(previous) = body.get("previous_response_id").and_then(Value::as_str) else {
        return Ok((input_items, None));
    };
    let previous = previous.to_string();
    // An upstream response reference is not in the gateway's local store.
    // Preserve it only on the native wire; a Chat/Anthropic candidate must not
    // interpret the missing history as an empty conversation.
    if native
        && store.get(&previous).is_none()
        && req.responses_body.is_some()
        && req.responses_native_only
    {
        return Ok((input_items, Some(previous)));
    }

    let mut chain: Vec<StoredResponse> = Vec::new();
    let mut visited: HashSet<String> = HashSet::new();
    let mut cursor = Some(previous.clone());
    let mut bytes = 0usize;
    while let Some(id) = cursor {
        if !visited.insert(id.clone()) {
            return Err(Error::invalid(format!(
                "`previous_response_id` chain loops back to `{id}`"
            )));
        }
        if chain.len() >= MAX_CONTINUATION_TURNS {
            return Err(Error::invalid(format!(
                "`previous_response_id` chain is longer than {MAX_CONTINUATION_TURNS} turns"
            )));
        }
        let stored = store.get(&id).ok_or_else(|| {
            Error::invalid(format!(
                "`previous_response_id` `{id}` is not available to continue"
            ))
        })?;
        if stored.status != ResponseStatus::Completed {
            return Err(Error::invalid(format!(
                "`previous_response_id` `{id}` is {} and cannot be continued",
                response_status_name(stored.status)
            )));
        }
        bytes += items_bytes(&stored.input) + items_bytes(&stored.output);
        if bytes > MAX_CONTINUATION_BYTES {
            return Err(Error::invalid(format!(
                "`previous_response_id` history is larger than {MAX_CONTINUATION_BYTES} bytes"
            )));
        }
        cursor = stored.previous_response_id.clone();
        chain.push(stored);
    }

    // Oldest turn first, so the replayed messages read in conversation order.
    chain.reverse();
    if let Some(original) = &req.responses_body {
        let mut expanded = original.clone();
        let mut items = Vec::new();
        for stored in &chain {
            items.extend(stored.input.clone());
            items.extend(stored.output.clone());
        }
        items.extend(input_items.clone());
        expanded["input"] = Value::Array(items);
        expanded
            .as_object_mut()
            .unwrap()
            .remove("previous_response_id");
        let mut decoded = protocol::responses::decode_request(expanded)?;
        decoded.client_identity = req.client_identity.clone();
        decoded.client_headers = req.client_headers.clone();
        *req = decoded;
        return Ok((input_items, Some(previous)));
    }
    let mut history: Vec<Message> = Vec::new();
    for stored in &chain {
        history.extend(protocol::responses::decode_history(&stored.input)?);
        history.extend(protocol::responses::decode_history(&stored.output)?);
    }
    let current = std::mem::take(&mut req.messages);
    req.messages = history;
    req.messages.extend(current);
    Ok((input_items, Some(previous)))
}
