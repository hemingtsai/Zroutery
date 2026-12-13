use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::account::{
    AccountId, AccountProvider, AccountStatus, CheckinPhase, ResourceEffect, RewardSource,
};

use super::{Sub2ApiAdapter, Sub2ApiConfig};

struct Reply {
    method: &'static str,
    path: &'static str,
    status: u16,
    body: Value,
}

fn ok(method: &'static str, path: &'static str, data: Value) -> Reply {
    Reply {
        method,
        path,
        status: 200,
        body: json!({"code": 0, "message": "success", "data": data}),
    }
}

fn error(method: &'static str, path: &'static str, status: u16, reason: &str) -> Reply {
    Reply {
        method,
        path,
        status,
        body: json!({"code": status, "reason": reason,
        "message": "untrusted provider message with fixture-secret"}),
    }
}

struct Fixture {
    adapter: Sub2ApiAdapter,
    replies: Arc<Mutex<VecDeque<Reply>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Fixture {
    async fn new(replies: Vec<Reply>) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let replies = Arc::new(Mutex::new(VecDeque::from(replies)));
        let app = Router::new()
            .fallback(
                |State(replies): State<Arc<Mutex<VecDeque<Reply>>>>, request: Request| async move {
                    let reply = replies
                        .lock()
                        .unwrap()
                        .pop_front()
                        .expect("unexpected request or replay");
                    assert_eq!(request.method(), reply.method);
                    assert_eq!(request.uri().path(), reply.path);
                    assert_eq!(
                        request.headers().get("authorization").unwrap(),
                        "Bearer fixture-token"
                    );
                    assert!(request.headers().get("new-api-user").is_none());
                    (
                        StatusCode::from_u16(reply.status).unwrap(),
                        Json(reply.body),
                    )
                        .into_response()
                },
            )
            .with_state(Arc::clone(&replies));
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let adapter = Sub2ApiAdapter::new(Sub2ApiConfig {
            base_url: format!("{base_url}/api/v1/"),
            access_token: "fixture-token".into(),
            request_timeout_secs: 2,
            ..Default::default()
        })
        .unwrap();
        Self {
            adapter,
            replies,
            task,
        }
    }

    fn assert_consumed(&self) {
        assert!(
            self.replies.lock().unwrap().is_empty(),
            "expected requests were not sent"
        );
    }
}

const PRO_STATUS: &str = "/api/v1/redeem/checkin/status";
const PRO_POST: &str = "/api/v1/redeem/checkin";
const USER_STATUS: &str = "/api/v1/user/checkin/status";
const USER_POST: &str = "/api/v1/user/checkin";

fn account() -> AccountId {
    AccountId("local-account".into())
}

#[tokio::test]
async fn pro_reward_is_usd_and_already_completed_never_posts_or_credits_again() {
    let fixture = Fixture::new(vec![
        ok("GET", PRO_STATUS, json!({"enabled": true, "checked_in_today": false})),
        ok("POST", PRO_POST, json!({"reward_amount": 1.25, "new_balance": 12.5, "checked_in_at": "2026-12-12T01:00:00Z"})),
        ok("GET", PRO_STATUS, json!({"enabled": true, "checked_in_today": true, "reward_amount": 1.25})),
    ]).await;
    let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.phase, CheckinPhase::Confirmed);
    let reward = report.reward().unwrap();
    assert_eq!(reward.amount.value, 1.25);
    assert_eq!(reward.amount.unit, "USD");
    assert_eq!(reward.source, RewardSource::ProviderResponse);
    let event = crate::account::checkin::as_resource_event(&report).unwrap();
    assert!(matches!(
        event.resource_effect,
        ResourceEffect::Credited { .. }
    ));
    let already = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(already.phase, CheckinPhase::AlreadyCompleted);
    assert_eq!(
        crate::account::checkin::as_resource_event(&already)
            .unwrap()
            .resource_effect,
        ResourceEffect::NoChange
    );
    fixture.assert_consumed();
}

