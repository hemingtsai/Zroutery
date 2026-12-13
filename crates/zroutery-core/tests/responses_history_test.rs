#![cfg(feature = "plugin")]

use axum::{extract::State, routing::post, Json, Router};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use zroutery_core::{
    config::{
        resolve_client_identity, ApiSurface, ProviderClientProfile, ProviderConfig, ProviderKind,
    },
    ir::Dialect,
    plugin::responses_history::{HistoryLimits, ARCHIVE_HEADER},
    upstream::Upstream,
};

type Bodies = Arc<Mutex<Vec<Value>>>;
async fn capture(
    State(bodies): State<Bodies>,
    Json(body): Json<Value>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    bodies.lock().unwrap().push(body.clone());
    if body["model"] == "refusal" {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            Json(json!({"error":{"code":"session_turn_limit_exceeded","message":"limit"}})),
        )
            .into_response();
    }
    if body["model"] == "binding" {
        return Json(json!({"code":30013,"message":"session invalid"})).into_response();
    }
    let response = json!({"id":"resp_fixture","object":"response","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":17,"output_tokens":3,"total_tokens":20}});
    if body["model"] == "cancel" {
        let opening = format!(
            "event: response.created\ndata: {}\n\n",
            json!({"type":"response.created","response":{"id":"pending","output":[]}})
        );
        let stream = futures_util::stream::once(async move { Ok::<_, std::io::Error>(opening) })
            .chain(futures_util::stream::pending());
        return axum::response::Response::builder()
            .header("content-type", "text/event-stream")
            .body(axum::body::Body::from_stream(stream))
            .unwrap();
    }
    if body["stream"] == true {
        let event = json!({"type":"response.completed","response":response});
        return (
            [("content-type", "text/event-stream")],
            format!("event: response.completed\ndata: {event}\n\n"),
        )
            .into_response();
    }
    Json(response).into_response()
}

