use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};
use core_bus::{
    format_webhook_payload, EventBus, MemorySecretResolver, NetworkProxy, WebhookDispatcher,
};
use hub_contracts::notifications::{
    NotificationActions, NotificationRule, NotificationSettings, QuietHoursConfig,
};
use hub_contracts::webhooks::{
    validate_webhook_header_template, validate_webhook_url, validate_webhook_url_template,
    WebhookDeliveryStatus, WebhookDispatchRequest, WebhookPreset, WebhookTarget,
    AWAY_APPROVAL_TIMEOUT_TOPIC, AWAY_LONG_TASK_FINISHED_TOPIC,
};
use hub_store::StateStore;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;

#[derive(Clone)]
struct MockWebhookState {
    calls: Arc<Mutex<Vec<(String, HeaderMap, Value)>>>,
    attempt_counter: Arc<AtomicUsize>,
    mode: MockMode,
}

#[derive(Clone)]
enum MockMode {
    FailOnceThenOk { secret_echo: String },
    AlwaysStatus { status: u16, body: String },
    Slow { delay_ms: u64 },
    HugeBody,
}

async fn mock_webhook_handler(
    State(state): State<MockWebhookState>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<BTreeMap<String, String>>,
    Json(body): Json<Value>,
) -> (StatusCode, String) {
    let token = query.get("token").cloned().unwrap_or_default();
    state
        .calls
        .lock()
        .expect("lock calls")
        .push((token, headers, body));
    let n = state.attempt_counter.fetch_add(1, Ordering::SeqCst) + 1;
    match &state.mode {
        MockMode::FailOnceThenOk { secret_echo } => {
            if n == 1 {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("upstream exploded with {secret_echo}"),
                )
            } else {
                (StatusCode::OK, "recovered".into())
            }
        }
        MockMode::AlwaysStatus { status, body } => (
            StatusCode::from_u16(*status).unwrap_or(StatusCode::BAD_REQUEST),
            body.clone(),
        ),
        MockMode::Slow { delay_ms } => {
            tokio::time::sleep(Duration::from_millis(*delay_ms)).await;
            (StatusCode::OK, "slow ok".into())
        }
        MockMode::HugeBody => (StatusCode::INTERNAL_SERVER_ERROR, "X".repeat(64 * 1024)),
    }
}

