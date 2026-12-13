//! One streaming call, end to end.

use std::collections::VecDeque;
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::Value;

use super::errors::truncate;
use super::headers::anonymous_identity;
use super::{EventStream, Upstream};
use crate::config::{ClientIdentity, ProviderConfig};
use crate::error::{Error, Result};
use crate::ir::StreamEvent;
use crate::protocol::{self, SseDecoder, StreamParser};
impl Upstream {
    /// Streaming call, yielding canonical events.
    pub async fn stream(
        &self,
        provider: &ProviderConfig,
        api_key: Option<&str>,
        body: &Value,
        upstream_model: &str,
    ) -> Result<EventStream> {
        let identity = anonymous_identity(provider);
        self.stream_with_identity(provider, api_key, body, upstream_model, &identity)
            .await
    }

    /// Streaming call for one already resolved client identity.
    ///
    /// The identity is resolved once, before the handshake retry loop, so every
    /// replayed attempt carries the same fingerprint and the same forwarded
    /// client headers — a retry must not look like a different client.
    ///
    /// Retries are allowed here: a caller using this form has no plan to fail
    /// over to.
    pub async fn stream_with_identity(
        &self,
        provider: &ProviderConfig,
        api_key: Option<&str>,
        body: &Value,
        upstream_model: &str,
        client: &ClientIdentity,
    ) -> Result<EventStream> {
        self.stream_with_identity_policy(provider, api_key, body, upstream_model, client, false)
            .await
    }

    /// Streaming call whose handshake knows whether a fallback exists.
    ///
    /// `can_fail_over` turns a retryable failure into a handover: with another
    /// candidate behind this one, moving on is faster than waiting out a rate
    /// limit, and the router already owns that decision.
    pub async fn stream_with_identity_policy(
        &self,
        provider: &ProviderConfig,
        api_key: Option<&str>,
        body: &Value,
        upstream_model: &str,
        client: &ClientIdentity,
        can_fail_over: bool,
    ) -> Result<EventStream> {
        // The handshake (DNS, connect, TLS, request upload, response status) is
        // retried by the shared policy: transient failures and gateway blips
        // happen before any bytes of the answer exist, and a rate limit is a
        // window that reopens. Every replay carries the same fingerprint.
        let body = super::history::prepare(provider, body)?;
        let mut retries = 0u32;
        #[cfg(feature = "opencode")]
        if client.profile == crate::config::ProviderClientProfile::OpenCodeCli {
            if let Some(session) = client.session.as_deref() {
                if !crate::opencode::is_session_registered(session) {
                    self.register_opencode_session(provider, client, session)
                        .await;
                }
            }
        }
        let response = loop {
            let url = provider.chat_url();
            let request = self
                .request_for(provider, &url, reqwest::Method::POST, api_key, client)
                .await?
                .json(body.as_ref());
            let result = tokio::time::timeout(
                Duration::from_secs(provider.timeout_secs),
                self.execute_request(provider, &url, request),
            )
            .await
            .map_err(|_| Error::Timeout(provider.timeout_secs))
            .and_then(|r| r);
            let response = match result {
                Ok(response) => response,
                Err(err) => match super::retry_advice(&err, retries, can_fail_over, 2) {
                    Some(delay) => {
                        tracing::warn!(
                            provider = %provider.name,
                            retry = retries + 1,
                            wait_ms = delay.as_millis(),
                            error = %err,
                            "retryable handshake failure, retrying the same candidate"
                        );
                        tokio::time::sleep(delay).await;
                        retries += 1;
                        continue;
                    }
                    None => return Err(err),
                },
            };

            let status = response.status();
            client.reply_headers.capture(response.headers());
            if status.is_success() {
                break response;
            }
            let retry_after = super::retry_after(response.headers());
            // Error bodies are small, but a stalled upstream must not hold the
            // request forever on this path — non-stream calls time this read.
            let text = match tokio::time::timeout(
                Duration::from_secs(provider.timeout_secs),
                response.text(),
            )
            .await
            {
                Ok(Ok(text)) => text,
                _ => String::new(),
            };
            let err = Error::Upstream {
                provider: provider.name.clone(),
                status: status.as_u16(),
                body: truncate(&text, 2000),
                retry_after,
            };
            if client.native_anthropic {
                if let Ok(value) = serde_json::from_str::<Value>(&text) {
                    client
                        .reply_headers
                        .capture_native_error(status.as_u16(), &value);
                }
            }
            if let Some(delay) = super::retry_advice(&err, retries, can_fail_over, 2) {
                tracing::warn!(
                    provider = %provider.name,
                    retry = retries + 1,
                    wait_ms = delay.as_millis(),
                    status = status.as_u16(),
                    "retryable handshake status, retrying the same candidate"
                );
                tokio::time::sleep(delay).await;
                retries += 1;
                continue;
            }
            // Capture only accounting metadata before dropping this error body.
            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                super::observation::capture(&client.observation, provider.dialect(), &value);
            }
            return Err(err);
        };