#[tokio::test]
async fn user_status_discovery_handles_fork_completion_fields_and_usd_awards() {
    for completion in [
        "checked_in_today",
        "today_checked_in",
        "claimed_today",
        "checked_in",
    ] {
        let fixture = Fixture::new(vec![
            error("GET", PRO_STATUS, 404, "NOT_FOUND"),
            ok(
                "GET",
                USER_STATUS,
                json!({"enabled": true, completion: false}),
            ),
            ok(
                "POST",
                USER_POST,
                json!({"checked_in_today": true, "today_amount": 0.75, "new_balance": 10}),
            ),
        ])
        .await;
        let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
        assert_eq!(report.phase, CheckinPhase::Confirmed, "{completion}");
        assert_eq!(report.reward().unwrap().amount.value, 0.75);
        fixture.assert_consumed();
    }
}

#[tokio::test]
async fn legacy_user_route_uses_nested_stats_and_balance_awarded() {
    let fixture = Fixture::new(vec![
        error("GET", PRO_STATUS, 404, "NOT_FOUND"),
        error("GET", USER_STATUS, 405, "METHOD_NOT_ALLOWED"),
        ok(
            "GET",
            USER_POST,
            json!({"enabled": true, "stats": {"checked_in_today": false}}),
        ),
        ok("POST", USER_POST, json!({"balance_awarded": 2.5})),
    ])
    .await;
    let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.reward().unwrap().amount.value, 2.5);
    fixture.assert_consumed();
}

#[tokio::test]
async fn xingchi_decimal_award_requires_its_confirmed_nested_status() {
    let fixture = Fixture::new(vec![
        error("GET", PRO_STATUS, 404, "NOT_FOUND"),
        error("GET", USER_STATUS, 404, "NOT_FOUND"),
        ok(
            "GET",
            USER_POST,
            json!({"enabled": true, "claimed_today": false}),
        ),
        ok(
            "POST",
            USER_POST,
            json!({"amount": "0.125", "status": {"enabled": true, "claimed_today": true}}),
        ),
    ])
    .await;
    let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.phase, CheckinPhase::Confirmed);
    assert_eq!(report.reward().unwrap().amount.value, 0.125);
    fixture.assert_consumed();
}

#[tokio::test]
async fn duplicate_success_payload_does_not_credit_the_reported_old_reward() {
    let fixture = Fixture::new(vec![
        error("GET", PRO_STATUS, 404, "NOT_FOUND"),
        ok(
            "GET",
            USER_STATUS,
            json!({"enabled": true, "today_checked_in": false}),
        ),
        ok(
            "POST",
            USER_POST,
            json!({"new_reward": false, "reward_amount": 1.25}),
        ),
    ])
    .await;
    let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.phase, CheckinPhase::AlreadyCompleted);
    assert!(report.reward().is_none());
    fixture.assert_consumed();
}

#[tokio::test]
async fn disabled_expired_unsupported_and_malformed_status_never_authorize_a_post() {
    let cases = vec![
        (
            vec![ok(
                "GET",
                PRO_STATUS,
                json!({"enabled": false, "checked_in_today": false}),
            )],
            CheckinPhase::NotSupported,
        ),
        (
            vec![error("GET", PRO_STATUS, 401, "UNAUTHORIZED")],
            CheckinPhase::Failed,
        ),
        (
            vec![error("GET", PRO_STATUS, 403, "DAILY_CHECKIN_DISABLED")],
            CheckinPhase::NotSupported,
        ),
        (
            vec![ok("GET", PRO_STATUS, json!({"enabled": true}))],
            CheckinPhase::Failed,
        ),
        (
            vec![ok(
                "GET",
                PRO_STATUS,
                json!({"enabled": true, "checked_in_today": false, "claimed_today": true}),
            )],
            CheckinPhase::Failed,
        ),
        (
            vec![error("GET", PRO_STATUS, 500, "INTERNAL")],
            CheckinPhase::Failed,
        ),
        (
            vec![
                error("GET", PRO_STATUS, 404, "NOT_FOUND"),
                error("GET", USER_STATUS, 404, "NOT_FOUND"),
                error("GET", USER_POST, 404, "NOT_FOUND"),
            ],
            CheckinPhase::NotSupported,
        ),
    ];
    for (replies, phase) in cases {
        let fixture = Fixture::new(replies).await;
        let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
        assert_eq!(report.phase, phase);
        assert!(report.reward().is_none());
        assert!(!serde_json::to_string(&report)
            .unwrap()
            .contains("fixture-secret"));
        fixture.assert_consumed();
    }
}