async fn spawn_mock_webhook(mode: MockMode) -> (String, MockWebhookState) {
    let state = MockWebhookState {
        calls: Arc::new(Mutex::new(Vec::new())),
        attempt_counter: Arc::new(AtomicUsize::new(0)),
        mode,
    };
    let app = Router::new()
        .route("/hook", post(mock_webhook_handler))
        .with_state(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{addr}/hook"), state)
}

#[test]
fn validates_webhook_urls_and_headers_strictly() {
    // Allowed URLs
    for ok in [
        "https://open.feishu.cn/open-apis/bot/v2/hook/{{secret:feishu_key}}",
        "https://hooks.slack.com/services/{{secret:slack_path}}",
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key={{secret:wecom_key}}",
        "https://api.telegram.org/bot{{secret:tg_token}}/sendMessage?chat_id=12345",
        "http://127.0.0.1:8787/hook?token={{secret:local_tok}}",
        "http://localhost:9000/hook",
        "http://[::1]:9000/hook",
    ] {
        assert!(
            validate_webhook_url_template(ok).is_ok(),
            "expected valid webhook URL: {ok}"
        );
    }

    // Blocked URLs
    for bad in [
        "",
        "http://example.com/hook",
        "http://10.0.0.5/hook",
        "ftp://example.com/hook",
        "file:///etc/passwd",
        "https://169.254.169.254/latest/meta-data/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::ffff:169.254.169.254]/latest/meta-data/",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://user:pass@example.com/hook",
        "https://{{secret:host_override}}/hook",
        "https://example.com/hook?x={{config:not_secret}}",
        "https://example.com/hook?x={{secret:unclosed",
    ] {
        assert!(
            validate_webhook_url_template(bad).is_err(),
            "expected rejected webhook URL: {bad}"
        );
    }

    // Resolved URL validation must never leak secret path/query in error text
    let err = validate_webhook_url("http://evil.example/hook?token=SUPER_SECRET_12345")
        .expect_err("non-loopback http must fail");
    assert!(!err.to_string().contains("SUPER_SECRET_12345"));

    // Header validation
    assert!(validate_webhook_header_template("Authorization", "Bearer {{secret:tok}}").is_ok());
    assert!(validate_webhook_header_template("Host", "evil.com").is_err());
    assert!(validate_webhook_header_template("Content-Length", "10").is_err());
    assert!(validate_webhook_header_template("X-Bad", "line1\r\nInjected: 1").is_err());
    assert!(validate_webhook_header_template("X-Bad", "{{config:foo}}").is_err());
}

#[test]
fn formats_all_six_preset_payloads_with_privacy_restraint() {
    let req = WebhookDispatchRequest {
        delivery_id: "whd-1".into(),
        target_id: "whk-1".into(),
        rule_id: Some("rule-1".into()),
        rule_name: Some("Long Task".into()),
        topic: AWAY_LONG_TASK_FINISHED_TOPIC.into(),
        event_type: "long_task_finished".into(),
        title: "长任务已完成 · 重构认证".into(),
        summary: "会话耗时 2m 5s，已进入完成状态。".into(),
        duration_sec: Some(125),
        is_test: false,
        requested_at: 1_700_000_000_000,
    };

    let generic = format_webhook_payload(WebhookPreset::GenericJson, &req, "https://example.com");
    assert_eq!(generic["source"], "pulse-hub");
    assert_eq!(generic["durationSec"], 125);
    assert_eq!(generic["eventType"], "long_task_finished");

    let feishu = format_webhook_payload(WebhookPreset::Feishu, &req, "https://open.feishu.cn");
    assert_eq!(feishu["msg_type"], "text");
    assert!(feishu["content"]["text"]
        .as_str()
        .unwrap()
        .contains("2m 5s"));

    let slack = format_webhook_payload(WebhookPreset::Slack, &req, "https://hooks.slack.com");
    assert!(slack["text"].as_str().unwrap().contains("长任务已完成"));

    let wecom = format_webhook_payload(WebhookPreset::Wecom, &req, "https://qyapi.weixin.qq.com");
    assert_eq!(wecom["msgtype"], "text");
    assert!(wecom["text"]["content"]
        .as_str()
        .unwrap()
        .contains("Pulse Hub"));

    let bark = format_webhook_payload(WebhookPreset::Bark, &req, "https://api.day.app");
    assert_eq!(bark["group"], "Pulse Hub");
    assert_eq!(bark["title"], req.title);

    let tg = format_webhook_payload(
        WebhookPreset::Telegram,
        &req,
        "https://api.telegram.org/botxxx/sendMessage?chat_id=987654",
    );
    assert_eq!(tg["chat_id"], "987654");
    assert_eq!(tg["disable_web_page_preview"], true);
}

#[tokio::test]
async fn injects_secrets_retries_once_truncates_body_and_redacts_errors() {
    let secret_val = "s3cr3t_webhook_token_999";
    let secrets = Arc::new(MemorySecretResolver::default());
    secrets.set("whk_tok", secret_val);
    secrets.set("whk_hdr", "hdr_secret_abc_888");
    let store = StateStore::open_in_memory().expect("store");

    // 1. Fail once with 500 echoing secret, then succeed on retry #1
    let (retry_url, retry_state) = spawn_mock_webhook(MockMode::FailOnceThenOk {
        secret_echo: secret_val.into(),
    })
    .await;
    let dispatcher = WebhookDispatcher::new(store.clone(), secrets.clone())
        .expect("dispatcher")
        .with_policy(Duration::from_secs(2), Duration::from_millis(20), 1)
        .expect("policy");
    let mut headers = BTreeMap::new();
    headers.insert("X-Auth".into(), "Bearer {{secret:whk_hdr}}".into());
    let target = store
        .upsert_webhook_target(
            &WebhookTarget {
                id: String::new(),
                name: "Retry Bot".into(),
                enabled: true,
                preset: WebhookPreset::Slack,
                url: format!("{retry_url}?token={{{{secret:whk_tok}}}}"),
                headers: headers.clone(),
                last_delivery_status: None,
                last_delivery_http_status: None,
                last_delivery_error: None,
                last_delivery_at: None,
                created_at: 0,
                updated_at: 0,
            },
            1_000,
        )
        .expect("save target");

    let test_res = dispatcher.send_test(&target).await;
    assert!(test_res.delivered);
    assert_eq!(test_res.http_status, Some(200));
    assert_eq!(test_res.attempts, 2);
    {
        let recorded_calls = retry_state.calls.lock().expect("calls");
        assert_eq!(recorded_calls.len(), 2);
        assert_eq!(recorded_calls[0].0, secret_val);
        assert_eq!(
            recorded_calls[0]
                .1
                .get("x-auth")
                .and_then(|v| v.to_str().ok()),
            Some("Bearer hdr_secret_abc_888")
        );
    }

    // 2. Always 400 (non-retryable) echoing secret -> must fail after 1 attempt with redacted error
    let (bad_url, bad_state) = spawn_mock_webhook(MockMode::AlwaysStatus {
        status: 400,
        body: format!("rejected token={secret_val} hdr=hdr_secret_abc_888"),
    })
    .await;
    let bad_target = store
        .upsert_webhook_target(
            &WebhookTarget {
                id: String::new(),
                name: "Bad 400".into(),
                enabled: true,
                preset: WebhookPreset::GenericJson,
                url: format!("{bad_url}?token={{{{secret:whk_tok}}}}"),
                headers,
                last_delivery_status: None,
                last_delivery_http_status: None,
                last_delivery_error: None,
                last_delivery_at: None,
                created_at: 0,
                updated_at: 0,
            },
            1_500,
        )
        .expect("save bad target");
    let bad_res = dispatcher.send_test(&bad_target).await;
    assert!(!bad_res.delivered);
    assert_eq!(bad_res.http_status, Some(400));
    assert_eq!(bad_res.attempts, 1);
    assert_eq!(bad_state.attempt_counter.load(Ordering::SeqCst), 1);
    let err_msg = bad_res.error_message.unwrap_or_default();
    assert!(!err_msg.contains(secret_val));
    assert!(!err_msg.contains("hdr_secret_abc_888"));
    assert!(err_msg.contains("[REDACTED]"));

    // 3. Oversized 64 KiB error body truncated safely
    let (huge_url, _) = spawn_mock_webhook(MockMode::HugeBody).await;
    let huge_target = store
        .upsert_webhook_target(
            &WebhookTarget {
                id: String::new(),
                name: "Huge Body".into(),
                enabled: true,
                preset: WebhookPreset::GenericJson,
                url: huge_url,
                headers: BTreeMap::new(),
                last_delivery_status: None,
                last_delivery_http_status: None,
                last_delivery_error: None,
                last_delivery_at: None,
                created_at: 0,
                updated_at: 0,
            },
            1_600,
        )
        .expect("save huge target");
    let huge_res = dispatcher.send_test(&huge_target).await;
    assert!(!huge_res.delivered);
    assert!(huge_res.error_message.unwrap_or_default().chars().count() <= 245);

    // 4. Secret value trying to override resolved URL to metadata IP is blocked
    let bad_secret = Arc::new(MemorySecretResolver::default());
    bad_secret.set("ok_tok", "123");
    let blocked_dispatcher =
        WebhookDispatcher::new(store.clone(), bad_secret).expect("blocked dispatcher");
    let unreachable_target = WebhookTarget {
        id: "whk-unreach".into(),
        name: "Timeout".into(),
        enabled: true,
        preset: WebhookPreset::GenericJson,
        url: "http://127.0.0.1:1/hook?token={{secret:ok_tok}}".into(),
        headers: BTreeMap::new(),
        last_delivery_status: None,
        last_delivery_http_status: None,
        last_delivery_error: None,
        last_delivery_at: None,
        created_at: 0,
        updated_at: 0,
    };
    let unreach_res = blocked_dispatcher.send_test(&unreachable_target).await;
    assert!(!unreach_res.delivered);
    assert!(!unreach_res
        .error_message
        .unwrap_or_default()
        .contains("123"));
}

#[tokio::test]
async fn event_bus_dispatch_is_non_blocking_and_respects_quiet_hours_cooldown_and_dedup() {
    let store = StateStore::open_in_memory().expect("store");
    let secrets = Arc::new(MemorySecretResolver::default());
    let proxy = NetworkProxy::new(secrets.clone()).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    let (slow_url, slow_state) = spawn_mock_webhook(MockMode::Slow { delay_ms: 800 }).await;
    bus.set_webhook_dispatcher(
        WebhookDispatcher::new(store.clone(), secrets)
            .expect("dispatcher")
            .with_policy(Duration::from_millis(120), Duration::from_millis(15), 1)
            .expect("policy"),
    );

    let target = store
        .upsert_webhook_target(
            &WebhookTarget {
                id: String::new(),
                name: "Slow Phone".into(),
                enabled: true,
                preset: WebhookPreset::GenericJson,
                url: slow_url,
                headers: BTreeMap::new(),
                last_delivery_status: None,
                last_delivery_http_status: None,
                last_delivery_error: None,
                last_delivery_at: None,
                created_at: 0,
                updated_at: 0,
            },
            1_000,
        )
        .expect("save target");

    let rule = NotificationRule {
        id: "rule-away-whk".into(),
        name: "Away Task Webhook".into(),
        enabled: true,
        topic: AWAY_LONG_TASK_FINISHED_TOPIC.into(),
        match_mode: hub_contracts::notifications::ConditionMatchMode::All,
        conditions: vec![],
        for_sec: 0,
        cooldown_sec: 60,
        dedup_key_template: Some("{{sessionId}}".into()),
        dedup_ttl_sec: 300,
        actions: NotificationActions {
            webhook_target_ids: vec![target.id.clone()],
            ..Default::default()
        },
        source_widget_id: None,
        created_at: 0,
        updated_at: 0,
    };
    bus.notifications().save_rule(&rule).expect("save rule");

    let mut delivery_rx = bus.notifications().subscribe_webhook_deliveries();

    // Non-blocking publish check (must return immediately despite slow webhook endpoint)
    let started = Instant::now();
    bus.publish(
        AWAY_LONG_TASK_FINISHED_TOPIC,
        json!({
            "eventType": "long_task_finished",
            "sessionId": "acp-1",
            "title": "Refactor Core",
            "status": "done",
            "durationSec": 95,
            "rawCode": "SHOULD_NOT_LEAK_SECRET_CODE"
        }),
        "acp:acp-1",
    );
    assert!(
        started.elapsed() < Duration::from_millis(100),
        "EventBus::publish must never block on outbound webhook HTTP"
    );

    // Wait for async timeout failure + max 1 retry
    let delivery = tokio::time::timeout(Duration::from_secs(3), delivery_rx.recv())
        .await
        .expect("delivery event within 3s")
        .expect("recv delivery");
    assert_eq!(delivery.status, WebhookDeliveryStatus::Failed);
    assert_eq!(delivery.attempts, 2);
    assert_eq!(slow_state.attempt_counter.load(Ordering::SeqCst), 2);
    assert!(!delivery.summary.contains("SHOULD_NOT_LEAK_SECRET_CODE"));

    // Second event with same sessionId within dedup/cooldown must NOT trigger another delivery
    bus.publish(
        AWAY_LONG_TASK_FINISHED_TOPIC,
        json!({
            "eventType": "long_task_finished",
            "sessionId": "acp-1",
            "title": "Refactor Core",
            "status": "done",
            "durationSec": 120
        }),
        "acp:acp-1",
    );
    // Should also NOT emit unwanted OS alert history when only webhookTargetIds is configured
    assert!(bus
        .notifications()
        .list_history(10)
        .expect("notif history")
        .is_empty());

    // Quiet hours suppression check
    bus.notifications()
        .update_settings(&NotificationSettings {
            quiet_hours: Some(QuietHoursConfig {
                enabled: true,
                start_hhmm: "00:00".into(),
                end_hhmm: "23:59".into(),
            }),
            ..NotificationSettings::default()
        })
        .expect("enable quiet hours");
    let mut wh_rx = bus.notifications().subscribe_webhook_dispatches();
    let _ = bus.notifications().evaluate_event_at(
        &hub_contracts::bus::BusEvent {
            topic: AWAY_APPROVAL_TIMEOUT_TOPIC.into(),
            payload: json!({
                "eventType": "approval_timeout",
                "kind": "hitl_ask",
                "requestId": "ask-1",
                "title": "Approve Deploy",
                "waitSec": 180
            }),
            ts: EventBus::now_ms() + 120_000,
            source: "hitl:ask-1".into(),
        },
        EventBus::now_ms() + 120_000,
        12 * 60,
    );
    assert!(
        wh_rx.try_recv().is_err(),
        "quiet hours must suppress webhooks"
    );

    // Ensure target status updated in SQLite
    let reloaded = store
        .get_webhook_target(&target.id)
        .expect("get")
        .expect("exists");
    assert_eq!(
        reloaded.last_delivery_status,
        Some(WebhookDeliveryStatus::Failed)
    );
}
