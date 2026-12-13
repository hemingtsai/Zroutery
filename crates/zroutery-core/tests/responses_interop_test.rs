//! Regression tests for OpenAI Responses interoperability defects.
//!
//! These exercise the wire shapes an official Responses client actually sends
//! and consumes, rather than only the frames this repository generates.

use serde_json::{json, Value};
use zroutery_core::ir::{
    ChatRequest, ContentBlock, Dialect, MediaSource, Message, Role, StopReason, StreamEvent,
    ToolResultPart, Usage,
};
use zroutery_core::protocol::responses::{
    decode_request, decode_response, encode_request, encode_request_with, ResponsesStreamEncoder,
    ResponsesStreamParser,
};
use zroutery_core::protocol::{SseDecoder, SseFrame, StreamEncoder, StreamParser};

#[test]
fn easy_input_message_without_type_decodes() {
    let body = json!({"model": "m", "input": [{"role": "user", "content": "Hi"}]});
    let req = decode_request(body).unwrap();
    assert_eq!(req.source_dialect, Dialect::OpenAIResponses);
    assert_eq!(req.messages.len(), 1);
    assert!(matches!(req.messages[0].role, Role::User));
    assert_eq!(req.messages[0].content[0].as_text(), Some("Hi"));
}

#[test]
fn message_string_content_decodes_for_both_roles() {
    let body = json!({"model": "m", "input": [
        {"type": "message", "role": "user", "content": "Hi"},
        {"type": "message", "role": "assistant", "content": "Hello"},
    ]});
    let req = decode_request(body).unwrap();
    assert_eq!(req.messages.len(), 2);
    assert!(matches!(req.messages[0].role, Role::User));
    assert!(matches!(req.messages[1].role, Role::Assistant));
    assert_eq!(req.messages[1].content[0].as_text(), Some("Hello"));
}

#[test]
fn system_and_developer_messages_lift_to_instructions() {
    let body = json!({"model": "m", "input": [
        {"role": "system", "content": "be nice"},
        {"role": "developer", "content": [{"type": "input_text", "text": "be terse"}]},
        {"role": "user", "content": "hi"},
    ]});
    let req = decode_request(body).unwrap();
    assert_eq!(req.system.len(), 2);
    assert_eq!(req.system[0].text, "be nice");
    assert_eq!(req.system[1].text, "be terse");
    assert_eq!(req.messages.len(), 1);
    assert_eq!(req.messages[0].content[0].as_text(), Some("hi"));
}

#[test]
fn unsupported_input_items_still_error() {
    let body = json!({"model": "m", "input": [{"type": "computer_call", "call_id": "x"}]});
    assert!(decode_request(body).is_err());
    let body = json!({"model": "m", "input": [{"foo": 1}]});
    assert!(decode_request(body).is_err());
    let body =
        json!({"model": "m", "input": [{"type": "message", "role": "tool", "content": "x"}]});
    assert!(decode_request(body).is_err());
}

#[test]
fn message_image_url_string_decodes() {
    let body = json!({"model": "m", "input": [{
        "type": "message",
        "role": "user",
        "content": [{"type": "input_image", "image_url": "https://example.com/photo.png"}],
    }]});
    let req = decode_request(body).unwrap();
    match &req.messages[0].content[0] {
        ContentBlock::Image { source } => {
            assert_eq!(source.to_data_url(), "https://example.com/photo.png");
        }
        other => panic!("expected image, got {other:?}"),
    }
}

#[test]
fn image_url_data_url_decodes() {
    let data_url = "data:image/png;base64,AAAA";
    let body = json!({"model": "m", "input": [
        {"type": "input_image", "image_url": data_url},
        {"type": "message", "role": "user", "content": [
            {"type": "input_image", "image_url": data_url},
        ]},
    ]});
    let req = decode_request(body).unwrap();
    for message in &req.messages {
        match &message.content[0] {
            ContentBlock::Image { source } => assert_eq!(source.to_data_url(), data_url),
            other => panic!("expected image, got {other:?}"),
        }
    }
}