#[tokio::test]
async fn classified_post_refusals_are_terminal_without_retry_or_another_route() {
    for (status, reason, phase) in [
        (
            409,
            "DAILY_CHECKIN_ALREADY_DONE",
            CheckinPhase::AlreadyCompleted,
        ),
        (409, "CHECKIN_ALREADY_DONE", CheckinPhase::AlreadyCompleted),
        (403, "DAILY_CHECKIN_DISABLED", CheckinPhase::NotSupported),
        (403, "DAILY_CHECKIN_ROLE_FORBIDDEN", CheckinPhase::Failed),
        (401, "UNAUTHORIZED", CheckinPhase::Failed),
        (500, "INTERNAL", CheckinPhase::Failed),
    ] {
        let mut replies = vec![
            ok(
                "GET",
                PRO_STATUS,
                json!({"enabled": true, "checked_in_today": false}),
            ),
            error("POST", PRO_POST, status, reason),
        ];
        if status >= 500 {
            replies.push(ok(
                "GET",
                PRO_STATUS,
                json!({"enabled": true, "checked_in_today": false}),
            ));
        }
        let fixture = Fixture::new(replies).await;
        let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
        assert_eq!(report.phase, phase);
        assert!(report.reward().is_none());
        assert!(!serde_json::to_string(&report)
            .unwrap()
            .contains("fixture-secret"));
        fixture.assert_consumed();
    }
}

#[tokio::test]
async fn accepted_response_needs_a_reward_or_the_following_status() {
    for (after, phase, amount) in [
        (
            json!({"enabled": true, "checked_in_today": true, "reward_amount": 0.0}),
            CheckinPhase::Confirmed,
            Some(0.0),
        ),
        (
            json!({"enabled": true, "checked_in_today": true}),
            CheckinPhase::Completed,
            None,
        ),
        (
            json!({"enabled": true, "checked_in_today": false, "new_balance": 100.0}),
            CheckinPhase::Failed,
            None,
        ),
    ] {
        let fixture = Fixture::new(vec![
            ok(
                "GET",
                PRO_STATUS,
                json!({"enabled": true, "checked_in_today": false}),
            ),
            ok("POST", PRO_POST, json!({"new_balance": 100.0})),
            ok("GET", PRO_STATUS, after),
        ])
        .await;
        let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
        assert_eq!(report.phase, phase);
        assert_eq!(report.reward().map(|reward| reward.amount.value), amount);
        if phase == CheckinPhase::Failed {
            assert_eq!(
                report.failure,
                Some(crate::account::CheckinFailure::ObservationTimeout)
            );
        }
        fixture.assert_consumed();
    }
}

#[tokio::test]
async fn nested_completion_without_an_award_reads_the_same_route_without_credit() {
    let fixture = Fixture::new(vec![
        error("GET", PRO_STATUS, 404, "NOT_FOUND"),
        error("GET", USER_STATUS, 404, "NOT_FOUND"),
        ok(
            "GET",
            USER_POST,
            json!({"enabled": true, "claimed_today": false}),
        ),
        ok(
            "POST",
            USER_POST,
            json!({"status": {"enabled": true, "claimed_today": true}}),
        ),
        ok(
            "GET",
            USER_POST,
            json!({"enabled": true, "claimed_today": true}),
        ),
    ])
    .await;
    let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.phase, CheckinPhase::Completed);
    assert!(report.reward().is_none());
    assert_eq!(
        crate::account::checkin::as_resource_event(&report)
            .unwrap()
            .resource_effect,
        ResourceEffect::Unobserved
    );
    fixture.assert_consumed();
}