#[tokio::test]
async fn gateway_settlement_cancel_and_guard_never_persist_the_original_payload() {
    use zroutery_core::{
        budget::Ledger,
        config::{AppConfig, MemorySecretStore, ModelEntry},
        runtime_store::RuntimeStore,
        server::{AppState, ServerHandle},
    };
    let bodies: Bodies = Default::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new()
        .route("/v1/responses", post(capture))
        .with_state(bodies.clone());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut config = AppConfig::default();
    config.server.port = 0;
    config.server.require_auth = false;
    config.server.bypass_proxy = true;
    config.routing.rectifier.codex_auto = true;
    let mut provider = ProviderConfig::new("fixture", "fixture", ProviderKind::OpenAICompatible);
    provider.base_url = format!("http://{address}/v1");
    provider.key_ref.clear();
    provider.api_surface = ApiSurface::Responses;
    provider.responses_history = Some(HistoryLimits {
        user_ceiling: 20,
        model_item_budget: 20,
    });
    config.providers.push(provider);
    for model in ["ok", "cancel", "refusal"] {
        config
            .models
            .push(ModelEntry::for_upstream("fixture", model, None));
    }
    let state = Arc::new(AppState::new(config, Arc::new(MemorySecretStore::new())));
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("runtime.sqlite3");
    let store = Arc::new(RuntimeStore::open(&path).unwrap());
    state
        .attach_accounting(store.clone(), &Ledger::new(), "history fixture")
        .unwrap();
    let gateway = ServerHandle::start(state.clone()).await.unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!("http://{}/v1/responses", gateway.addr);
    for stream in [false, true] {
        let body =
            json!({"model":"fixture-ok","input":conversation(21),"stream":stream,"store":false});
        let response = client.post(&url).json(&body).send().await.unwrap();
        assert!(
            response.status().is_success(),
            "{}",
            response.text().await.unwrap()
        );
        response.bytes().await.unwrap();
    }
    let response = client
        .post(&url)
        .json(&json!({"model":"fixture-refusal","input":conversation(21)}))
        .send()
        .await
        .unwrap();
    assert!(!response.status().is_success());
    response.bytes().await.unwrap();
    let mut unsafe_body = json!({"model":"fixture-ok","input":conversation(21)});
    unsafe_body["input"][1] = json!({"type":"item_reference","id":"SYNTHETIC_PRIVATE"});
    let before = bodies.lock().unwrap().len();
    let response = client.post(&url).json(&unsafe_body).send().await.unwrap();
    assert!(!response.status().is_success());
    assert!(!response.text().await.unwrap().contains("SYNTHETIC_PRIVATE"));
    assert_eq!(bodies.lock().unwrap().len(), before);
    let response = client
        .post(&url)
        .json(&json!({"model":"fixture-cancel","stream":true,"input":conversation(21)}))
        .send()
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    while bodies.lock().unwrap().len() < before + 1 {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::task::yield_now().await;
    }
    drop(response);
    while state.outcomes().recent(10).len() < 5 {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(
        bodies.lock().unwrap().len(),
        before + 1,
        "cancel and guard add no replay"
    );
    let records = store.usage().unwrap();
    assert_eq!(records.len(), 5);
    let successful: Vec<_> = records.iter().filter(|r| r.ok).collect();
    assert_eq!(successful.len(), 2);
    for record in &successful {
        assert_eq!(record.usage.input_tokens, 17);
        assert_eq!(store.usage_attempts(&record.id).unwrap().len(), 1);
    }
    assert!(!serde_json::to_string(&records)
        .unwrap()
        .contains("SYNTHETIC_PRIVATE"));
    assert!(!format!("{:?}", state.outcomes().recent(10)).contains("SYNTHETIC_PRIVATE"));
    for record in records {
        assert!(!format!("{:?}", store.usage_attempts(&record.id).unwrap())
            .contains("SYNTHETIC_PRIVATE"));
    }
    for entry in std::fs::read_dir(root.path()).unwrap() {
        let bytes = std::fs::read(entry.unwrap().path()).unwrap();
        assert!(!bytes
            .windows(b"SYNTHETIC_PRIVATE".len())
            .any(|w| w == b"SYNTHETIC_PRIVATE"));
    }
    gateway.stop().await;
    task.abort();
}

fn conversation(n: usize) -> Vec<Value> {
    let mut input = vec![json!({"role":"system","content":"keep priority"})];
    for n in 0..n {
        input.push(
            json!({"role":"user","content":format!("original instruction {n} SYNTHETIC_PRIVATE")}),
        );
        input.push(json!({"role":"assistant","content":format!("original answer {n}")}));
    }
    input.push(json!({"role":"user","content":"current instruction"}));
    input
}

fn reconstruct(wire: &Value) -> Vec<Value> {
    wire["input"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|item| {
            if item.pointer("/content/0/text").and_then(Value::as_str) == Some(ARCHIVE_HEADER) {
                serde_json::from_str::<Vec<Value>>(item["content"][1]["text"].as_str().unwrap())
                    .unwrap()
            } else {
                vec![item.clone()]
            }
        })
        .collect()
}

#[tokio::test]
async fn all_four_wire_send_paths_pack_once_and_keep_original_usage_and_session() {
    let bodies: Bodies = Default::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new()
        .route("/v1/responses", post(capture))
        .route("/v1/responses/compact", post(capture))
        .with_state(bodies.clone());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    // Exercise the production wire transform with a native loopback transport.
    // Plugin public-DNS authorization is separately tested and never weakened.
    let mut provider = ProviderConfig::new("fixture", "fixture", ProviderKind::OpenAICompatible);
    provider.base_url = format!("http://{address}/v1");
    provider.api_surface = ApiSurface::Responses;
    provider.responses_history = Some(HistoryLimits {
        user_ceiling: 20,
        model_item_budget: 20,
    });
    let upstream = Upstream::new(true, 2);
    let identity = resolve_client_identity(ProviderClientProfile::Native, &Default::default());
    for path in 0..4 {
        let body = json!({"model":"fixture","input":conversation(21),"stream":path == 1 || path == 2,"session_id":"unchanged","instructions":"native instructions"});
        let original = body.clone();
        match path {
            0 => {
                let answer = upstream
                    .send_with_identity(&provider, None, &body, &identity)
                    .await
                    .unwrap();
                assert_eq!(answer.usage.input_tokens, 17);
            }
            1 => {
                let events = upstream
                    .stream_with_identity(&provider, None, &body, "fixture", &identity)
                    .await
                    .unwrap()
                    .collect::<Vec<_>>()
                    .await;
                assert!(events.iter().all(Result::is_ok));
            }
            2 => {
                upstream
                    .stage_codex(&provider, None, &body, "fixture", &identity)
                    .await
                    .unwrap();
            }
            _ => {
                upstream
                    .compact_codex(&provider, None, &body, &identity)
                    .await
                    .unwrap();
            }
        }
        assert_eq!(body, original);
        let captured = bodies.lock().unwrap();
        assert_eq!(captured.len(), path + 1, "no hidden replay");
        let wire = captured.last().unwrap();
        assert!(wire["input"].as_array().unwrap().len() < body["input"].as_array().unwrap().len());
        assert_eq!(reconstruct(wire), body["input"].as_array().unwrap().clone());
        assert_eq!(wire["session_id"], "unchanged");
        assert_eq!(wire["instructions"], body["instructions"]);
        assert_eq!(wire["input"][0], body["input"][0]);
    }
    provider.responses_history = None;
    let body = json!({"model":"fixture","input":conversation(21)});
    upstream.send(&provider, None, &body).await.unwrap();
    assert_eq!(bodies.lock().unwrap().last().unwrap(), &body);
    provider.responses_history = Some(HistoryLimits {
        user_ceiling: 20,
        model_item_budget: 20,
    });
    for model in ["refusal", "binding"] {
        let body = json!({"model":model,"input":conversation(21)});
        let before = bodies.lock().unwrap().len();
        assert!(upstream.send(&provider, None, &body).await.is_err());
        assert_eq!(bodies.lock().unwrap().len(), before + 1);
    }
    let mut unsafe_body = body.clone();
    unsafe_body["input"][1] = json!({"type":"item_reference","id":"SYNTHETIC_PRIVATE"});
    let before = bodies.lock().unwrap().len();
    let error = upstream
        .send(&provider, None, &unsafe_body)
        .await
        .unwrap_err();
    assert!(!error.to_string().contains("SYNTHETIC_PRIVATE"));
    assert_eq!(
        bodies.lock().unwrap().len(),
        before,
        "guard refuses before network"
    );
    assert_eq!(provider.dialect(), Dialect::OpenAIResponses);
    task.abort();
}

#[tokio::test]
async fn opaque_continuations_keep_exact_wire_bytes_below_and_above_budget() {
    type WireBodies = Arc<Mutex<Vec<Vec<u8>>>>;
    async fn capture_wire(
        State(bodies): State<WireBodies>,
        bytes: axum::body::Bytes,
    ) -> axum::response::Response {
        let body = serde_json::from_slice(&bytes).unwrap();
        bodies.lock().unwrap().push(bytes.to_vec());
        capture(State(Bodies::default()), Json(body)).await
    }

    let bodies: WireBodies = Default::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new()
        .route("/v1/responses", post(capture_wire))
        .route("/v1/responses/compact", post(capture_wire))
        .with_state(bodies.clone());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut provider = ProviderConfig::new("fixture", "fixture", ProviderKind::OpenAICompatible);
    provider.base_url = format!("http://{address}/v1");
    provider.api_surface = ApiSurface::Responses;
    provider.responses_history = Some(HistoryLimits {
        user_ceiling: 20,
        model_item_budget: 20,
    });
    let upstream = Upstream::new(true, 2);
    let identity = resolve_client_identity(ProviderClientProfile::Native, &Default::default());
    for users in [1, 21] {
        for (field, value) in [
            ("previous_response_id", json!("resp_fixture")),
            ("conversation", json!({"id":"conv_fixture"})),
            ("thread", json!("thread_fixture")),
            ("context_management", json!([{"type":"opaque_fixture"}])),
        ] {
            for path in 0..4 {
                let mut body = json!({
                    "model":"fixture", "input":conversation(users),
                    "stream":path == 1 || path == 2, "session_id":"unchanged"
                });
                body[field] = value.clone();
                let expected = serde_json::to_vec(&body).unwrap();
                let before = bodies.lock().unwrap().len();
                match path {
                    0 => {
                        upstream
                            .send_with_identity(&provider, None, &body, &identity)
                            .await
                            .unwrap();
                    }
                    1 => {
                        let events = upstream
                            .stream_with_identity(&provider, None, &body, "fixture", &identity)
                            .await
                            .unwrap()
                            .collect::<Vec<_>>()
                            .await;
                        assert!(events.iter().all(Result::is_ok));
                    }
                    2 => {
                        upstream
                            .stage_codex(&provider, None, &body, "fixture", &identity)
                            .await
                            .unwrap();
                    }
                    _ => {
                        upstream
                            .compact_codex(&provider, None, &body, &identity)
                            .await
                            .unwrap();
                    }
                }
                assert_eq!(serde_json::to_vec(&body).unwrap(), expected);
                let captured = bodies.lock().unwrap();
                assert_eq!(captured.len(), before + 1, "no hidden replay");
                assert_eq!(captured.last().unwrap(), &expected, "wire bytes unchanged");
            }
        }
    }
    task.abort();
}