#[test]
fn tool_result_image_url_string_decodes() {
    let body = json!({"model": "m", "input": [{
        "type": "function_call_output",
        "call_id": "call_1",
        "output": [{"type": "input_image", "image_url": "https://example.com/tool.png"}],
    }]});
    let req = decode_request(body).unwrap();
    let ContentBlock::ToolResult { content, .. } = &req.messages[0].content[0] else {
        panic!("expected tool result");
    };
    let ToolResultPart::Image { source } = &content[0] else {
        panic!("expected image part");
    };
    assert_eq!(source.to_data_url(), "https://example.com/tool.png");
}

#[test]
fn legacy_nested_image_url_still_decodes() {
    let body = json!({"model": "m", "input": [{
        "type": "message",
        "role": "user",
        "content": [{"type": "input_image", "image_url": {"url": "https://example.com/a.png"}}],
    }]});
    let req = decode_request(body).unwrap();
    match &req.messages[0].content[0] {
        ContentBlock::Image { source } => {
            assert_eq!(source.to_data_url(), "https://example.com/a.png");
        }
        other => panic!("expected image, got {other:?}"),
    }
}

// --------------------------------------------------------------- RSP-03

fn frame_payload(frame: &SseFrame) -> Value {
    frame.json().unwrap()
}

#[test]
fn a_failed_response_has_one_standard_error_object_and_is_not_malformed() {
    let mut encoder = ResponsesStreamEncoder::new("m");
    let frames = encoder.error(&zroutery_core::Error::Timeout(5));
    let payload = frame_payload(frames.last().unwrap());
    assert_eq!(payload["type"], "response.failed");
    assert!(payload["response"]["error"]["message"].is_string());
    assert_eq!(payload["response"]["error"]["code"], "timeout_error");
    assert!(payload["response"]["error"].get("error").is_none());

    let mut parser = ResponsesStreamParser::new("m");
    let error = parser.push(&SseFrame { event: Some("response.failed".into()), data: json!({
        "type":"response.failed", "response": {"error": {"code":"insufficient_quota", "message":"insufficient balance"}}
    }).to_string() }).unwrap_err();
    assert_eq!(
        error.classified().class,
        zroutery_core::FailureClass::BalanceExhausted
    );
}

#[test]
fn an_sse_error_envelope_without_type_keeps_its_failure_class() {
    let mut parser = ResponsesStreamParser::new("m");
    let frame = SseFrame {
        event: None,
        data: json!({"error":{
            "type":"rate_limit_error", "message":"too many requests"
        }})
        .to_string(),
    };
    let error = parser.push(&frame).unwrap_err();
    assert_eq!(
        error.classified().class,
        zroutery_core::FailureClass::RateLimit
    );
    assert_eq!(error.status().as_u16(), 429);
}

fn frames_for(events: &[StreamEvent]) -> Vec<SseFrame> {
    let mut enc = ResponsesStreamEncoder::new("m");
    let mut frames = Vec::new();
    for event in events {
        frames.extend(enc.encode(event));
    }
    frames.extend(enc.finish());
    frames
}