#[tokio::test]
async fn lost_post_reply_is_read_back_without_replay_or_attributing_an_old_reward() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    let gets = Arc::new(AtomicUsize::new(0));
    let posts = Arc::new(AtomicUsize::new(0));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let get_count = gets.clone();
    let post_count = posts.clone();
    let app = Router::new()
        .route(PRO_STATUS, axum::routing::get(move || {
            let count = get_count.fetch_add(1, Ordering::SeqCst);
            async move { Json(json!({"code": 0, "data": {"enabled": true, "checked_in_today": count > 0, "reward_amount": 1.25}})) }
        }))
        .route(PRO_POST, axum::routing::post(move || {
            post_count.fetch_add(1, Ordering::SeqCst);
            async move {
                axum::response::Response::new(axum::body::Body::from_stream(futures_util::stream::once(async {
                    Err::<bytes::Bytes, _>(std::io::Error::other("fixture disconnect after grant"))
                })))
            }
        }));
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let adapter = Sub2ApiAdapter::new(Sub2ApiConfig {
        base_url,
        access_token: "fixture-token".into(),
        ..Default::default()
    })
    .unwrap();
    let report = adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.phase, CheckinPhase::Completed);
    assert!(report.reward().is_none());
    assert_eq!(gets.load(Ordering::SeqCst), 2);
    assert_eq!(posts.load(Ordering::SeqCst), 1);
    task.abort();
}

#[tokio::test]
async fn invalid_awards_and_false_success_never_create_a_credit() {
    for payload in [
        json!({"reward_amount": -1}),
        json!({"reward_amount": "1.25"}),
        json!({"checked_in_today": false, "reward_amount": 1.25}),
    ] {
        let fixture = Fixture::new(vec![
            ok(
                "GET",
                PRO_STATUS,
                json!({"enabled": true, "checked_in_today": false}),
            ),
            ok("POST", PRO_POST, payload),
        ])
        .await;
        let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
        assert_eq!(report.phase, CheckinPhase::Failed);
        assert!(report.reward().is_none());
        fixture.assert_consumed();
    }
}

#[tokio::test]
async fn identity_and_wallet_use_the_dashboard_profile() {
    let fixture = Fixture::new(vec![
        ok(
            "GET",
            "/api/v1/user/profile",
            json!({"id": 17, "username": "fixture", "status": "active", "balance": 12.75}),
        ),
        ok(
            "GET",
            "/api/v1/user/profile",
            json!({"id": 17, "status": "active", "balance": 12.75}),
        ),
    ])
    .await;
    let identity = fixture.adapter.verify_identity().await.unwrap();
    assert_eq!(identity.user_id, "17");
    assert_eq!(identity.username.as_deref(), Some("fixture"));
    let runtime = fixture.adapter.refresh(&account()).await.unwrap();
    assert_eq!(runtime.status, AccountStatus::Active);
    assert_eq!(runtime.quota.unwrap().remaining, 12.75);
    fixture.assert_consumed();
}

#[tokio::test]
async fn browser_observation_never_attributes_an_earlier_reward_to_a_new_grant() {
    let fixture = Fixture::new(vec![ok(
        "GET",
        PRO_STATUS,
        json!({"enabled": true, "checked_in_today": true, "reward_amount": 1.25}),
    )])
    .await;
    let report = fixture
        .adapter
        .observe_browser_checkin(&account())
        .await
        .unwrap();
    assert_eq!(report.phase, CheckinPhase::Completed);
    assert!(report.reward().is_none());
    fixture.assert_consumed();
}

#[tokio::test]
async fn business_error_is_not_a_success() {
    let fixture = Fixture::new(vec![Reply { method: "GET", path: PRO_STATUS, status: 200,
        body: json!({"code": 500, "message": "fixture-secret", "data": {"enabled": true, "checked_in_today": true}}) }]).await;
    let report = fixture.adapter.checkin_observed(&account()).await.unwrap();
    assert_eq!(report.phase, CheckinPhase::Failed);
    assert!(report.reward().is_none());
    fixture.assert_consumed();
}

#[test]
fn configuration_rejects_secret_urls_and_inference_keys() {
    for base in [
        "file:///secret",
        "https://user:pass@panel.example",
        "https://panel.example?token=secret",
    ] {
        assert!(Sub2ApiAdapter::new(Sub2ApiConfig {
            base_url: base.into(),
            ..Default::default()
        })
        .is_err());
    }
    assert!(Sub2ApiAdapter::new(Sub2ApiConfig {
        base_url: "https://panel.example".into(),
        access_token: "sk-inference".into(),
        ..Default::default()
    })
    .is_err());
    let kind: crate::config::AccountProbeKind = serde_json::from_str("\"sub2api\"").unwrap();
    assert_eq!(kind, crate::config::AccountProbeKind::Sub2Api);
}