        // A relay can return a JSON error under HTTP 200 even when the client
        // asked for SSE. Retain a bounded copy for the EOF error check; normal
        // SSE parsing and its no-replay-after-output boundary stay unchanged.
        let error_body = (!response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.to_ascii_lowercase().starts_with("text/event-stream")))
        .then(Vec::new);
        let retry_after = super::retry_after(response.headers());
        let native_anthropic =
            provider.dialect() == crate::ir::Dialect::Anthropic && client.native_anthropic;
        let state = StreamState {
            body: response.bytes_stream(),
            decoder: SseDecoder::new(),
            parser: if native_anthropic {
                Box::new(protocol::anthropic::AnthropicStreamParser::native(
                    upstream_model,
                ))
            } else {
                protocol::stream_parser(provider.dialect(), upstream_model)
            },
            pending: VecDeque::new(),
            provider: provider.name.clone(),
            retry_after,
            idle: Duration::from_secs(provider.timeout_secs),
            done: false,
            terminal_error: None,
            error_body,
            native_review: native_anthropic,
            native_stopped: false,
            native_output_started: false,
            observation: client.observation.clone(),
            reply_headers: client.reply_headers.clone(),
            dialect: provider.dialect(),
        };

        let mut stream: EventStream = Box::pin(futures_util::stream::unfold(
            state,
            |mut state| async move {
                loop {
                    if let Some(event) = state.pending.pop_front() {
                        return Some((Ok(event), state));
                    }
                    if state.done {
                        // A body that ended without a normal terminal still
                        // hands the client the events its parser closed out;
                        // the truncation follows as the stream's last word.
                        if let Some(err) = state.terminal_error.take() {
                            return Some((Err(err), state));
                        }
                        return None;
                    }
                    match tokio::time::timeout(state.idle, state.body.next()).await {
                        Err(_) => {
                            state.done = true;
                            return Some((Err(Error::Timeout(state.idle.as_secs())), state));
                        }
                        Ok(None) => {
                            state.done = true;
                            if let Some(body) = state.error_body.take() {
                                if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                                    super::observation::capture(
                                        &state.observation,
                                        state.dialect,
                                        &value,
                                    );
                                }
                                let body = String::from_utf8_lossy(&body);
                                if crate::failure::is_session_binding_invalidated(200, &body) {
                                    state.terminal_error = Some(Error::Upstream {
                                        provider: state.provider.clone(),
                                        status: 200,
                                        body: body.into_owned(),
                                        retry_after: None,
                                    });
                                    continue;
                                }
                            }
                            // `finish()` closes dangling blocks, but it is not
                            // proof the answer finished: only a real terminal
                            // event is, and its absence is reported as an
                            // interruption rather than a success.
                            let normal = if state.native_review {
                                state.native_stopped
                            } else {
                                state.parser.saw_normal_terminal()
                            };
                            let usage = state.parser.reported_usage();
                            state
                                .pending
                                .extend(state.parser.finish().into_iter().filter(|event| {
                                    // A decoder's EOF cleanup is not a successful
                                    // terminal. In particular, never let an auto
                                    // reviewer approve tools from a truncated body
                                    // before the interruption below reaches it.
                                    normal || !matches!(event, StreamEvent::Stop { .. })
                                }));
                            if !normal {
                                state.terminal_error = Some(Error::InterruptedStream { usage });
                            }
                        }
                        Ok(Some(Err(source))) => {
                            state.done = true;
                            let provider = state.provider.clone();
                            return Some((Err(source.into_upstream(&provider)), state));
                        }
                        Ok(Some(Ok(chunk))) => {
                            if let Some(body) = state.error_body.as_mut() {
                                if body.len().saturating_add(chunk.len()) <= 64 * 1024 {
                                    body.extend_from_slice(&chunk);
                                } else {
                                    state.error_body = None;
                                }
                            }
                            for frame in state.decoder.push(&chunk) {
                                if let Ok(value) = frame.json() {
                                    super::observation::capture(
                                        &state.observation,
                                        state.dialect,
                                        &value,
                                    );
                                }
                                let value = if state.native_review {
                                    match frame.json() {
                                        Ok(value) => Some(value),
                                        Err(error) => {
                                            state.done = true;
                                            state.terminal_error = Some(error);
                                            break;
                                        }
                                    }
                                } else {
                                    None
                                };
                                let kind = frame
                                    .event
                                    .as_deref()
                                    .or_else(|| {
                                        value
                                            .as_ref()
                                            .and_then(|v| v.get("type"))
                                            .and_then(Value::as_str)
                                    })
                                    .or_else(|| {
                                        value
                                            .as_ref()
                                            .and_then(|v| v.get("error"))
                                            .filter(|error| !error.is_null())
                                            .map(|_| "error")
                                    })
                                    .unwrap_or("");
                                let extension = state.native_review
                                    && !matches!(
                                        kind,
                                        "message_start"
                                            | "content_block_start"
                                            | "content_block_delta"
                                            | "content_block_stop"
                                            | "message_delta"
                                            | "message_stop"
                                            | "ping"
                                            | "error"
                                    );
                                let native_stop = kind == "message_stop";
                                if state.native_review
                                    && matches!(kind, "content_block_start" | "content_block_delta")
                                {
                                    state.native_output_started = true;
                                }
                                let parsed = if extension {
                                    Ok(Vec::new())
                                } else {
                                    state.parser.push(&frame)
                                };
                                match parsed {
                                    Ok(events) => {
                                        if state.native_review && !native_stop {
                                            state.observation.observe_parsed_usage(
                                                &Default::default(),
                                                state.parser.reported_usage(),
                                            );
                                        }
                                        for event in &events {
                                            super::observation::capture_event(
                                                &state.observation,
                                                event,
                                            );
                                        }
                                        if let Some(data) = value {
                                            state.native_stopped |= native_stop;
                                            state.pending.push_back(StreamEvent::Native {
                                                dialect: crate::ir::Dialect::Anthropic,
                                                event: frame.event,
                                                data,
                                                canonical: events,
                                            });
                                        } else {
                                            state.pending.extend(events);
                                        }
                                    }
                                    Err(mut err) => {
                                        if state.native_review
                                            && state.native_output_started
                                            && kind == "error"
                                        {
                                            if let Some(data) = value {
                                                state.reply_headers.capture_native_error(
                                                    err.status().as_u16(),
                                                    &data,
                                                );
                                                state.pending.push_back(StreamEvent::Native {
                                                    dialect: crate::ir::Dialect::Anthropic,
                                                    event: frame.event,
                                                    data,
                                                    canonical: Vec::new(),
                                                });
                                            }
                                        }
                                        let class = err.classified().class;
                                        if let Error::Upstream {
                                            provider,
                                            status,
                                            body,
                                            retry_after,
                                        } = &mut err
                                        {
                                            // Parsers know the model, not the
                                            // provider or handshake headers.
                                            *provider = state.provider.clone();
                                            *retry_after = state.retry_after;
                                            let payload = serde_json::from_str::<Value>(body)
                                                .unwrap_or_default();
                                            let detail =
                                                crate::failure::upstream_error_detail(&payload);
                                            tracing::warn!(provider = %state.provider,
                                                error_status = *status, failure_class = ?class,
                                                error_type = %error_token(detail.get("type")),
                                                error_code = %error_token(detail.get("code")),
                                                "upstream SSE reported an error");
                                        } else {
                                            tracing::warn!(provider = %state.provider,
                                                error = %err.safe_message(), failure_class = ?class,
                                                "upstream SSE parser rejected an event");
                                        }
                                        state.done = true;
                                        // Preserve deltas parsed earlier in this
                                        // same network chunk before reporting a
                                        // later error. Otherwise first-byte
                                        // inspection could replay partial output.
                                        state.terminal_error = Some(err);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            },
        ));
        // HTTP 200 is not sufficient proof of a successful SSE handshake:
        // relays can put an upstream 429/402 in response.failed before any
        // answer. Watch only the opening of the stream — a relay that rejects a
        // request refuses it before doing any model work — so a slow first
        // token is released rather than held or failed. Nothing buffered here
        // has been published, so an error may still fail over safely; a silent
        // or cut opening stays the client's terminal error, as it always was.
        const ERROR_PREFACE: Duration = Duration::from_secs(3);
        let mut prefix = Vec::new();
        let mut tail_error = None;
        let deadline = ERROR_PREFACE.min(Duration::from_secs(provider.timeout_secs));
        loop {
            match tokio::time::timeout(deadline, stream.next()).await {
                // A slow model with no output yet is not a failed handshake.
                Err(_) | Ok(None) => break,
                Ok(Some(Ok(event))) => {
                    let output = matches!(
                        event,
                        StreamEvent::TextDelta { .. }
                            | StreamEvent::ThinkingDelta { .. }
                            | StreamEvent::ToolUseStart { .. }
                            | StreamEvent::RedactedThinking { .. }
                            | StreamEvent::Stop { .. }
                    ) || matches!(&event, StreamEvent::Native { event, data, .. }
                        if matches!(event.as_deref().or_else(|| data.get("type").and_then(Value::as_str)),
                            Some("content_block_start" | "content_block_delta" | "message_stop")));
                    prefix.push(Ok(event));
                    if output {
                        break;
                    }
                    if prefix.len() >= 256 {
                        return Err(Error::BadUpstreamPayload(
                            "upstream sent too many lifecycle events before any output".into(),
                        ));
                    }
                }
                Ok(Some(Err(err))) => {
                    if matches!(err, Error::InterruptedStream { .. }) {
                        // The body ended before the answer started. That is the
                        // stream's own last word, delivered at the status line
                        // the caller already holds, not a second 502.
                        tail_error = Some(err);
                        break;
                    }
                    return Err(err);
                }
            }
        }
        let tail = futures_util::stream::iter(tail_error.map(Err));
        Ok(Box::pin(
            futures_util::stream::iter(prefix).chain(stream).chain(tail),
        ))
    }
}

struct StreamState {
    body: super::response::BodyStream,
    decoder: SseDecoder,
    parser: Box<dyn StreamParser>,
    pending: VecDeque<StreamEvent>,
    provider: String,
    retry_after: Option<Duration>,
    idle: Duration,
    done: bool,
    /// Set when the body ended without a normal terminal: the error is yielded
    /// after the parser's closing events, so the client keeps everything it
    /// already received before the cut is reported.
    terminal_error: Option<Error>,
    /// Non-SSE replies can contain a relay error despite HTTP 200. At most 64 KiB.
    error_body: Option<Vec<u8>>,
    native_review: bool,
    native_stopped: bool,
    native_output_started: bool,
    observation: crate::ir::AttemptObservation,
    reply_headers: crate::ir::ReplyHeaders,
    dialect: crate::ir::Dialect,
}

/// Diagnostics carry bounded machine tokens, never an upstream message/body.
fn error_token(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(value)) => value
            .chars()
            .take(64)
            .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.'))
            .collect(),
        Some(Value::Number(value)) => value.to_string(),
        _ => String::new(),
    }
}