fn output_text_deltas(frames: &[SseFrame]) -> String {
    frames
        .iter()
        .filter(|f| f.event.as_deref() == Some("response.output_text.delta"))
        .map(|f| frame_payload(f)["delta"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn text_content_part_starts_with_empty_text() {
    let frames = frames_for(&[
        StreamEvent::Start {
            id: "resp_1".into(),
            model: "m".into(),
            usage: Usage::default(),
        },
        StreamEvent::TextDelta {
            index: 0,
            text: "Hello".into(),
        },
        StreamEvent::TextDelta {
            index: 0,
            text: " world".into(),
        },
        StreamEvent::Stop {
            stop_reason: StopReason::EndTurn,
            stop_sequence: None,
            usage: Usage::default(),
        },
    ]);

    let added: Vec<Value> = frames
        .iter()
        .filter(|f| f.event.as_deref() == Some("response.content_part.added"))
        .map(frame_payload)
        .collect();
    assert_eq!(added.len(), 1, "one text content part");
    assert_eq!(added[0]["part"]["type"], "output_text");
    assert_eq!(added[0]["part"]["text"], "");
    assert!(added[0]["part"]["annotations"].is_array());

    // The deltas a client accumulates must reproduce the model output.
    assert_eq!(output_text_deltas(&frames), "Hello world");
    let done_part = frames
        .iter()
        .find(|f| f.event.as_deref() == Some("response.content_part.done"))
        .map(frame_payload)
        .unwrap();
    assert_eq!(done_part["part"]["text"], "Hello world");

    let completed = frames
        .iter()
        .find(|f| f.event.as_deref() == Some("response.completed"))
        .map(frame_payload)
        .unwrap();
    assert_eq!(
        completed["response"]["output"][0]["content"][0]["text"],
        "Hello world"
    );

    // Every frame carries a monotonic sequence number.
    let sequences: Vec<u64> = frames
        .iter()
        .map(|f| frame_payload(f)["sequence_number"].as_u64().unwrap())
        .collect();
    assert_eq!(sequences, (0..frames.len() as u64).collect::<Vec<_>>());

    // Newer SDKs require logprobs on the text delta and done events.
    for frame in &frames {
        let payload = frame_payload(frame);
        if matches!(
            frame.event.as_deref(),
            Some("response.output_text.delta") | Some("response.output_text.done")
        ) {
            assert!(
                payload["logprobs"].is_array(),
                "{} must carry logprobs",
                frame.event.as_deref().unwrap()
            );
        }
    }
}

// --------------------------------------------------------------- RSP-04

#[test]
fn reasoning_frames_use_the_official_summary_shape_not_message_content_parts() {
    let frames = frames_for(&[
        StreamEvent::Start {
            id: "resp_reasoning".into(),
            model: "m".into(),
            usage: Usage::default(),
        },
        StreamEvent::ThinkingDelta {
            index: 0,
            text: "reason".into(),
        },
        StreamEvent::ThinkingDelta {
            index: 0,
            text: " carefully".into(),
        },
        StreamEvent::Stop {
            stop_reason: StopReason::EndTurn,
            stop_sequence: None,
            usage: Usage::default(),
        },
    ]);
    for frame in &frames {
        let event = frame.event.as_deref().unwrap();
        let data = frame_payload(frame);
        assert!(
            !event.starts_with("response.content_part."),
            "reasoning is not message content"
        );
        if event.starts_with("response.reasoning_summary_") {
            assert_eq!(data["summary_index"], 0, "{event}");
            assert!(data.get("content_index").is_none());
            assert!(data["item_id"].is_string());
            assert_eq!(data["output_index"], 0);
            if event.contains("_part.") {
                assert_eq!(data["part"]["type"], "summary_text");
            }
        }
    }
    let done = frames
        .iter()
        .find(|frame| frame.event.as_deref() == Some("response.reasoning_summary_part.done"))
        .unwrap();
    assert_eq!(frame_payload(done)["part"]["text"], "reason carefully");
    let terminal = frame_payload(frames.last().unwrap());
    assert_eq!(
        terminal["response"]["output"][0]["summary"][0]["text"],
        "reason carefully"
    );
}

#[test]
fn max_tokens_stream_stop_reports_incomplete() {
    let frames = frames_for(&[
        StreamEvent::Start {
            id: "resp_1".into(),
            model: "m".into(),
            usage: Usage::default(),
        },
        StreamEvent::TextDelta {
            index: 0,
            text: "truncated".into(),
        },
        StreamEvent::Stop {
            stop_reason: StopReason::MaxTokens,
            stop_sequence: None,
            usage: Usage::default(),
        },
    ]);

    let last = frames.last().expect("terminal frame");
    assert_eq!(last.event.as_deref(), Some("response.incomplete"));
    let payload = frame_payload(last);
    assert_eq!(payload["response"]["status"], "incomplete");
    assert_eq!(
        payload["response"]["incomplete_details"]["reason"],
        "max_output_tokens"
    );
    assert_eq!(payload["response"]["output"][0]["status"], "incomplete");
    assert_eq!(
        payload["response"]["output"][0]["content"][0]["text"],
        "truncated"
    );
}

#[test]
fn normal_stream_stop_still_reports_completed() {
    let frames = frames_for(&[
        StreamEvent::Start {
            id: "resp_1".into(),
            model: "m".into(),
            usage: Usage::default(),
        },
        StreamEvent::TextDelta {
            index: 0,
            text: "done".into(),
        },
        StreamEvent::Stop {
            stop_reason: StopReason::EndTurn,
            stop_sequence: None,
            usage: Usage::default(),
        },
    ]);

    let last = frames.last().expect("terminal frame");
    assert_eq!(last.event.as_deref(), Some("response.completed"));
    let payload = frame_payload(last);
    assert_eq!(payload["response"]["status"], "completed");
    assert!(payload["response"]["incomplete_details"].is_null());
    assert_eq!(payload["response"]["output"][0]["status"], "completed");
}

// --------------------------------------------------------------- RSP-05

fn streamed_output_items(frames: &[SseFrame]) -> Vec<Value> {
    let terminal = frames
        .iter()
        .find(|f| {
            matches!(
                f.event.as_deref(),
                Some("response.completed") | Some("response.incomplete")
            )
        })
        .map(frame_payload)
        .expect("terminal frame");
    terminal["response"]["output"].as_array().unwrap().clone()
}

#[test]
fn streamed_thinking_signature_survives_replay() {
    let frames = frames_for(&[
        StreamEvent::Start {
            id: "resp_1".into(),
            model: "m".into(),
            usage: Usage::default(),
        },
        StreamEvent::ThinkingDelta {
            index: 0,
            text: "reasoning summary".into(),
        },
        StreamEvent::ThinkingSignature {
            index: 0,
            signature: "sig-abc".into(),
        },
        StreamEvent::Stop {
            stop_reason: StopReason::EndTurn,
            stop_sequence: None,
            usage: Usage::default(),
        },
    ]);

    let items = streamed_output_items(&frames);
    let reasoning = items
        .iter()
        .find(|item| item["type"] == "reasoning")
        .expect("reasoning item");
    assert_eq!(reasoning["summary"][0]["text"], "reasoning summary");
    assert!(
        reasoning["encrypted_content"].is_string(),
        "streamed reasoning must carry its signature: {reasoning}"
    );
    let done = frames
        .iter()
        .filter(|f| f.event.as_deref() == Some("response.output_item.done"))
        .map(frame_payload)
        .find(|payload| payload["item"]["type"] == "reasoning")
        .expect("reasoning output_item.done");
    assert_eq!(
        done["item"]["encrypted_content"],
        reasoning["encrypted_content"]
    );

    // Feeding the streamed output back as the next turn's input must restore
    // the signature, not an empty one.
    let body = json!({"model": "m", "input": [reasoning.clone()]});
    let req = decode_request(body).unwrap();
    match &req.messages[0].content[0] {
        ContentBlock::Thinking { text, signature } => {
            assert_eq!(text, "reasoning summary");
            assert_eq!(signature.as_deref(), Some("sig-abc"));
        }
        other => panic!("expected thinking block, got {other:?}"),
    }
}

#[test]
fn streamed_redacted_thinking_survives_replay() {
    let frames = frames_for(&[
        StreamEvent::Start {
            id: "resp_1".into(),
            model: "m".into(),
            usage: Usage::default(),
        },
        StreamEvent::RedactedThinking {
            index: 0,
            data: "opaque-blob".into(),
        },
        StreamEvent::Stop {
            stop_reason: StopReason::EndTurn,
            stop_sequence: None,
            usage: Usage::default(),
        },
    ]);

    let items = streamed_output_items(&frames);
    let reasoning = items
        .iter()
        .find(|item| item["type"] == "reasoning")
        .expect("redacted reasoning item");
    assert!(reasoning["encrypted_content"].is_string());

    let body = json!({"model": "m", "input": [reasoning.clone()]});
    let req = decode_request(body).unwrap();
    match &req.messages[0].content[0] {
        ContentBlock::RedactedThinking { data } => assert_eq!(data, "opaque-blob"),
        other => panic!("expected redacted thinking block, got {other:?}"),
    }
}

// --------------------------------------------------------------- LD1

#[test]
fn null_response_error_decodes() {
    let body = json!({"id": "resp_1", "status": "completed", "error": null, "output": []});
    let resp = decode_response(body).unwrap();
    assert_eq!(resp.id, "resp_1");
    assert!(resp.content.is_empty());
}

#[test]
fn non_null_response_error_still_fails() {
    let body = json!({
        "id": "resp_1",
        "status": "failed",
        "error": {"code": "server_error", "message": "boom"},
        "output": [],
    });
    let err = decode_response(body).unwrap_err();
    assert!(err.to_string().contains("boom"), "got {err}");
}

// --------------------------------------------------------------- LD2

#[test]
fn parser_accepts_incomplete_and_reasoning_summary_parts() {
    let raw = concat!(
        "event: response.created\ndata: ",
        r#"{"type":"response.created","response":{"id":"resp_1","model":"m"}}"#,
        "\n\n",
        "event: response.reasoning_summary_part.added\ndata: ",
        r#"{"type":"response.reasoning_summary_part.added","item_id":"rs_1","output_index":0,"summary_index":0,"part":{"type":"summary_text","text":""}}"#,
        "\n\n",
        "event: response.reasoning_summary_text.delta\ndata: ",
        r#"{"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":0,"summary_index":0,"delta":"one"}"#,
        "\n\n",
        "event: response.reasoning_summary_part.done\ndata: ",
        r#"{"type":"response.reasoning_summary_part.done","item_id":"rs_1","output_index":0,"summary_index":0,"part":{"type":"summary_text","text":"one"}}"#,
        "\n\n",
        "event: response.reasoning_summary_text.delta\ndata: ",
        r#"{"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":1,"summary_index":0,"delta":"two"}"#,
        "\n\n",
        "event: response.incomplete\ndata: ",
        r#"{"type":"response.incomplete","response":{"id":"resp_1","model":"m","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":1,"output_tokens":2}}}"#,
        "\n\n",
    );

    let mut decoder = SseDecoder::new();
    let mut parser = ResponsesStreamParser::new("m");
    let mut events = Vec::new();
    for frame in decoder.push(raw.as_bytes()) {
        events.extend(
            parser
                .push(&frame)
                .unwrap_or_else(|err| panic!("{:?} rejected: {err}", frame.event)),
        );
    }
    events.extend(parser.finish());

    let thinking: Vec<(u32, String)> = events
        .iter()
        .filter_map(|event| match event {
            StreamEvent::ThinkingDelta { index, text } => Some((*index, text.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(
        thinking,
        vec![(0, "one".to_string()), (1, "two".to_string())],
        "the summary part done event must close the open reasoning index"
    );
    assert!(
        events.iter().any(|event| matches!(
            event,
            StreamEvent::Stop {
                stop_reason: StopReason::MaxTokens,
                ..
            }
        )),
        "response.incomplete must stop the stream as MaxTokens"
    );
}

#[test]
fn reasoning_done_colon_closes_the_block_without_consuming_the_next_event() {
    let delta =
        "data: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"text}:\"}\r\n\r\n";
    let done = json!({"type":"response.output_item.done", "sequence_number":7, "output_index":0,
        "item":{"type":"reasoning", "id":"rs_test", "encrypted_content":"opaque:",
            "summary":[{"type":"summary_text", "text":"text}:"}]}});
    for suffix in ["\r\n:", ":"] {
        let mut decoder = SseDecoder::new();
        let mut parser = ResponsesStreamParser::new("m");
        let mut events = Vec::new();
        for chunk in [
            format!("{delta}data: {done}"),
            format!("{suffix}\r"),
            "\n\r".into(),
            format!("\n{delta}data: [DONE]\n\n"),
        ] {
            for frame in decoder.push(chunk.as_bytes()) {
                events.extend(parser.push(&frame).unwrap());
            }
        }
        assert!(
            matches!(events.as_slice(), [StreamEvent::ThinkingDelta {index:0, text:a},
            StreamEvent::ThinkingDelta {index:1, text:b}] if a == "text}:" && a == b)
        );
        assert!(!parser.saw_normal_terminal());
    }
}

#[test]
fn reasoning_done_colon_is_not_a_general_sse_repair() {
    let done = json!({"type":"response.output_item.done", "sequence_number":7, "output_index":0,
        "item":{"type":"reasoning", "id":"rs_test", "summary":[], "encrypted_content":"opaque"}});
    let frame = |data| SseFrame { event: None, data };
    let mut parser = ResponsesStreamParser::new("m");
    for data in [
        format!("{done}::"),
        format!("{done}:extra"),
        format!("{done}{{}}:"),
        format!("{done} :"),
        format!("{done}: "),
        format!("{}:", done.to_string().trim_end_matches('}')),
        "[DONE]:".into(),
        r#"{"type":"response.output_text.delta","delta":"x"}:"#.into(),
    ] {
        let error = parser.push(&frame(data)).unwrap_err().to_string();
        assert!(!error.contains("opaque"));
    }
    for (path, value) in [
        ("/type", json!("response.output_item.added")),
        ("/sequence_number", json!("7")),
        ("/output_index", json!(-1)),
        ("/item/type", json!("function_call")),
        ("/item/id", Value::Null),
        ("/item/summary", json!("wrong")),
        (
            "/item/summary",
            json!([{"type":"summary_text","text":false}]),
        ),
        ("/item/encrypted_content", json!(false)),
    ] {
        let mut broken = done.clone();
        *broken.pointer_mut(path).unwrap() = value;
        assert!(parser.push(&frame(format!("{broken}:"))).is_err(), "{path}");
    }
    let mut bad = frame(format!("{done}:"));
    assert!(bad.json().is_err());
    for dialect in [Dialect::OpenAI, Dialect::Anthropic] {
        assert!(zroutery_core::protocol::stream_parser(dialect, "m")
            .push(&bad)
            .is_err());
    }
    bad.event = Some("response.failed".into());
    assert!(parser.push(&bad).is_err());
}

#[test]
fn reasoning_done_colon_rejects_binding_signals_without_retaining_the_frame() {
    use zroutery_core::error::Error;

    const MARKER: &str = "SYNTHETIC_BINDING_CIPHERTEXT";
    let done = json!({"type":"response.output_item.done", "sequence_number":7, "output_index":0,
        "item":{"type":"reasoning", "id":"rs_test", "summary":[], "encrypted_content":MARKER}});
    for signal in [
        json!({"code":30013}),
        json!({"code":"30013"}),
        json!({"code":"session_binding_invalidated"}),
        json!({"message":"session binding invalidated"}),
    ] {
        let mut event = done.clone();
        event
            .as_object_mut()
            .unwrap()
            .extend(signal.as_object().unwrap().clone());
        for name in [None, Some("response.output_item.done")] {
            let mut parser = ResponsesStreamParser::new("m");
            let error = parser
                .push(&SseFrame {
                    event: name.map(str::to_string),
                    data: format!("{event}:"),
                })
                .unwrap_err();
            assert!(matches!(&error, Error::BadUpstreamPayload(message)
                if message == "invalid Responses SSE event JSON"));
            assert_eq!(error.status().as_u16(), 502);
            for rendered in [
                format!("{error:?}"),
                error.to_string(),
                error.safe_message(),
                error.to_wire(Dialect::OpenAIResponses).to_string(),
            ] {
                assert!(!rendered.contains(MARKER));
                assert!(!rendered.contains("encrypted_content"));
            }
        }
    }

    // An unrelated code or quoted model text is still eligible for this repair.
    let mut unrelated = done;
    unrelated["code"] = json!(300130);
    unrelated["item"]["summary"] =
        json!([{"type":"summary_text", "text":"session binding invalidated: code 30013"}]);
    let mut parser = ResponsesStreamParser::new("m");
    assert!(parser
        .push(&SseFrame {
            event: None,
            data: format!("{unrelated}:"),
        })
        .is_ok());
    // Valid error JSON keeps the existing binding-error classification.
    let error = parser
        .push(&SseFrame {
            event: Some("error".into()),
            data: json!({"type":"error", "error":{"code":30013}}).to_string(),
        })
        .unwrap_err();
    assert!(matches!(&error, Error::Upstream { .. }));
    assert_eq!(error.status().as_u16(), 400);
    assert_eq!(
        error.to_wire(Dialect::OpenAIResponses)["error"]["code"],
        "session_binding_invalidated"
    );
}

// --------------------------------------------------------------- LD3

#[test]
fn native_reasoning_input_keeps_payload_and_all_summaries() {
    let body = json!({"model": "m", "input": [{
        "type": "reasoning",
        "id": "rs_native",
        "encrypted_content": "native-opaque-blob",
        "summary": [
            {"type": "summary_text", "text": "first"},
            {"type": "summary_text", "text": "second"},
        ],
    }]});
    let req = decode_request(body).unwrap();

    let content = &req.messages[0].content;
    assert_eq!(content.len(), 2, "summary text plus the opaque payload");
    match &content[0] {
        ContentBlock::Thinking { text, signature } => {
            assert_eq!(text, "first\n\nsecond", "every summary entry survives");
            assert!(signature.is_none());
        }
        other => panic!("expected thinking block, got {other:?}"),
    }
    match &content[1] {
        ContentBlock::RedactedThinking { data } => assert_eq!(data, "native-opaque-blob"),
        other => panic!("expected redacted thinking block, got {other:?}"),
    }

    // By default the history travels as the client sent it: re-encoding for a
    // native upstream echoes the opaque payload unchanged and keeps the summary.
    let wire = encode_request(&req, "m").unwrap();
    let input = wire["input"].as_array().unwrap();
    assert!(
        input
            .iter()
            .any(|item| item["type"] == "reasoning"
                && item["encrypted_content"] == "native-opaque-blob"),
        "opaque payload must round trip verbatim by default: {wire}"
    );
    assert!(
        input.iter().any(|item| item["type"] == "reasoning"
            && item["summary"][0]["text"] == "first"
            && item["summary"][1]["text"] == "second"),
        "full summary must round trip by default: {wire}"
    );

    // And the wire shape decodes again.
    let decoded = decode_request(wire).unwrap();
    assert!(decoded
        .messages
        .iter()
        .flat_map(|message| &message.content)
        .any(
            |block| matches!(block, ContentBlock::RedactedThinking { data }
            if data == "native-opaque-blob")
        ));

    // When the provider declares portable history, the same IR leaves without
    // the item: it names a resource at the upstream that issued it, and a relay
    // may answer from another one. `store: false` follows for the same reason.
    let portable = encode_request_with(&req, "m", true).unwrap();
    assert_eq!(portable["store"], json!(false), "{portable}");
    assert!(
        !portable["input"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["type"] == "reasoning"),
        "a history item issued by another upstream must not be forwarded: {portable}"
    );
    assert!(
        portable.get("previous_response_id").is_none(),
        "the upstream id names a resource this router cannot address: {portable}"
    );
    // The IR still keeps the payload; only the wire is stripped.
    assert!(req.messages.iter().flat_map(|m| &m.content).any(
        |block| matches!(block, ContentBlock::RedactedThinking { data } if data == "native-opaque-blob")
    ));
}

#[test]
fn native_reasoning_response_keeps_encrypted_content() {
    let body = json!({
        "id": "resp_1",
        "status": "completed",
        "output": [{
            "type": "reasoning",
            "id": "rs_1",
            "summary": [],
            "encrypted_content": "native-blob",
        }],
    });
    let resp = decode_response(body).unwrap();
    assert_eq!(resp.content.len(), 1);
    match &resp.content[0] {
        ContentBlock::RedactedThinking { data } => assert_eq!(data, "native-blob"),
        other => panic!("expected redacted thinking block, got {other:?}"),
    }
}

// --------------------------------------------------------------- LD4

#[test]
fn parser_closes_tool_blocks_and_stops_for_tool_use() {
    let raw = concat!(
        "event: response.created\ndata: ",
        r#"{"type":"response.created","response":{"id":"resp_1","model":"m"}}"#,
        "\n\n",
        "event: response.output_item.added\ndata: ",
        r#"{"type":"response.output_item.added","output_index":0,"item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"f","arguments":""}}"#,
        "\n\n",
        "event: response.function_call_arguments.delta\ndata: ",
        r#"{"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":0,"delta":"{\"a\":1}"}"#,
        "\n\n",
        "event: response.function_call_arguments.done\ndata: ",
        r#"{"type":"response.function_call_arguments.done","item_id":"fc_1","output_index":0,"arguments":"{\"a\":1}"}"#,
        "\n\n",
        "event: response.output_item.done\ndata: ",
        r#"{"type":"response.output_item.done","output_index":0,"item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"f","arguments":"{\"a\":1}","status":"completed"}}"#,
        "\n\n",
        "event: response.completed\ndata: ",
        r#"{"type":"response.completed","response":{"id":"resp_1","model":"m","status":"completed","output":[{"id":"fc_1","type":"function_call","call_id":"call_1","name":"f","arguments":"{\"a\":1}"}]}}"#,
        "\n\n",
    );

    let mut decoder = SseDecoder::new();
    let mut parser = ResponsesStreamParser::new("m");
    let mut events = Vec::new();
    for frame in decoder.push(raw.as_bytes()) {
        events.extend(
            parser
                .push(&frame)
                .unwrap_or_else(|err| panic!("{:?} rejected: {err}", frame.event)),
        );
    }
    events.extend(parser.finish());

    let stops: Vec<u32> = events
        .iter()
        .filter_map(|event| match event {
            StreamEvent::BlockStop { index } => Some(*index),
            _ => None,
        })
        .collect();
    assert_eq!(stops, vec![0], "the tool block must be closed exactly once");
    assert!(
        events.iter().any(|event| matches!(
            event,
            StreamEvent::Stop {
                stop_reason: StopReason::ToolUse,
                ..
            }
        )),
        "a function call response must stop for a tool round: {events:?}"
    );
}

#[test]
fn responses_response_with_tool_call_stops_for_tool_use() {
    let body = json!({
        "id": "resp_1",
        "status": "completed",
        "output": [{
            "type": "function_call",
            "id": "fc_1",
            "call_id": "call_1",
            "name": "f",
            "arguments": "{}",
        }],
    });
    let resp = decode_response(body).unwrap();
    assert_eq!(resp.stop_reason, StopReason::ToolUse);

    let text = json!({
        "id": "resp_2",
        "status": "completed",
        "output": [{
            "type": "message",
            "role": "assistant",
            "content": [{"type": "output_text", "text": "hi"}],
        }],
    });
    assert_eq!(
        decode_response(text).unwrap().stop_reason,
        StopReason::EndTurn
    );
}

// --------------------------------------------------------------- LD5

#[test]
fn assistant_history_uses_output_text_parts() {
    let mut req = ChatRequest::new("m", Dialect::OpenAIResponses);
    req.messages.push(Message {
        role: Role::Assistant,
        content: vec![ContentBlock::text("prior answer")],
    });
    req.messages.push(Message::user_text("new question"));

    let wire = encode_request(&req, "upstream").unwrap();
    let input = wire["input"].as_array().unwrap();
    assert_eq!(input[0]["role"], "assistant");
    assert_eq!(input[0]["content"][0]["type"], "output_text");
    assert_eq!(input[0]["content"][0]["text"], "prior answer");
    assert_eq!(input[1]["role"], "user");
    assert_eq!(input[1]["content"][0]["type"], "input_text");

    // The official shapes decode back to the same history.
    let decoded = decode_request(wire).unwrap();
    assert_eq!(decoded.messages.len(), 2);
    assert_eq!(
        decoded.messages[0].content[0].as_text(),
        Some("prior answer")
    );
    assert_eq!(
        decoded.messages[1].content[0].as_text(),
        Some("new question")
    );
}

#[test]
fn image_parts_use_the_string_image_url() {
    let mut req = ChatRequest::new("m", Dialect::OpenAIResponses);
    req.messages.push(Message {
        role: Role::User,
        content: vec![
            ContentBlock::Image {
                source: MediaSource::Url {
                    url: "https://example.com/a.png".into(),
                },
            },
            ContentBlock::Image {
                source: MediaSource::Base64 {
                    media_type: "image/png".into(),
                    data: "AAAA".into(),
                },
            },
        ],
    });

    let wire = encode_request(&req, "upstream").unwrap();
    let content = wire["input"][0]["content"].as_array().unwrap();
    assert_eq!(content[0]["type"], "input_image");
    assert_eq!(content[0]["image_url"], "https://example.com/a.png");
    assert_eq!(content[1]["image_url"], "data:image/png;base64,AAAA");

    let decoded = decode_request(wire).unwrap();
    let images: Vec<String> = decoded.messages[0]
        .content
        .iter()
        .filter_map(|block| match block {
            ContentBlock::Image { source } => Some(source.to_data_url()),
            _ => None,
        })
        .collect();
    assert_eq!(
        images,
        vec![
            "https://example.com/a.png".to_string(),
            "data:image/png;base64,AAAA".to_string()
        ]
    );
}
