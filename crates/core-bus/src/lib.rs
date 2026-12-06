pub mod acp_state;
pub mod agent_monitor;
pub mod bus;
pub mod error;
pub mod hitl;
pub mod notifications;
pub mod privacy;
pub mod proxy;
pub mod server;
pub mod store;

pub use acp_state::{AcpLiveSessionMeta, AcpLiveStore, AcpPermissionDelta, AcpToolCallDelta};

pub use agent_monitor::{
    normalize_engine_id, AgentMonitorSnapshot, AgentTaskState, EngineStatusSummary, ProbeRoots,
    WaitingTaskItem, AGENT_PUSH_TOPIC, AGENT_STATUS_DEFAULT_TOPIC,
};
pub use bus::{
    effective_poll_interval, ActionExecutionResult, AiActionBackfillOutcome, EventBus,
    SandboxContextBroker, SandboxVerifyBroker, TopicSummary, HUB_NOTIFICATION_ROUTED_TOPIC,
};
pub use error::BusError;
pub use hitl::HitlCoordinator;
pub use notifications::{AcpRouteDeliverer, AcpRouteDeliveryOutcome, NotificationRuleEngine};
pub use privacy::{
    collect_secret_field_names, is_sensitive_key, redact_sensitive_string, sanitize_context_value,
    sanitize_non_secret_config,
};
pub use proxy::{
    EncryptedSqliteSecretResolver, MemorySecretResolver, NetworkProxy, SecretResolver,
};
pub use server::{bind_local_listener, build_bus_router, BusServerState};
pub use store::StateStore;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::Arc;
    use tokio::time::{timeout, Duration};
    use widget_pkg::{
        ActionSpec, CanvasLayoutItem, DataSourceSpec, DesktopSettings, IntervalSpec, RendererKind,
        WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize, DEFAULT_CANVAS_ID,
    };

    #[tokio::test]
    async fn push_endpoint_requires_bearer_and_broadcasts_event() {
        let store = StateStore::open_in_memory().expect("in-memory sqlite");
        let secrets = Arc::new(MemorySecretResolver::default());
        let proxy = NetworkProxy::new(secrets).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let mut rx = bus.subscribe();

        let state = BusServerState {
            bus: bus.clone(),
            bearer_token: "test-token".into(),
        };
        let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
        let app = build_bus_router(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let unauth = client
            .post(format!("http://{addr}/api/v1/push/ci.build"))
            .json(&json!({"ok": true}))
            .send()
            .await
            .expect("send unauth");
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let ok = client
            .post(format!("http://{addr}/api/v1/push/ci.build"))
            .bearer_auth("test-token")
            .json(&json!({"ok": true, "branch": "main"}))
            .send()
            .await
            .expect("send auth");
        assert_eq!(ok.status(), reqwest::StatusCode::OK);

        let evt = timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("event timeout")
            .expect("event recv");
        assert_eq!(evt.topic, "ci.build");
        assert_eq!(evt.payload["branch"], "main");
    }

    #[tokio::test]
    async fn pull_scheduler_injects_secret_and_publishes_to_bus() {
        let (mock_listener, mock_addr) = bind_local_listener(0).await.expect("bind mock");
        let mock_app = Router::new().route(
            "/metrics",
            get(|headers: axum::http::HeaderMap| async move {
                let auth = headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                Json(json!({ "gpu": 42, "authed": auth == "Bearer super-secret" }))
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let store = StateStore::open_in_memory().expect("store");
        let secrets = Arc::new(MemorySecretResolver::default());
        secrets.set("gpu_tok", "super-secret");
        let proxy = NetworkProxy::new(secrets).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let mut rx = bus.subscribe();

        let mut headers = HashMap::new();
        headers.insert("Authorization".into(), "Bearer {{secret:gpu_tok}}".into());

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.mock-pull".into(),
                name: "Mock Pull".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 200, h: 120 },
                topics: vec!["system.gpu".into()],
                sources: vec![DataSourceSpec {
                    id: "gpu".into(),
                    source_type: "http_poll".into(),
                    url: format!("http://{mock_addr}/metrics"),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(1),
                    topic: "system.gpu".into(),
                    headers,
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions {
                    network: vec![mock_addr.to_string()],
                    commands: vec![],
                },
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.schedule_widget_sources(&pkg).expect("schedule pull");
        let evt = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("pull event timeout")
            .expect("pull event recv");
        assert_eq!(evt.topic, "system.gpu");
        assert_eq!(evt.payload["gpu"], 42);
        assert_eq!(evt.payload["authed"], true);
        bus.stop_widget_sources(&pkg.manifest.id);
    }

    #[test]
    fn encrypted_sqlite_secret_resolver_never_stores_plaintext_and_rejects_wrong_key() {
        let store = StateStore::open_in_memory().expect("store");
        let resolver = EncryptedSqliteSecretResolver::new(store.clone(), [7u8; 32]);
        resolver
            .set_secret("github_token", "ghp_super_secret_value_123")
            .expect("encrypt and store");

        // Raw SQLite ciphertext must NOT contain plaintext
        let (_, raw_ct) = store
            .get_encrypted_secret("github_token")
            .expect("read raw")
            .expect("exists");
        let raw_lossy = String::from_utf8_lossy(&raw_ct);
        assert!(!raw_lossy.contains("ghp_super_secret_value_123"));

        // Decryption with correct master key succeeds
        let decrypted = resolver
            .get_secret("github_token")
            .expect("decrypt")
            .expect("some");
        assert_eq!(decrypted, "ghp_super_secret_value_123");
        assert_eq!(
            resolver.list_secret_keys().expect("list keys"),
            vec!["github_token".to_string()]
        );

        // Decryption with wrong master key fails cleanly
        let wrong_resolver = EncryptedSqliteSecretResolver::new(store, [9u8; 32]);
        assert!(matches!(
            wrong_resolver.get_secret("github_token"),
            Err(BusError::Crypto(_))
        ));
    }

    #[tokio::test]
    async fn system_metrics_source_emits_real_cpu_and_memory_without_http_server() {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.sys-test".into(),
                name: "Sys Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::CanvasWorker,
                default_size: WidgetSize { w: 280, h: 160 },
                topics: vec!["system.cpu".into()],
                sources: vec![DataSourceSpec {
                    id: "native-sys".into(),
                    source_type: "system_metrics".into(),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(1),
                    topic: "system.cpu".into(),
                    metrics: vec!["cpu".into(), "memory".into()],
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.schedule_widget_sources(&pkg)
            .expect("schedule system_metrics");
        let evt = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("sys metrics timeout")
            .expect("sys metrics recv");
        assert_eq!(evt.topic, "system.cpu");
        assert!(evt.payload["cpuPercent"].is_number());
        assert!(evt.payload["memoryTotalMb"].as_u64().unwrap_or(0) > 0);
        bus.stop_widget_sources(&pkg.manifest.id);
    }

    #[tokio::test]
    async fn local_command_source_executes_whitelisted_binary_without_shell() {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.cmd-test".into(),
                name: "Cmd Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 280, h: 160 },
                topics: vec!["dev.git".into()],
                sources: vec![DataSourceSpec {
                    id: "git-ver".into(),
                    source_type: "local_command".into(),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(1),
                    topic: "dev.git".into(),
                    command: Some("git".into()),
                    args: vec!["--version".into()],
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions {
                    network: vec![],
                    commands: vec!["git".into()],
                },
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.schedule_widget_sources(&pkg)
            .expect("schedule local_command");
        let evt = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("cmd event timeout")
            .expect("cmd event recv");
        assert_eq!(evt.topic, "dev.git");
        assert!(evt.payload["stdout"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .contains("git version"));
        bus.stop_widget_sources(&pkg.manifest.id);
    }

    #[tokio::test]
    async fn ws_verify_bridge_roundtrips_sandbox_result_and_handles_disconnect() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};
        use widget_pkg::{BusEvent, WidgetVerifyResult};

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.ws-verify".into(),
                name: "WS Verify".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::CanvasWorker,
                default_size: WidgetSize { w: 300, h: 160 },
                topics: vec!["system.pulse".into()],
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: Some("export function onEvent(e, s) { return { ...s, v: 1 }; }".into()),
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        let sample_event = BusEvent {
            topic: "system.pulse".into(),
            payload: json!({ "value": 42 }),
            ts: 1,
            source: "test".into(),
        };

        // Without connected WS client -> returns honest failure
        let no_client = bus
            .verify_in_frontend(
                &pkg,
                sample_event.clone(),
                json!({}),
                json!({}),
                Duration::from_millis(200),
            )
            .await;
        assert!(!no_client.passed);
        assert!(!no_client.sandbox_executed);
        assert!(no_client
            .runtime_error
            .as_deref()
            .unwrap_or_default()
            .contains("not connected"));

        // Connect WS client to real Axum bus server
        let (listener, addr) = bind_local_listener(0).await.expect("bind");
        let app = build_bus_router(BusServerState {
            bus: bus.clone(),
            bearer_token: "ws-tok".into(),
        });
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token=ws-tok"))
            .await
            .expect("connect ws");

        // Wait until server registers client
        for _ in 0..20 {
            if bus.verify_broker().connected_client_count() > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(bus.verify_broker().connected_client_count(), 1);

        let verify_bus = bus.clone();
        let verify_pkg = pkg.clone();
        let verify_fut = tokio::spawn(async move {
            verify_bus
                .verify_in_frontend(
                    &verify_pkg,
                    sample_event,
                    json!({}),
                    json!({}),
                    Duration::from_secs(2),
                )
                .await
        });

        let incoming = timeout(Duration::from_secs(2), ws_stream.next())
            .await
            .expect("ws recv timeout")
            .expect("ws item")
            .expect("ws ok");
        let WsMsg::Text(txt) = incoming else {
            panic!("expected text message");
        };
        let env: serde_json::Value = serde_json::from_str(&txt).expect("parse req");
        assert_eq!(env["type"], "widget.verify.request");
        let req_id = env["requestId"].as_str().expect("requestId");

        let reply = json!({
            "type": "widget.verify.result",
            "requestId": req_id,
            "result": WidgetVerifyResult {
                passed: true,
                valid: true,
                id: pkg.manifest.id.clone(),
                frame_duration_ms: 1.25,
                within_frame_budget: true,
                runtime_error: None,
                warning: None,
                static_passed: true,
                sandbox_executed: true,
                logic_duration_ms: Some(0.45),
                needs_next_frame: Some(false),
            }
        });
        ws_stream
            .send(WsMsg::Text(reply.to_string().into()))
            .await
            .expect("send result");

        let result = verify_fut.await.expect("join");
        assert!(result.passed);
        assert!(result.sandbox_executed);
        assert!((result.frame_duration_ms - 1.25).abs() < f64::EPSILON);
    }

    #[test]
    fn throttles_non_high_priority_sources_when_hidden_and_persists_desktop_settings() {
        assert_eq!(
            effective_poll_interval(Duration::from_secs(2), false, None),
            Duration::from_secs(2)
        );
        assert_eq!(
            effective_poll_interval(Duration::from_secs(2), true, None),
            Duration::from_secs(8)
        );
        assert_eq!(
            effective_poll_interval(Duration::from_secs(2), true, Some("high")),
            Duration::from_secs(2)
        );

        let store = StateStore::open_in_memory().expect("store");
        assert_eq!(
            store.load_desktop_settings().expect("default settings"),
            DesktopSettings::default()
        );

        let focus = store
            .create_canvas("focus", "专注监控")
            .expect("create canvas");
        assert_eq!(focus.id, "focus");

        let saved = store
            .save_desktop_settings(
                &DesktopSettings {
                    always_on_top: true,
                    frameless_glass: true,
                    global_hotkey_enabled: true,
                    global_hotkey: "option+space".into(),
                    close_to_tray: true,
                    active_canvas_id: "focus".into(),
                    ..DesktopSettings::default()
                },
                12345,
            )
            .expect("save settings");
        assert_eq!(saved.global_hotkey, "Alt+Space");
        assert_eq!(
            store.load_desktop_settings().expect("reload settings"),
            saved
        );

        // Multi-canvas layout isolation check
        store
            .upsert_layout(&CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "w1".into(),
                x: 10.0,
                y: 20.0,
                w: 300,
                h: 180,
                visible: true,
                z_index: 1,
                pinned: false,
            })
            .expect("layout default");
        store
            .upsert_layout(&CanvasLayoutItem {
                canvas_id: "focus".into(),
                widget_id: "w1".into(),
                x: 100.0,
                y: 120.0,
                w: 320,
                h: 200,
                visible: true,
                z_index: 1,
                pinned: false,
            })
            .expect("layout focus");
        assert_eq!(
            store
                .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
                .expect("default layouts")[0]
                .x,
            10.0
        );
        assert_eq!(
            store
                .list_layouts_for_canvas("focus")
                .expect("focus layouts")[0]
                .x,
            100.0
        );
    }

    #[tokio::test]
    async fn unhiding_window_immediately_wakes_throttled_pull_source() {
        let (mock_listener, mock_addr) = bind_local_listener(0).await.expect("bind mock");
        let mock_app = Router::new().route("/ping", get(|| async { Json(json!({ "ok": true })) }));
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        bus.set_window_hidden(true);
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.wake-test".into(),
                name: "Wake Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 200, h: 120 },
                topics: vec!["wake.ping".into()],
                sources: vec![DataSourceSpec {
                    id: "ping".into(),
                    source_type: "http_poll".into(),
                    url: format!("http://{mock_addr}/ping"),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(10),
                    topic: "wake.ping".into(),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions {
                    network: vec![mock_addr.to_string()],
                    commands: vec![],
                },
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.schedule_widget_sources(&pkg).expect("schedule");
        // Consume initial poll
        let _first = timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("first timeout")
            .expect("first recv");

        // Now source is sleeping 40s (10s * 4). Unhiding must wake it immediately (< 2s)
        bus.set_window_hidden(false);
        let woken = timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("wake timeout")
            .expect("wake recv");
        assert_eq!(woken.topic, "wake.ping");
        bus.stop_widget_sources(&pkg.manifest.id);
    }

    #[test]
    fn saves_reads_and_deletes_widget_config_in_sqlite() {
        let store = StateStore::open_in_memory().expect("store");
        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.cfg-test".into(),
                name: "Cfg Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 280, h: 160 },
                topics: vec![],
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({
                    "type": "object",
                    "properties": { "warnThreshold": { "type": "number", "default": 80 } }
                }),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        store.upsert_widget(&pkg, 1000).expect("upsert widget");
        assert!(store
            .get_widget_config("com.pulsehub.cfg-test")
            .expect("read empty")
            .is_none());

        store
            .save_widget_config(
                "com.pulsehub.cfg-test",
                &json!({ "warnThreshold": 65, "enabled": true }),
                2000,
            )
            .expect("save config");
        let saved = store
            .get_widget_config("com.pulsehub.cfg-test")
            .expect("read saved")
            .expect("config exists");
        assert_eq!(saved.config["warnThreshold"], 65);
        assert_eq!(saved.config["enabled"], true);
        assert_eq!(saved.updated_at, 2000);

        store
            .delete_widget("com.pulsehub.cfg-test")
            .expect("delete widget");
        assert!(store
            .get_widget_config("com.pulsehub.cfg-test")
            .expect("read after delete")
            .is_none());
    }

    #[tokio::test]
    async fn execute_widget_action_enforces_confirm_whitelist_and_injects_secret() {
        use axum::routing::post;

        let (mock_listener, mock_addr) = bind_local_listener(0).await.expect("bind mock");
        let mock_app = Router::new().route(
            "/restart",
            post(
                |headers: axum::http::HeaderMap, Json(body): Json<serde_json::Value>| async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    Json(json!({
                        "restarted": body["force"] == true,
                        "authed": auth == "Bearer hook-secret-99"
                    }))
                },
            ),
        );
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let store = StateStore::open_in_memory().expect("store");
        let secrets = Arc::new(MemorySecretResolver::default());
        secrets.set("webhook_tok", "hook-secret-99");
        let proxy = NetworkProxy::new(secrets).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.action-test".into(),
                name: "Action Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 280, h: 160 },
                topics: vec![],
                sources: vec![],
                permissions: WidgetPermissions {
                    network: vec![mock_addr.to_string()],
                    commands: vec![],
                },
                config_schema: json!({}),
                actions: vec![ActionSpec {
                    id: "restart-svc".into(),
                    label: "重启服务".into(),
                    action_type: "http_webhook".into(),
                    url: format!("http://{mock_addr}/restart"),
                    method: "POST".into(),
                    requires_confirm: true,
                    headers: HashMap::from([(
                        "Authorization".into(),
                        "Bearer {{secret:webhook_tok}}".into(),
                    )]),
                    body: Some(json!({ "force": true })),
                    ..ActionSpec::default()
                }],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        store.upsert_widget(&pkg, 1000).expect("upsert widget");

        // 1. Unconfirmed action with requiresConfirm=true MUST be rejected
        let unconfirmed = bus
            .execute_widget_action("com.pulsehub.action-test", "restart-svc", false)
            .await
            .unwrap_err();
        assert!(matches!(
            unconfirmed,
            BusError::ActionConfirmationRequired(_)
        ));

        // 2. Confirmed action executes via NetworkProxy with decrypted secret header
        let result = bus
            .execute_widget_action("com.pulsehub.action-test", "restart-svc", true)
            .await
            .expect("confirmed action succeeds");
        assert!(result.ok);
        assert_eq!(result.status, 200);
        assert_eq!(result.response["restarted"], true);
        assert_eq!(result.response["authed"], true);

        // 3. Even if an unvalidated action bypassed manifest validation, NetworkProxy still blocks undeclared host
        let mut rogue = pkg;
        rogue.manifest.id = "com.pulsehub.rogue-action".into();
        rogue.manifest.actions[0].requires_confirm = false;
        rogue.manifest.actions[0].url = "https://unauthorized.example.com/hook".into();
        // Bypass store.upsert_widget validation by inserting raw JSON directly to test defense-in-depth
        let conn_pkg = WidgetPackage {
            manifest: WidgetManifest {
                permissions: WidgetPermissions::default(),
                ..rogue.manifest.clone()
            },
            ..rogue
        };
        assert!(conn_pkg.validate().is_err());
        let err = bus
            .proxy()
            .fetch_json_with_status(
                "http://169.254.169.254/latest/meta-data/",
                "GET",
                &HashMap::new(),
                None,
                &WidgetPermissions {
                    network: vec!["169.254.169.254".into()],
                    commands: vec![],
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            BusError::WidgetPkg(widget_pkg::WidgetPkgError::BlockedCloudMetadata(_))
        ));
    }

    #[test]
    fn schedule_widget_sources_from_non_tokio_thread_uses_runtime_handle_without_panic() {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        let (mock_listener, mock_addr) = rt
            .block_on(bind_local_listener(0))
            .expect("bind mock pull server");
        let mock_app = Router::new().route("/ping", get(|| async { Json(json!({ "ok": true })) }));
        rt.spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        // Intentionally construct EventBus OUTSIDE any Tokio runtime and attach handle afterward
        let bus = EventBus::new(store, proxy);
        bus.set_runtime_handle(rt.handle().clone());
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.non-tokio-regression".into(),
                name: "Non-Tokio Regression".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 300, h: 180 },
                topics: vec!["reg.http".into(), "reg.sys".into(), "reg.git".into()],
                sources: vec![
                    DataSourceSpec {
                        id: "http".into(),
                        source_type: "http_poll".into(),
                        url: format!("http://{mock_addr}/ping"),
                        method: "GET".into(),
                        interval_sec: IntervalSpec::Seconds(1),
                        topic: "reg.http".into(),
                        priority: Some("high".into()),
                        ..DataSourceSpec::default()
                    },
                    DataSourceSpec {
                        id: "sys".into(),
                        source_type: "system_metrics".into(),
                        method: "GET".into(),
                        interval_sec: IntervalSpec::Seconds(1),
                        topic: "reg.sys".into(),
                        metrics: vec!["memory".into()],
                        priority: Some("high".into()),
                        ..DataSourceSpec::default()
                    },
                    DataSourceSpec {
                        id: "cmd".into(),
                        source_type: "local_command".into(),
                        method: "GET".into(),
                        interval_sec: IntervalSpec::Seconds(1),
                        topic: "reg.git".into(),
                        command: Some("git".into()),
                        args: vec!["--version".into()],
                        priority: Some("high".into()),
                        ..DataSourceSpec::default()
                    },
                ],
                permissions: WidgetPermissions {
                    network: vec![mock_addr.to_string()],
                    commands: vec!["git".into()],
                },
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        let bus_for_thread = bus.clone();
        let pkg_for_thread = pkg.clone();
        std::thread::spawn(move || {
            assert!(
                tokio::runtime::Handle::try_current().is_err(),
                "must execute outside any Tokio runtime context"
            );
            bus_for_thread
                .schedule_widget_sources(&pkg_for_thread)
                .expect("schedule_widget_sources must succeed off-runtime when handle is set");
        })
        .join()
        .expect("non-Tokio thread must not panic");

        let mut seen = std::collections::HashSet::new();
        rt.block_on(async {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            while seen.len() < 3 {
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                let evt = timeout(remaining, rx.recv())
                    .await
                    .expect("timeout waiting for non-Tokio scheduled source events")
                    .expect("broadcast recv");
                if evt.topic == "reg.http" {
                    assert_eq!(evt.payload["ok"], true);
                } else if evt.topic == "reg.sys" {
                    assert!(evt.payload["memoryTotalMb"].as_u64().unwrap_or(0) > 0);
                } else if evt.topic == "reg.git" {
                    assert_eq!(evt.payload["exitCode"], 0);
                }
                seen.insert(evt.topic);
            }
        });

        bus.stop_widget_sources(&pkg.manifest.id);
        rt.shutdown_background();
    }

    #[test]
    fn schedule_widget_sources_without_any_runtime_returns_error_instead_of_panicking() {
        std::thread::spawn(|| {
            assert!(tokio::runtime::Handle::try_current().is_err());
            let store = StateStore::open_in_memory().expect("store");
            let proxy =
                NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
            let bus = EventBus::new(store, proxy);

            let pkg_with_source = WidgetPackage {
                manifest: WidgetManifest {
                    schema_version: "1.0".into(),
                    id: "com.pulsehub.no-rt-source".into(),
                    name: "No Runtime".into(),
                    version: "0.1.0".into(),
                    author: "test".into(),
                    renderer: RendererKind::Schema,
                    default_size: WidgetSize { w: 240, h: 140 },
                    topics: vec!["dev.git".into()],
                    sources: vec![DataSourceSpec {
                        id: "git".into(),
                        source_type: "local_command".into(),
                        method: "GET".into(),
                        interval_sec: IntervalSpec::Seconds(5),
                        topic: "dev.git".into(),
                        command: Some("git".into()),
                        args: vec!["--version".into()],
                        ..DataSourceSpec::default()
                    }],
                    permissions: WidgetPermissions {
                        network: vec![],
                        commands: vec!["git".into()],
                    },
                    config_schema: json!({}),
                    actions: vec![],
                    notification_presets: vec![],
                    i18n: None,
                    allow_ai_read: true,
                    default_pinned: false,
                },
                logic_js: None,
                view_js: "export function render() { return false; }".into(),
                view_html: None,
            };

            let err = bus
                .schedule_widget_sources(&pkg_with_source)
                .expect_err("missing runtime should return error rather than panic");
            assert!(matches!(err, BusError::NoTokioRuntime));

            let push_only_pkg = WidgetPackage {
                manifest: WidgetManifest {
                    id: "com.pulsehub.push-only".into(),
                    sources: vec![],
                    permissions: WidgetPermissions::default(),
                    ..pkg_with_source.manifest
                },
                ..pkg_with_source
            };
            bus.schedule_widget_sources(&push_only_pkg)
                .expect("push-only widget with zero sources succeeds without Tokio runtime");
        })
        .join()
        .expect("thread must not panic");
    }

    #[test]
    fn notification_engine_matches_all_operators_nested_paths_and_templates() {
        use crate::notifications::interpolate_template;
        use widget_pkg::{
            BusEvent, ConditionMatchMode, ConditionOperator, EdgeDirection, NotificationActions,
            NotificationCondition, NotificationRule, OsNotificationAction,
        };

        let store = StateStore::open_in_memory().expect("store");
        let engine = NotificationRuleEngine::new(store);

        let rule = engine
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Agent Waiting & Build Alert".into(),
                enabled: true,
                topic: "alerts.*".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![
                    NotificationCondition {
                        path: "summary.totalWaiting".into(),
                        op: ConditionOperator::Gt,
                        value: Some(json!(0)),
                    },
                    NotificationCondition {
                        path: "engines[1].status".into(),
                        op: ConditionOperator::Eq,
                        value: Some(json!("waiting")),
                    },
                    NotificationCondition {
                        path: "engines[1].status".into(),
                        op: ConditionOperator::Neq,
                        value: Some(json!("idle")),
                    },
                    NotificationCondition {
                        path: "summary.waitingRatio".into(),
                        op: ConditionOperator::Gte,
                        value: Some(json!(0.5)),
                    },
                    NotificationCondition {
                        path: "summary.queueDepth".into(),
                        op: ConditionOperator::Lt,
                        value: Some(json!(10)),
                    },
                    NotificationCondition {
                        path: "summary.retries".into(),
                        op: ConditionOperator::Lte,
                        value: Some(json!(3)),
                    },
                    NotificationCondition {
                        path: "message".into(),
                        op: ConditionOperator::Contains,
                        value: Some(json!("approval")),
                    },
                    NotificationCondition {
                        path: "tags".into(),
                        op: ConditionOperator::Contains,
                        value: Some(json!("urgent")),
                    },
                    NotificationCondition {
                        path: "$.meta.owner".into(),
                        op: ConditionOperator::Exists,
                        value: Some(json!(true)),
                    },
                    NotificationCondition {
                        path: "$.meta.mutedReason".into(),
                        op: ConditionOperator::Exists,
                        value: Some(json!(false)),
                    },
                ],
                for_sec: 0,
                cooldown_sec: 0,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "{{engines[1].name}} 等待确认 ({{topic}})".into(),
                        body: "等待任务 {{summary.totalWaiting}} 个: {{message}}".into(),
                    }),
                    highlight_widget_id: Some("com.pulsehub.webhook-alerts".into()),
                    summon_edge: Some(EdgeDirection::Right),
                    route_to_acp_session: None,
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save rule");

        // Internal hub.* topics and non-matching topics must not match
        let hub_evt = BusEvent {
            topic: "hub.widget.updated".into(),
            payload: json!({}),
            ts: 1000,
            source: "ui".into(),
        };
        assert!(engine.evaluate_event_at(&hub_evt, 1000, 600).is_empty());

        let matching_evt = BusEvent {
            topic: "alerts.agent".into(),
            payload: json!({
                "summary": { "totalWaiting": 2, "waitingRatio": 0.5, "queueDepth": 4, "retries": 3 },
                "engines": [
                    { "name": "Claude", "status": "running" },
                    { "name": "Codex", "status": "waiting" }
                ],
                "message": "Requires approval for shell command",
                "tags": ["ci", "urgent"],
                "meta": { "owner": "hongan" },
                "apiToken": "super-secret-token"
            }),
            ts: 2000,
            source: "push:http".into(),
        };

        let triggers = engine.evaluate_event_at(&matching_evt, 2000, 600);
        assert_eq!(triggers.len(), 1);
        assert_eq!(triggers[0].rule_id, rule.id);
        assert_eq!(triggers[0].title, "Codex 等待确认 (alerts.agent)");
        assert_eq!(
            triggers[0].body,
            "等待任务 2 个: Requires approval for shell command"
        );
        assert_eq!(
            triggers[0].highlight_widget_id.as_deref(),
            Some("com.pulsehub.webhook-alerts")
        );
        assert_eq!(triggers[0].summon_edge, Some(EdgeDirection::Right));
        // Secret keys must be redacted in payload preview
        assert!(!triggers[0]
            .payload_preview
            .as_deref()
            .unwrap_or_default()
            .contains("super-secret-token"));
        assert!(triggers[0]
            .payload_preview
            .as_deref()
            .unwrap_or_default()
            .contains("[REDACTED]"));

        // Any-match mode fires when only one condition matches
        let any_rule = engine
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Any Match".into(),
                enabled: true,
                topic: "alerts.agent".into(),
                match_mode: ConditionMatchMode::Any,
                conditions: vec![
                    NotificationCondition {
                        path: "summary.totalWaiting".into(),
                        op: ConditionOperator::Gt,
                        value: Some(json!(100)),
                    },
                    NotificationCondition {
                        path: "engines[0].status".into(),
                        op: ConditionOperator::Eq,
                        value: Some(json!("running")),
                    },
                ],
                for_sec: 0,
                cooldown_sec: 0,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions::default(),
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save any rule");
        let any_triggers = engine.evaluate_event_at(&matching_evt, 3000, 600);
        assert!(any_triggers.iter().any(|t| t.rule_id == any_rule.id));
        assert_eq!(
            interpolate_template("Source={{$source}}", &matching_evt),
            "Source=push:http"
        );
    }

    #[test]
    fn notification_engine_enforces_for_sec_cooldown_mute_quiet_hours_and_sqlite_persistence() {
        use widget_pkg::{
            BusEvent, ConditionMatchMode, ConditionOperator, NotificationActions,
            NotificationCondition, NotificationRule, NotificationSettings, OsNotificationAction,
            QuietHoursConfig, MAX_NOTIFICATION_HISTORY,
        };

        let dir = std::env::temp_dir().join(format!(
            "pulse-hub-notifications-persist-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("notifications.sqlite");
        let _ = std::fs::remove_file(&db_path);

        let rule_id: String;
        {
            let store = StateStore::open_file(&db_path).expect("open sqlite");
            let engine = NotificationRuleEngine::new(store);
            let rule = engine
                .save_rule(&NotificationRule {
                    id: String::new(),
                    name: "Sustained CPU".into(),
                    enabled: true,
                    topic: "system.pulse".into(),
                    match_mode: ConditionMatchMode::All,
                    conditions: vec![NotificationCondition {
                        path: "cpuPercent".into(),
                        op: ConditionOperator::Gt,
                        value: Some(json!(90)),
                    }],
                    for_sec: 60,
                    cooldown_sec: 300,
                    dedup_key_template: None,
                    dedup_ttl_sec: 0,
                    actions: NotificationActions {
                        os_notification: Some(OsNotificationAction {
                            enabled: true,
                            title: "CPU High".into(),
                            body: "{{cpuPercent}}%".into(),
                        }),
                        highlight_widget_id: None,
                        summon_edge: None,
                        route_to_acp_session: None,
                    },
                    source_widget_id: Some("com.pulsehub.pulse-radar".into()),
                    created_at: 0,
                    updated_at: 0,
                })
                .expect("save rule");
            rule_id = rule.id.clone();

            let high = |ts: i64, cpu: f64| BusEvent {
                topic: "system.pulse".into(),
                payload: json!({ "cpuPercent": cpu }),
                ts,
                source: "system:test".into(),
            };

            // t = 10s -> starts pending window (must NOT fire yet)
            assert!(engine
                .evaluate_event_at(&high(10_000, 95.0), 10_000, 600)
                .is_empty());
            // t = 40s -> 30s < 60s (must NOT fire)
            assert!(engine
                .evaluate_event_at(&high(40_000, 94.0), 40_000, 600)
                .is_empty());
            // t = 50s -> dips below 90 -> resets sustained timer!
            assert!(engine
                .evaluate_event_at(&high(50_000, 42.0), 50_000, 600)
                .is_empty());
            // t = 75s -> rises above 90 -> starts new window at 75s (NOT fired even though 75-10 >= 60)
            assert!(engine
                .evaluate_event_at(&high(75_000, 92.0), 75_000, 600)
                .is_empty());
            // t = 134_999 -> 59.999s < 60s
            assert!(engine
                .evaluate_event_at(&high(134_999, 93.0), 134_999, 600)
                .is_empty());
            // t = 135_000 -> sustained 60s! FIRES!
            let fired = engine.evaluate_event_at(&high(135_000, 96.5), 135_000, 600);
            assert_eq!(fired.len(), 1);
            assert_eq!(fired[0].body, "96.5%");

            // t = 200_000 -> within 300s cooldown -> suppressed
            assert!(engine
                .evaluate_event_at(&high(200_000, 99.0), 200_000, 600)
                .is_empty());

            // Global mute suppresses firing even after cooldown elapsed (t = 500_000)
            engine
                .update_settings(&NotificationSettings {
                    notifications_muted: true,
                    quiet_hours: None,
                    auto_routing_paused: false,
                })
                .expect("mute");
            assert!(engine
                .evaluate_event_at(&high(500_000, 98.0), 500_000, 600)
                .is_empty());

            // Quiet hours (23:00 - 08:00 overnight) suppresses at 23:30 (1410) & 02:00 (120), allows at 09:00 (540)
            engine
                .update_settings(&NotificationSettings {
                    notifications_muted: false,
                    quiet_hours: Some(QuietHoursConfig {
                        enabled: true,
                        start_hhmm: "23:00".into(),
                        end_hhmm: "08:00".into(),
                    }),
                    auto_routing_paused: false,
                })
                .expect("quiet hours");
            assert!(engine
                .evaluate_event_at(&high(510_000, 98.0), 510_000, 23 * 60 + 30)
                .is_empty());
            assert!(engine
                .evaluate_event_at(&high(520_000, 98.0), 520_000, 2 * 60)
                .is_empty());
            let after_quiet = engine.evaluate_event_at(&high(530_000, 98.5), 530_000, 9 * 60);
            assert_eq!(after_quiet.len(), 1);
        }

        // Reopen DB from disk -> rules, settings, cooldown last_fired_at, and history persist!
        let reopened_store = StateStore::open_file(&db_path).expect("reopen sqlite");
        let reopened_engine = NotificationRuleEngine::new(reopened_store);
        let rules = reopened_engine.list_rules().expect("rules");
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].id, rule_id);
        let settings = reopened_engine.get_settings().expect("settings");
        assert!(settings.quiet_hours.as_ref().is_some_and(|q| q.enabled));

        let history = reopened_engine.list_history(50).expect("history");
        assert_eq!(history.len(), 2);
        assert!(!history[0].read);
        assert_eq!(
            reopened_engine
                .mark_history_read(Some(&history[0].id))
                .expect("mark one"),
            1
        );
        assert_eq!(
            reopened_engine.mark_history_read(None).expect("mark all"),
            1
        );

        // Ring retention caps history at MAX_NOTIFICATION_HISTORY (100)
        for i in 0..(MAX_NOTIFICATION_HISTORY + 15) {
            let mut r = rules[0].clone();
            r.name = format!("Test {i}");
            let _ = reopened_engine.test_fire_rule(&r, None).expect("test fire");
        }
        let capped = reopened_engine
            .list_history(MAX_NOTIFICATION_HISTORY + 20)
            .expect("list capped");
        assert_eq!(capped.len(), MAX_NOTIFICATION_HISTORY);
        assert_eq!(
            reopened_engine.clear_history().expect("clear history"),
            MAX_NOTIFICATION_HISTORY
        );
        assert!(reopened_engine.list_history(10).expect("empty").is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn push_and_pull_sources_trigger_notification_engine_even_when_window_hidden() {
        use widget_pkg::{
            ConditionMatchMode, ConditionOperator, EdgeDirection, NotificationActions,
            NotificationCondition, NotificationRule, OsNotificationAction,
        };

        let (mock_listener, mock_addr) = bind_local_listener(0).await.expect("bind mock");
        let mock_app = Router::new().route(
            "/health",
            get(|| async { Json(json!({ "status": "degraded", "errors": 3 })) }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        bus.set_window_hidden(true);

        let mut trigger_rx = bus.notifications().subscribe_triggers();

        // 1. Push rule
        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "CI Failure".into(),
                enabled: true,
                topic: "ci.build".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "status".into(),
                    op: ConditionOperator::Eq,
                    value: Some(json!("failed")),
                }],
                for_sec: 0,
                cooldown_sec: 300,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "Build Failed".into(),
                        body: "Branch {{branch}} failed".into(),
                    }),
                    highlight_widget_id: Some("com.pulsehub.webhook-alerts".into()),
                    summon_edge: Some(EdgeDirection::Left),
                    route_to_acp_session: None,
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save push rule");

        // 2. Pull (http_poll) rule
        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Service Degraded".into(),
                enabled: true,
                topic: "svc.health".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "status".into(),
                    op: ConditionOperator::Eq,
                    value: Some(json!("degraded")),
                }],
                for_sec: 0,
                cooldown_sec: 300,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "Service Degraded".into(),
                        body: "Errors: {{errors}}".into(),
                    }),
                    highlight_widget_id: None,
                    summon_edge: None,
                    route_to_acp_session: None,
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save pull rule");

        // Trigger HTTP Push while hidden
        let (bus_listener, bus_addr) = bind_local_listener(0).await.expect("bind bus");
        let app = build_bus_router(BusServerState {
            bus: bus.clone(),
            bearer_token: "ntf-tok".into(),
        });
        tokio::spawn(async move {
            let _ = axum::serve(bus_listener, app).await;
        });
        reqwest::Client::new()
            .post(format!("http://{bus_addr}/api/v1/push/ci.build"))
            .bearer_auth("ntf-tok")
            .json(&json!({ "status": "failed", "branch": "main" }))
            .send()
            .await
            .expect("push");

        let push_trigger = timeout(Duration::from_secs(2), trigger_rx.recv())
            .await
            .expect("push trigger timeout")
            .expect("push trigger recv");
        assert_eq!(push_trigger.title, "Build Failed");
        assert_eq!(push_trigger.body, "Branch main failed");
        assert_eq!(push_trigger.summon_edge, Some(EdgeDirection::Left));

        // Trigger Pull (http_poll) while hidden
        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.pull-notif-test".into(),
                name: "Pull Notif".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 240, h: 140 },
                topics: vec!["svc.health".into()],
                sources: vec![DataSourceSpec {
                    id: "svc".into(),
                    source_type: "http_poll".into(),
                    url: format!("http://{mock_addr}/health"),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Seconds(1),
                    topic: "svc.health".into(),
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions {
                    network: vec![mock_addr.to_string()],
                    commands: vec![],
                },
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        bus.schedule_widget_sources(&pkg).expect("schedule pull");

        let pull_trigger = timeout(Duration::from_secs(3), trigger_rx.recv())
            .await
            .expect("pull trigger timeout")
            .expect("pull trigger recv");
        assert_eq!(pull_trigger.title, "Service Degraded");
        assert_eq!(pull_trigger.body, "Errors: 3");
        bus.stop_widget_sources(&pkg.manifest.id);

        // Async wall-clock sustained forSec rule fires automatically when deadline expires without clearing
        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Async Sustained".into(),
                enabled: true,
                topic: "async.test".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "waiting".into(),
                    op: ConditionOperator::Gt,
                    value: Some(json!(0)),
                }],
                for_sec: 1,
                cooldown_sec: 300,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "Async Waiting".into(),
                        body: "Waiting={{waiting}}".into(),
                    }),
                    highlight_widget_id: None,
                    summon_edge: None,
                    route_to_acp_session: None,
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save async rule");
        bus.publish("async.test", json!({ "waiting": 2 }), "push:test");
        let async_trigger = timeout(Duration::from_secs(3), trigger_rx.recv())
            .await
            .expect("async forSec timer timeout")
            .expect("async forSec trigger");
        assert_eq!(async_trigger.title, "Async Waiting");
        assert_eq!(async_trigger.body, "Waiting=2");

        // 3. system_metrics + local_command + WebSocket notification.fired delivery
        use futures_util::StreamExt;
        use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};

        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Sys Metrics Rule".into(),
                enabled: true,
                topic: "sys.notif".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "cpuPercent".into(),
                    op: ConditionOperator::Gte,
                    value: Some(json!(0)),
                }],
                for_sec: 0,
                cooldown_sec: 300,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "Sys OK".into(),
                        body: "CPU {{cpuPercent}}%".into(),
                    }),
                    highlight_widget_id: None,
                    summon_edge: None,
                    route_to_acp_session: None,
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save sys rule");
        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Local Cmd Rule".into(),
                enabled: true,
                topic: "cmd.notif".into(),
                match_mode: ConditionMatchMode::All,
                conditions: vec![NotificationCondition {
                    path: "stdout".into(),
                    op: ConditionOperator::Contains,
                    value: Some(json!("git")),
                }],
                for_sec: 0,
                cooldown_sec: 300,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "Cmd Output".into(),
                        body: "{{stdout}}".into(),
                    }),
                    highlight_widget_id: None,
                    summon_edge: None,
                    route_to_acp_session: None,
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save cmd rule");

        let (mut ws_stream, _) = connect_async(format!("ws://{bus_addr}/api/v1/ws?token=ntf-tok"))
            .await
            .expect("connect ws");

        let sys_cmd_pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.sys-cmd-notif".into(),
                name: "Sys & Cmd Notif".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 240, h: 140 },
                topics: vec!["sys.notif".into(), "cmd.notif".into()],
                sources: vec![
                    DataSourceSpec {
                        id: "sys".into(),
                        source_type: "system_metrics".into(),
                        url: String::new(),
                        method: "GET".into(),
                        interval_sec: IntervalSpec::Seconds(1),
                        topic: "sys.notif".into(),
                        metrics: vec!["cpu".into()],
                        priority: Some("high".into()),
                        ..DataSourceSpec::default()
                    },
                    DataSourceSpec {
                        id: "cmd".into(),
                        source_type: "local_command".into(),
                        url: String::new(),
                        method: "GET".into(),
                        interval_sec: IntervalSpec::Seconds(1),
                        topic: "cmd.notif".into(),
                        command: Some("git".into()),
                        args: vec!["--version".into()],
                        priority: Some("high".into()),
                        ..DataSourceSpec::default()
                    },
                ],
                permissions: WidgetPermissions {
                    network: vec![],
                    commands: vec!["git".into()],
                },
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        bus.schedule_widget_sources(&sys_cmd_pkg)
            .expect("schedule sys+cmd");

        let mut seen_ws_rules = std::collections::HashSet::new();
        let ws_deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while seen_ws_rules.len() < 2 {
            let rem = ws_deadline.saturating_duration_since(tokio::time::Instant::now());
            let frame = timeout(rem, ws_stream.next())
                .await
                .expect("ws notification timeout")
                .expect("ws stream item")
                .expect("ws msg ok");
            if let WsMsg::Text(txt) = frame {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                    if v.get("type").and_then(serde_json::Value::as_str)
                        == Some("notification.fired")
                    {
                        if let Some(name) = v
                            .pointer("/notification/ruleName")
                            .and_then(serde_json::Value::as_str)
                        {
                            seen_ws_rules.insert(name.to_string());
                        }
                    }
                }
            }
        }
        assert!(seen_ws_rules.contains("Sys Metrics Rule"));
        assert!(seen_ws_rules.contains("Local Cmd Rule"));
        bus.stop_widget_sources(&sys_cmd_pkg.manifest.id);
    }

    #[test]
    fn notification_dedup_persists_across_sqlite_reopen_and_coordinates_with_for_sec_and_cooldown()
    {
        use widget_pkg::{
            BusEvent, ConditionMatchMode, ConditionOperator, NotificationActions,
            NotificationCondition, NotificationRule, RouteToAcpSessionAction,
        };

        let dir =
            std::env::temp_dir().join(format!("pulse-hub-dedup-persist-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        let db_path = dir.join("dedup.sqlite");

        let rule_id: String;
        {
            let store = StateStore::open_file(&db_path).expect("open db");
            let engine = NotificationRuleEngine::new(store.clone());

            let rule = engine
                .save_rule(&NotificationRule {
                    id: String::new(),
                    name: "Incident Router".into(),
                    enabled: true,
                    topic: "ext.alert".into(),
                    match_mode: ConditionMatchMode::All,
                    conditions: vec![NotificationCondition {
                        path: "severity".into(),
                        op: ConditionOperator::Eq,
                        value: Some(json!("high")),
                    }],
                    for_sec: 10,
                    cooldown_sec: 20,
                    dedup_key_template: Some("{{item.id}}".into()),
                    dedup_ttl_sec: 120,
                    actions: NotificationActions {
                        route_to_acp_session: Some(RouteToAcpSessionAction {
                            enabled: true,
                            target_session_id: "sess-ops".into(),
                            prompt_template: "Inspect item {{item.id}} ({{severity}}): {{payload}}"
                                .into(),
                        }),
                        ..Default::default()
                    },
                    source_widget_id: Some("com.example.monitor".into()),
                    created_at: 0,
                    updated_at: 0,
                })
                .expect("save rule");
            rule_id = rule.id.clone();

            let evt = |id: &str, severity: &str, ts: i64| BusEvent {
                topic: "ext.alert".into(),
                payload: json!({
                    "item": { "id": id },
                    "severity": severity,
                    "apiToken": "hidden-secret"
                }),
                ts,
                source: "push:http".into(),
            };

            // t = 1_000 -> arms 10s forSec window (does not dispatch yet)
            let (_, d0) = engine.evaluate_event_full(&evt("INC-42", "high", 1_000));
            assert!(d0.is_empty());

            // t = 11_000 -> 10s elapsed -> dispatches and persists dedup key for 120s
            let (t1, d1) = engine.evaluate_event_full(&evt("INC-42", "high", 11_000));
            assert!(t1.is_empty());
            assert_eq!(d1.len(), 1);
            assert_eq!(d1[0].dedup_key.as_deref(), Some("INC-42"));
            assert!(d1[0]
                .rendered_prompt
                .contains("Inspect item INC-42 (high):"));
            assert!(d1[0].rendered_prompt.contains("[REDACTED]"));

            // t = 15_000 -> different dedup key within 20s cooldown -> blocked by cooldown (no dedup_skipped log)
            let (_, d2) = engine.evaluate_event_full(&evt("INC-99", "high", 15_000));
            assert!(d2.is_empty());
        }

        // Reopen database cleanly (simulating app restart)
        {
            let store = StateStore::open_file(&db_path).expect("reopen db");
            let engine = NotificationRuleEngine::new(store.clone());

            let evt = |id: &str, severity: &str, ts: i64| BusEvent {
                topic: "ext.alert".into(),
                payload: json!({ "item": { "id": id }, "severity": severity }),
                ts,
                source: "push:http".into(),
            };

            // t = 50_000 (39s after t=11s; cooldown 20s passed, TTL 120s still active for INC-42) -> arms 10s forSec then dedup skips
            let (_, arm_dup) = engine.evaluate_event_full(&evt("INC-42", "high", 50_000));
            assert!(arm_dup.is_empty());
            let (_, d_dup) = engine.evaluate_event_full(&evt("INC-42", "high", 60_000));
            assert!(d_dup.is_empty());
            let hist = engine.list_acp_routing_history(10).expect("history");
            assert_eq!(hist[0].status, widget_pkg::AcpRouteStatus::DedupSkipped);
            assert_eq!(hist[0].rule_id, rule_id);
            assert_eq!(hist[0].dedup_key.as_deref(), Some("INC-42"));

            // Condition clears at 60_500 -> resets forSec window, then INC-99 (never consumed earlier) waits 10s forSec & fires at 71_000
            let (_, _clear) = engine.evaluate_event_full(&evt("INC-99", "low", 60_500));
            let (_, arm_other) = engine.evaluate_event_full(&evt("INC-99", "high", 61_000));
            assert!(arm_other.is_empty());
            let (_, d_other) = engine.evaluate_event_full(&evt("INC-99", "high", 71_000));
            assert_eq!(d_other.len(), 1);
            assert_eq!(d_other[0].dedup_key.as_deref(), Some("INC-99"));

            // Clear condition then re-arm past INC-42 TTL (11_000 + 120_000 = 131_000) -> INC-42 re-triggers!
            let (_, _clear2) = engine.evaluate_event_full(&evt("INC-42", "low", 131_500));
            let (_, arm_expired) = engine.evaluate_event_full(&evt("INC-42", "high", 132_000));
            assert!(arm_expired.is_empty());
            let (_, d_retrigger) = engine.evaluate_event_full(&evt("INC-42", "high", 142_000));
            assert_eq!(d_retrigger.len(), 1);
            assert_eq!(d_retrigger[0].dedup_key.as_deref(), Some("INC-42"));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn acp_routing_pause_decouples_from_mute_handles_missing_session_and_emits_routed_bus_event(
    ) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::sync::Mutex as AsyncMutex;
        use widget_pkg::{
            AcpRouteDispatchEvent, AcpRouteStatus, ConditionMatchMode, NotificationActions,
            NotificationRule, NotificationSettings, OsNotificationAction, RouteToAcpSessionAction,
        };

        struct MockDeliverer {
            delivered_prompts: AsyncMutex<Vec<(String, String)>>,
            calls: AtomicUsize,
        }

        #[async_trait::async_trait]
        impl AcpRouteDeliverer for MockDeliverer {
            async fn deliver_routed_prompt(
                &self,
                dispatch: &AcpRouteDispatchEvent,
            ) -> Result<AcpRouteDeliveryOutcome, BusError> {
                self.calls.fetch_add(1, Ordering::SeqCst);
                if dispatch.target_session_id == "missing-session" {
                    return Err(BusError::InvalidCanvas(
                        "ACP session not found or archived".into(),
                    ));
                }
                self.delivered_prompts.lock().await.push((
                    dispatch.target_session_id.clone(),
                    dispatch.rendered_prompt.clone(),
                ));
                Ok(AcpRouteDeliveryOutcome {
                    target_session_label: Some("Triage Agent".into()),
                })
            }
        }

        let store = StateStore::open_in_memory().expect("mem store");
        let bus = EventBus::new(
            store,
            NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy"),
        );
        let deliverer = Arc::new(MockDeliverer {
            delivered_prompts: AsyncMutex::new(Vec::new()),
            calls: AtomicUsize::new(0),
        });
        bus.set_acp_route_deliverer(deliverer.clone());

        let mut bus_rx = bus.subscribe();
        let mut trigger_rx = bus.notifications().subscribe_triggers();
        let mut routing_rx = bus.notifications().subscribe_routing_updates();

        // Save rule with BOTH OS notification and ACP session routing
        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Dual Rule".into(),
                enabled: true,
                topic: "alerts.critical".into(),
                match_mode: ConditionMatchMode::All,
                conditions: Vec::new(),
                for_sec: 0,
                cooldown_sec: 0,
                dedup_key_template: Some("{{ticket}}".into()),
                dedup_ttl_sec: 60,
                actions: NotificationActions {
                    os_notification: Some(OsNotificationAction {
                        enabled: true,
                        title: "Alert {{ticket}}".into(),
                        body: "Service {{service}}".into(),
                    }),
                    route_to_acp_session: Some(RouteToAcpSessionAction {
                        enabled: true,
                        target_session_id: "sess-live".into(),
                        prompt_template: "Handle {{ticket}} on {{service}}".into(),
                    }),
                    ..Default::default()
                },
                source_widget_id: Some("com.example.source".into()),
                created_at: 0,
                updated_at: 0,
            })
            .expect("save dual rule");

        // 1. Global auto-routing pause ON, alerts UNMUTED -> OS alert fires, ACP routing is silently suspended
        bus.notifications()
            .update_settings(&NotificationSettings {
                notifications_muted: false,
                quiet_hours: None,
                auto_routing_paused: true,
            })
            .expect("pause auto routing");

        bus.publish(
            "alerts.critical",
            json!({ "ticket": "T-1", "service": "auth" }),
            "push:http",
        );
        let notif = timeout(Duration::from_secs(2), trigger_rx.recv())
            .await
            .expect("os notification should not be blocked by auto_routing_paused")
            .expect("notif");
        assert_eq!(notif.title, "Alert T-1");
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(deliverer.calls.load(Ordering::SeqCst), 0);

        // 2. Global auto-routing pause OFF, notificationsMuted ON -> ACP routing fires (decoupled!), OS alert suppressed
        bus.notifications()
            .update_settings(&NotificationSettings {
                notifications_muted: true,
                quiet_hours: None,
                auto_routing_paused: false,
            })
            .expect("mute alerts only");

        bus.publish(
            "alerts.critical",
            json!({ "ticket": "T-2", "service": "billing" }),
            "push:http",
        );

        let routed_evt = timeout(Duration::from_secs(2), async {
            loop {
                if let Ok(evt) = bus_rx.recv().await {
                    if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                        return evt;
                    }
                }
            }
        })
        .await
        .expect("hub.notification.routed timeout");

        assert_eq!(
            routed_evt
                .payload
                .get("targetSessionId")
                .and_then(|v| v.as_str()),
            Some("sess-live")
        );
        assert_eq!(
            routed_evt
                .payload
                .get("sourceWidgetId")
                .and_then(|v| v.as_str()),
            Some("com.example.source")
        );
        assert_eq!(
            routed_evt
                .payload
                .get("targetSessionLabel")
                .and_then(|v| v.as_str()),
            Some("Triage Agent")
        );

        let delivered = deliverer.delivered_prompts.lock().await;
        assert_eq!(delivered.len(), 1);
        assert_eq!(delivered[0].0, "sess-live");
        assert_eq!(delivered[0].1, "Handle T-2 on billing");
        drop(delivered);

        // Make sure OS alert did not fire while muted
        assert!(trigger_rx.try_recv().is_err());

        // 3. Missing/archived session rule records failure safely without blocking valid rules
        bus.notifications()
            .update_settings(&NotificationSettings {
                notifications_muted: false,
                quiet_hours: None,
                auto_routing_paused: false,
            })
            .expect("unmute all");

        bus.notifications()
            .save_rule(&NotificationRule {
                id: String::new(),
                name: "Missing Target".into(),
                enabled: true,
                topic: "alerts.missing".into(),
                match_mode: ConditionMatchMode::All,
                conditions: Vec::new(),
                for_sec: 0,
                cooldown_sec: 0,
                dedup_key_template: None,
                dedup_ttl_sec: 0,
                actions: NotificationActions {
                    route_to_acp_session: Some(RouteToAcpSessionAction {
                        enabled: true,
                        target_session_id: "missing-session".into(),
                        prompt_template: "Should fail softly".into(),
                    }),
                    ..Default::default()
                },
                source_widget_id: None,
                created_at: 0,
                updated_at: 0,
            })
            .expect("save missing rule");

        bus.publish("alerts.missing", json!({}), "push:http");
        let failed_entry = timeout(Duration::from_secs(2), async {
            loop {
                if let Ok(entry) = routing_rx.recv().await {
                    if entry.rule_name == "Missing Target" && entry.status == AcpRouteStatus::Failed
                    {
                        return entry;
                    }
                }
            }
        })
        .await
        .expect("failed entry timeout");
        assert!(failed_entry
            .error_message
            .as_deref()
            .unwrap_or_default()
            .contains("archived"));

        // Confirm another rule still fires normally afterwards (non-blocking)
        bus.publish(
            "alerts.critical",
            json!({ "ticket": "T-3", "service": "gateway" }),
            "push:http",
        );
        timeout(Duration::from_secs(2), async {
            loop {
                if let Ok(evt) = bus_rx.recv().await {
                    if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                        return evt;
                    }
                }
            }
        })
        .await
        .expect("engine remains unblocked after failed route");
    }

    #[tokio::test]
    async fn hitl_coordinator_resolves_concurrent_asks_timeout_dismiss_cancel_and_http_ws() {
        use futures_util::StreamExt;
        use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};
        use widget_pkg::{
            HitlAskRequest, HitlAskStatus, HitlAskSubmission, HitlPresentRequest,
            HitlPresentStatus, HitlUrgency,
        };

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);

        // Start local HTTP/WS server
        let (listener, addr) = bind_local_listener(0).await.expect("bind");
        let app = build_bus_router(BusServerState {
            bus: bus.clone(),
            bearer_token: "hitl-tok".into(),
        });
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token=hitl-tok"))
            .await
            .expect("connect ws");

        // 1. Concurrent ui.ask calls from two agents
        let hitl1 = bus.hitl().clone();
        let ask1 = tokio::spawn(async move {
            let req: HitlAskRequest = serde_json::from_value(json!({
                "title": "Confirm replica failover",
                "sourceAgent": "claude-code",
                "urgency": "attention",
                "timeoutSec": 10,
                "body": { "blocks": [{ "type": "markdown", "content": "Promote **db-replica-02**" }] },
                "response": {
                    "kind": "choice",
                    "options": [
                        { "id": "approve", "label": "Approve", "tone": "primary" },
                        { "id": "reject", "label": "Cancel", "tone": "danger" }
                    ],
                    "allowComment": true
                }
            }))
            .expect("req1");
            hitl1.ask(req).await.expect("ask1")
        });

        let hitl2 = bus.hitl().clone();
        let ask2 = tokio::spawn(async move {
            let req: HitlAskRequest = serde_json::from_value(json!({
                "title": "Configure canary rollout",
                "sourceAgent": "codex",
                "urgency": "normal",
                "timeoutSec": 10,
                "response": {
                    "kind": "form",
                    "fields": [
                        { "id": "percent", "label": "Traffic %", "type": "number", "required": true, "min": 1, "max": 100 }
                    ]
                }
            }))
            .expect("req2");
            hitl2.ask(req).await.expect("ask2")
        });

        // Wait until both asks appear in snapshot
        for _ in 0..40 {
            if bus.hitl().snapshot().pending_ask_count == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let snap = bus.hitl().snapshot();
        assert_eq!(snap.pending_ask_count, 2);
        assert!(snap.has_attention);
        // Attention request sorts first
        assert_eq!(snap.pending_asks[0].source_agent, "claude-code");
        let id1 = snap.pending_asks[0].request_id.clone();
        let id2 = snap.pending_asks[1].request_id.clone();
        assert_ne!(id1, id2);

        // Verify WS received hub.hitl.updated
        let ws_msg = timeout(Duration::from_secs(2), ws_stream.next())
            .await
            .expect("ws timeout")
            .expect("ws item")
            .expect("ws ok");
        let WsMsg::Text(ws_txt) = ws_msg else {
            panic!("expected text ws event");
        };
        let ws_val: serde_json::Value = serde_json::from_str(&ws_txt).expect("parse ws");
        assert_eq!(ws_val["topic"], "hub.hitl.updated");

        // Answer #2 first via HTTP endpoint (requires bearer token)
        let client = reqwest::Client::new();
        let unauth = client
            .get(format!("http://{addr}/api/v1/hitl/cards"))
            .send()
            .await
            .expect("unauth get");
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let resp2 = client
            .post(format!("http://{addr}/api/v1/hitl/ask/{id2}/respond"))
            .bearer_auth("hitl-tok")
            .json(&json!({
                "status": "answered",
                "values": { "percent": 25 }
            }))
            .send()
            .await
            .expect("post respond 2");
        assert_eq!(resp2.status(), reqwest::StatusCode::OK);

        let res2 = timeout(Duration::from_secs(2), ask2)
            .await
            .expect("ask2 join")
            .expect("ask2 ok");
        assert_eq!(res2.status, HitlAskStatus::Answered);
        assert_eq!(res2.values["percent"], json!(25.0));

        // Ask #1 must STILL be pending
        assert_eq!(bus.hitl().snapshot().pending_ask_count, 1);

        // Answer #1 with choice + comment
        let res1_sub = bus
            .hitl()
            .submit_ask_response(HitlAskSubmission {
                request_id: id1.clone(),
                status: HitlAskStatus::Answered,
                choice: Some("approve".into()),
                values: HashMap::new(),
                comment: Some("Proceed during low traffic".into()),
            })
            .expect("submit 1");
        assert_eq!(res1_sub.choice.as_deref(), Some("approve"));

        let res1 = timeout(Duration::from_secs(2), ask1)
            .await
            .expect("ask1 join")
            .expect("ask1 ok");
        assert_eq!(res1.status, HitlAskStatus::Answered);
        assert_eq!(res1.choice.as_deref(), Some("approve"));
        assert_eq!(res1.comment.as_deref(), Some("Proceed during low traffic"));

        let (db_status, db_res) = store
            .get_hitl_ask_log(&id1)
            .expect("db log")
            .expect("row exists");
        assert_eq!(db_status, "answered");
        assert_eq!(db_res.expect("res").choice.as_deref(), Some("approve"));

        // 2. Timeout cleanly resolves without hanging
        let timeout_req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Fast timeout ask",
            "timeoutSec": 0.08
        }))
        .expect("timeout req");
        let timeout_res = bus.hitl().ask(timeout_req).await.expect("timeout ask");
        assert_eq!(timeout_res.status, HitlAskStatus::Timeout);
        assert_eq!(bus.hitl().snapshot().pending_ask_count, 0);
        let (t_status, _) = store
            .get_hitl_ask_log(&timeout_res.request_id)
            .expect("db timeout")
            .expect("exists");
        assert_eq!(t_status, "timeout");

        // 3. Dropping ask task (client disconnect) removes stale card automatically
        let hitl_drop = bus.hitl().clone();
        let drop_handle = tokio::spawn(async move {
            let req: HitlAskRequest = serde_json::from_value(json!({
                "title": "Will disconnect",
                "timeoutSec": 30
            }))
            .expect("drop req");
            let _ = hitl_drop.ask(req).await;
        });
        for _ in 0..30 {
            if bus.hitl().snapshot().pending_ask_count == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let dropped_id = bus.hitl().snapshot().pending_asks[0].request_id.clone();
        drop_handle.abort();
        let _ = drop_handle.await;
        assert_eq!(bus.hitl().snapshot().pending_ask_count, 0);
        let (c_status, _) = store
            .get_hitl_ask_log(&dropped_id)
            .expect("db cancelled")
            .expect("exists");
        assert_eq!(c_status, "cancelled");

        // 4. ui.present idempotent create/update + dismissal
        let card_v1 = bus
            .hitl()
            .present(HitlPresentRequest {
                card_id: "build-42".into(),
                title: "Building release".into(),
                source_agent: "opencode".into(),
                status: HitlPresentStatus::Running,
                urgency: HitlUrgency::Normal,
                dismissible: false,
                body: json!({ "blocks": [{ "type": "progress", "label": "Compile", "value": 40 }] }),
            })
            .expect("present v1");
        let card_v2 = bus
            .hitl()
            .present(HitlPresentRequest {
                card_id: "build-42".into(),
                title: "Build succeeded".into(),
                source_agent: "opencode".into(),
                status: HitlPresentStatus::Success,
                urgency: HitlUrgency::Normal,
                dismissible: true,
                body: json!({ "blocks": [{ "type": "progress", "label": "Compile", "value": 100 }] }),
            })
            .expect("present v2");
        assert_eq!(card_v2.created_at, card_v1.created_at);
        assert_eq!(bus.hitl().snapshot().ephemeral_cards.len(), 1);
        assert_eq!(
            bus.hitl().snapshot().ephemeral_cards[0].status,
            HitlPresentStatus::Success
        );

        let dismiss_resp = client
            .post(format!(
                "http://{addr}/api/v1/hitl/present/build-42/dismiss"
            ))
            .bearer_auth("hitl-tok")
            .send()
            .await
            .expect("dismiss present");
        assert_eq!(dismiss_resp.status(), reqwest::StatusCode::OK);
        assert!(bus.hitl().snapshot().ephemeral_cards.is_empty());
    }

    #[tokio::test]
    async fn execute_bus_publish_action_merges_payload_and_blocks_reserved_topics() {
        let store = StateStore::open_in_memory().expect("in-memory sqlite");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.kanban-test".into(),
                name: "Kanban Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::HtmlSandbox,
                default_size: WidgetSize { w: 420, h: 280 },
                topics: vec!["kanban.updated".into()],
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![
                    ActionSpec {
                        id: "move_task".into(),
                        label: "Move Task".into(),
                        action_type: "bus_publish".into(),
                        url: String::new(),
                        method: "POST".into(),
                        requires_confirm: false,
                        headers: HashMap::new(),
                        body: Some(json!({ "action": "move_task" })),
                        topic: Some("kanban.updated".into()),
                        ..ActionSpec::default()
                    },
                    ActionSpec {
                        id: "confirm_publish".into(),
                        label: "Confirmed Publish".into(),
                        action_type: "bus_publish".into(),
                        url: String::new(),
                        method: "POST".into(),
                        requires_confirm: true,
                        headers: HashMap::new(),
                        body: Some(json!({ "action": "confirm_publish" })),
                        topic: Some("kanban.updated".into()),
                        ..ActionSpec::default()
                    },
                ],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: String::new(),
            view_html: Some("<div>kanban</div>".into()),
        };
        store.upsert_widget(&pkg, 1000).expect("upsert");

        let res = bus
            .execute_widget_action_with_payload(
                "com.pulsehub.kanban-test",
                "move_task",
                false,
                Some(json!({
                    "taskId": "kb-2",
                    "from": "todo",
                    "to": "doing",
                    "__proto__": { "evil": true }
                })),
            )
            .await
            .expect("bus_publish succeeds");

        assert!(res.ok);
        assert_eq!(res.status, 200);
        assert_eq!(res.response["topic"], "kanban.updated");

        let evt = rx.recv().await.expect("bus event received");
        assert_eq!(evt.topic, "kanban.updated");
        assert_eq!(evt.payload["action"], "move_task");
        assert_eq!(evt.payload["taskId"], "kb-2");
        assert_eq!(evt.payload["to"], "doing");
        assert!(evt.payload.get("__proto__").is_none());

        // requires_confirm=true still requires confirmation
        let unconfirmed = bus
            .execute_widget_action_with_payload(
                "com.pulsehub.kanban-test",
                "confirm_publish",
                false,
                None,
            )
            .await
            .unwrap_err();
        assert!(matches!(
            unconfirmed,
            BusError::ActionConfirmationRequired(_)
        ));

        // Reserved hub.* topic is rejected by package validation on install
        let mut reserved_pkg = pkg;
        reserved_pkg.manifest.id = "com.pulsehub.kanban-evil".into();
        reserved_pkg.manifest.actions[0].topic = Some("hub.widget.updated".into());
        let reserved_err = store.upsert_widget(&reserved_pkg, 1000).unwrap_err();
        assert!(matches!(reserved_err, BusError::WidgetPkg(_)));
    }

    #[tokio::test]
    async fn config_templates_pause_when_required_missing_and_hot_restart_http_poll_on_save() {
        use axum::extract::{Path as AxumPath, Query};

        let request_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let req_counter_clone = request_count.clone();

        let (mock_listener, mock_addr) = bind_local_listener(0).await.expect("bind mock");
        let mock_app = Router::new().route(
            "/repos/{owner}/{name}",
            get(
                move |AxumPath((owner, name)): AxumPath<(String, String)>,
                      Query(q): Query<HashMap<String, String>>,
                      headers: axum::http::HeaderMap| async move {
                    req_counter_clone.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let env_hdr = headers
                        .get("x-env")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    let probe_hdr = headers
                        .get("x-probe")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    Json(json!({
                        "repo": format!("{owner}/{name}"),
                        "envQuery": q.get("env").cloned().unwrap_or_default(),
                        "envHeader": env_hdr,
                        "probeHeader": probe_hdr,
                        "authed": auth == "Bearer tok-alpha-123"
                    }))
                },
            ),
        );
        tokio::spawn(async move {
            let _ = axum::serve(mock_listener, mock_app).await;
        });

        let store = StateStore::open_in_memory().expect("store");
        let secrets = Arc::new(MemorySecretResolver::default());
        secrets.set("admin_tok", "MUST_NOT_LEAK");
        secrets.set("repo_tok", "tok-alpha-123");
        let proxy = NetworkProxy::new(secrets).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.tpl-http".into(),
                name: "Templated HTTP".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 320, h: 180 },
                topics: vec!["dev.tpl".into()],
                sources: vec![DataSourceSpec {
                    id: "repo-poll".into(),
                    source_type: "http_poll".into(),
                    url: format!(
                        "http://{mock_addr}/repos/{{{{config:repoSlug}}}}?env={{{{config:env}}}}"
                    ),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Template("{{config:pollSec}}".into()),
                    topic: "dev.tpl".into(),
                    headers: HashMap::from([
                        ("Authorization".into(), "Bearer {{config:apiToken}}".into()),
                        ("X-Env".into(), "{{config:env}}".into()),
                        ("X-Probe".into(), "{{config:probeText}}".into()),
                    ]),
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions {
                    network: vec![mock_addr.to_string()],
                    commands: vec![],
                },
                config_schema: json!({
                    "type": "object",
                    "required": ["repoSlug", "apiToken"],
                    "properties": {
                        "repoSlug": { "type": "string" },
                        "apiToken": { "type": "string", "format": "secret" },
                        "env": { "type": "string", "enum": ["prod", "staging"], "default": "prod" },
                        "pollSec": { "type": "integer", "default": 1, "minimum": 1, "maximum": 60 },
                        "probeText": { "type": "string", "default": "ok" }
                    }
                }),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.store()
            .upsert_widget(&pkg, EventBus::now_ms())
            .expect("upsert widget");

        // 1. Missing required config -> schedule_widget_sources succeeds and keeps source paused
        bus.schedule_widget_sources(&pkg)
            .expect("paused setup state schedules cleanly");
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(
            request_count.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "source must NOT poll while required config fields are missing"
        );

        // 2. Saving invalid/missing secret or missing required field is rejected
        assert!(bus
            .update_widget_config(
                &pkg.manifest.id,
                json!({ "repoSlug": "acme/alpha", "apiToken": "nonexistent_secret" })
            )
            .is_err());

        // 3. Save valid config including a literal "{{secret:admin_tok}}" inside probeText
        //    to verify single-pass expansion does NOT decrypt admin_tok!
        bus.update_widget_config(
            &pkg.manifest.id,
            json!({
                "repoSlug": "acme/alpha",
                "apiToken": "repo_tok",
                "env": "prod",
                "pollSec": 1,
                "probeText": "{{secret:admin_tok}}"
            }),
        )
        .expect("update config activates source");

        let evt1 = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("first poll timeout")
            .expect("first poll event");
        assert_eq!(evt1.topic, "dev.tpl");
        assert_eq!(evt1.payload["repo"], "acme/alpha");
        assert_eq!(evt1.payload["envQuery"], "prod");
        assert_eq!(evt1.payload["envHeader"], "prod");
        assert_eq!(evt1.payload["authed"], true);
        assert_eq!(evt1.payload["probeHeader"], "{{secret:admin_tok}}");

        // 4. Update config -> hot-restarts scheduler immediately to new repoSlug & env
        bus.update_widget_config(
            &pkg.manifest.id,
            json!({
                "repoSlug": "acme/beta",
                "apiToken": "repo_tok",
                "env": "staging",
                "pollSec": 1,
                "probeText": "clean"
            }),
        )
        .expect("hot restart with updated config");

        let mut saw_beta = false;
        for _ in 0..5 {
            if let Ok(Ok(evt)) = timeout(Duration::from_secs(2), rx.recv()).await {
                if evt.payload["repo"] == "acme/beta" && evt.payload["envQuery"] == "staging" {
                    saw_beta = true;
                    break;
                }
            }
        }
        assert!(
            saw_beta,
            "expected hot-restarted http_poll event for acme/beta"
        );
        bus.stop_widget_sources(&pkg.manifest.id);
    }

    #[tokio::test]
    async fn local_command_config_templating_and_hot_restart_switches_repo_path() {
        let base_dir = std::env::temp_dir().join(format!(
            "pulse-hub-cmd-tpl-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let repo_a = base_dir.join("repo-a");
        let repo_b = base_dir.join("repo-b");
        std::fs::create_dir_all(&repo_a).expect("mkdir repo-a");
        std::fs::create_dir_all(&repo_b).expect("mkdir repo-b");

        for (dir, branch) in [(&repo_a, "alpha-branch"), (&repo_b, "beta-branch")] {
            let status = std::process::Command::new("git")
                .args(["init", "-b", branch])
                .current_dir(dir)
                .status()
                .expect("git init");
            assert!(status.success(), "git init failed in {}", dir.display());
        }

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let mut rx = bus.subscribe();

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.git-tpl".into(),
                name: "Git Template Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 320, h: 200 },
                topics: vec!["dev.git.tpl".into()],
                sources: vec![DataSourceSpec {
                    id: "git-status".into(),
                    source_type: "local_command".into(),
                    url: String::new(),
                    method: "GET".into(),
                    interval_sec: IntervalSpec::Template("{{config:pollSec}}".into()),
                    topic: "dev.git.tpl".into(),
                    command: Some("git".into()),
                    args: vec![
                        "-C".into(),
                        "{{config:repoPath}}".into(),
                        "status".into(),
                        "--porcelain=v1".into(),
                        "--branch".into(),
                    ],
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions {
                    network: vec![],
                    commands: vec!["git".into()],
                },
                config_schema: json!({
                    "type": "object",
                    "required": ["repoPath"],
                    "properties": {
                        "repoPath": { "type": "string" },
                        "pollSec": { "type": "integer", "default": 1, "minimum": 1, "maximum": 60 }
                    }
                }),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.store()
            .upsert_widget(&pkg, EventBus::now_ms())
            .expect("upsert");
        bus.schedule_widget_sources(&pkg)
            .expect("paused while repoPath missing");
        assert!(
            timeout(Duration::from_millis(120), rx.recv())
                .await
                .is_err(),
            "local_command must not run before required repoPath is configured"
        );

        bus.update_widget_config(
            &pkg.manifest.id,
            json!({
                "repoPath": repo_a.to_string_lossy().to_string(),
                "pollSec": 1
            }),
        )
        .expect("activate repo-a");

        let evt_a = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("repo-a timeout")
            .expect("repo-a evt");
        assert_eq!(evt_a.payload["exitCode"], 0);
        assert!(
            evt_a.payload["stdout"]
                .as_str()
                .unwrap_or_default()
                .contains("alpha-branch"),
            "expected alpha-branch in stdout: {:?}",
            evt_a.payload
        );

        bus.update_widget_config(
            &pkg.manifest.id,
            json!({
                "repoPath": repo_b.to_string_lossy().to_string(),
                "pollSec": 1
            }),
        )
        .expect("hot restart repo-b");

        let mut saw_b = false;
        for _ in 0..5 {
            if let Ok(Ok(evt)) = timeout(Duration::from_secs(3), rx.recv()).await {
                if evt.payload["stdout"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("beta-branch")
                {
                    saw_b = true;
                    break;
                }
            }
        }
        assert!(
            saw_b,
            "expected hot-restarted local_command event for beta-branch"
        );

        bus.stop_widget_sources(&pkg.manifest.id);
        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[tokio::test]
    async fn agent_monitor_source_schedules_and_merges_http_push_hooks_immediately() {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        bus.set_agent_probe_roots_for_test(Some(ProbeRoots::empty()));
        let mut rx = bus.subscribe();

        let state = BusServerState {
            bus: bus.clone(),
            bearer_token: "agent-hook-token".into(),
        };
        let (listener, addr) = bind_local_listener(0).await.expect("bind");
        let app = build_bus_router(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.agent-monitor-test".into(),
                name: "Agent Monitor Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 420, h: 420 },
                topics: vec![AGENT_STATUS_DEFAULT_TOPIC.into(), AGENT_PUSH_TOPIC.into()],
                sources: vec![DataSourceSpec {
                    id: "agents".into(),
                    source_type: "agent_monitor".into(),
                    interval_ms: Some(15_000),
                    topic: AGENT_STATUS_DEFAULT_TOPIC.into(),
                    engines: vec![
                        "claude".into(),
                        "codex".into(),
                        "agy".into(),
                        "opencode".into(),
                    ],
                    stale_ttl_sec: Some(120),
                    priority: Some("high".into()),
                    ..DataSourceSpec::default()
                }],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.schedule_widget_sources(&pkg)
            .expect("schedule agent_monitor");

        let first = loop {
            let evt = timeout(Duration::from_secs(3), rx.recv())
                .await
                .expect("initial snapshot timeout")
                .expect("recv");
            if evt.topic == AGENT_STATUS_DEFAULT_TOPIC {
                break evt;
            }
        };
        assert_eq!(first.payload["totalRunning"], 0);
        assert_eq!(first.payload["totalWaiting"], 0);

        // Push a waiting event via real HTTP endpoint -> must immediately trigger new snapshot (< 2s despite 15s poll interval)
        let client = reqwest::Client::new();
        let push_resp = client
            .post(format!("http://{addr}/api/v1/push/{AGENT_PUSH_TOPIC}"))
            .bearer_auth("agent-hook-token")
            .json(&json!({
                "engine": "claude",
                "sessionId": "hook-1",
                "status": "waiting",
                "label": "Approve Bash tool"
            }))
            .send()
            .await
            .expect("push request");
        assert_eq!(push_resp.status(), reqwest::StatusCode::OK);

        let updated = loop {
            let evt = timeout(Duration::from_secs(2), rx.recv())
                .await
                .expect("instant hook refresh timeout")
                .expect("recv");
            if evt.topic == AGENT_STATUS_DEFAULT_TOPIC && evt.payload["totalWaiting"] == 1 {
                break evt;
            }
        };
        assert_eq!(updated.payload["waitingItems"][0]["engine"], "claude");
        assert_eq!(
            updated.payload["waitingItems"][0]["label"],
            "Approve Bash tool"
        );

        bus.stop_widget_sources(&pkg.manifest.id);
    }

    #[test]
    fn ai_action_backfill_persists_state_path_and_publishes_result_topic() {
        let store = StateStore::open_in_memory().expect("store");
        let secrets = Arc::new(MemorySecretResolver::default());
        let proxy = NetworkProxy::new(secrets).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let mut rx = bus.subscribe();

        let action: ActionSpec = serde_json::from_value(json!({
            "id": "summarize",
            "label": "总结改动 / 起草 Commit",
            "kind": "ai_prompt",
            "promptTemplate": "Summarize {{cwd}}",
            "resultTopic": "dev.git.summary",
            "resultTarget": "state.aiSummary"
        }))
        .expect("parse ai_prompt action");

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.ai-backfill-test".into(),
                name: "AI Backfill Test".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 320, h: 200 },
                topics: vec!["dev.git.summary".into()],
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![action.clone()],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        store.upsert_widget(&pkg, 1000).expect("upsert");

        let outcome = bus
            .apply_widget_ai_action_result(
                &pkg.manifest.id,
                &action,
                "/tmp/demo-repo",
                "feat(ui): add one-click AI actions",
                None,
                Some(json!({ "title": "demo-repo" })),
                false,
                false,
            )
            .expect("apply backfill");

        let state = outcome.backfilled_state.expect("state persisted");
        assert_eq!(state["title"], "demo-repo");
        assert_eq!(state["aiSummary"], "feat(ui): add one-click AI actions");
        assert_eq!(state["aiActionMeta"]["actionId"], "summarize");
        assert_eq!(state["aiActionMeta"]["cwd"], "/tmp/demo-repo");

        let saved = store
            .get_widget_state(&pkg.manifest.id)
            .expect("db")
            .expect("saved state");
        assert_eq!(
            saved.state["aiSummary"],
            "feat(ui): add one-click AI actions"
        );

        let evt = rx.try_recv().expect("resultTopic published");
        assert_eq!(evt.topic, "dev.git.summary");
        assert_eq!(evt.payload["cwd"], "/tmp/demo-repo");
        assert_eq!(evt.payload["text"], "feat(ui): add one-click AI actions");
    }

    #[tokio::test]
    async fn widget_context_permissions_and_ws_context_bridge_roundtrip() {
        use futures_util::{SinkExt, StreamExt};
        use serde_json::Value;
        use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};

        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);

        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.ws-context".into(),
                name: "WS Context".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 300, h: 160 },
                topics: vec!["notes.updated".into()],
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: Some("export function onEvent(e, s) { return s; } export function toContext(s) { return { sum: s.n }; }".into()),
            view_js: "export default function render() { return {}; }".into(),
            view_html: None,
        };
        bus.store()
            .upsert_widget(&pkg, EventBus::now_ms())
            .expect("seed widget");

        // Sharing permissions default true and persist overrides over manifest metadata.
        assert!(bus.is_widget_ai_readable(&pkg).expect("default true"));
        assert!(!bus
            .set_widget_ai_readable(&pkg.manifest.id, false)
            .expect("disable sharing"));
        assert!(!bus.is_widget_ai_readable(&pkg).expect("disabled"));

        let mut pkg_manifest_false = pkg.clone();
        pkg_manifest_false.manifest.allow_ai_read = false;
        assert!(bus
            .set_widget_ai_readable(&pkg.manifest.id, true)
            .expect("enable sharing"));
        assert!(bus
            .is_widget_ai_readable(&pkg_manifest_false)
            .expect("explicit toggle overrides manifest"),);

        let disconnected = bus
            .evaluate_context_in_frontend(
                &pkg.manifest.id,
                pkg.logic_js.as_deref().unwrap_or(""),
                json!({ "n": 42 }),
                json!({}),
                Duration::from_millis(300),
            )
            .await;
        assert!(!disconnected.ok);

        let (listener, addr) = bind_local_listener(0).await.expect("bind");
        let app = build_bus_router(BusServerState {
            bus: bus.clone(),
            bearer_token: "ctx-tok".into(),
        });
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let req = tokio_tungstenite::tungstenite::http::Request::builder()
            .uri(format!("ws://{addr}/api/v1/ws"))
            .header("Authorization", "Bearer ctx-tok")
            .header(
                "Sec-WebSocket-Key",
                tokio_tungstenite::tungstenite::handshake::client::generate_key(),
            )
            .header("Sec-WebSocket-Version", "13")
            .header("Host", addr.to_string())
            .header("Connection", "Upgrade")
            .header("Upgrade", "websocket")
            .body(())
            .expect("ws req");
        let (mut ws_stream, _) = connect_async(req).await.expect("connect ws");

        for _ in 0..40 {
            if bus.context_broker().connected_client_count() > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(bus.context_broker().connected_client_count(), 1);

        let bus_eval = bus.clone();
        let logic_src = pkg.logic_js.clone().unwrap_or_default();
        let eval_task = tokio::spawn(async move {
            bus_eval
                .evaluate_context_in_frontend(
                    "com.pulsehub.ws-context",
                    &logic_src,
                    json!({ "n": 99 }),
                    json!({ "title": "demo" }),
                    Duration::from_secs(2),
                )
                .await
        });

        let received = timeout(Duration::from_secs(2), async {
            while let Some(Ok(WsMsg::Text(txt))) = ws_stream.next().await {
                if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                    if val.get("type").and_then(Value::as_str) == Some("widget.context.request") {
                        return val;
                    }
                }
            }
            panic!("missing widget.context.request");
        })
        .await
        .expect("context request wait");

        let req_id = received["requestId"]
            .as_str()
            .expect("requestId")
            .to_string();
        assert_eq!(received["state"]["n"], 99);
        assert_eq!(received["config"]["title"], "demo");

        let reply = json!({
            "type": "widget.context.result",
            "requestId": req_id,
            "result": {
                "ok": true,
                "hasToContext": true,
                "context": { "sum": 99 },
                "durationMs": 0.4,
            }
        });
        ws_stream
            .send(WsMsg::Text(reply.to_string().into()))
            .await
            .expect("send context result");

        let eval_res = eval_task.await.expect("join");
        assert!(eval_res.ok);
        assert!(eval_res.has_to_context);
        assert_eq!(eval_res.context, Some(json!({ "sum": 99 })));

        assert!(bus
            .store()
            .delete_widget(&pkg.manifest.id)
            .expect("delete widget"));
        assert_eq!(
            bus.store()
                .get_widget_ai_readable(&pkg.manifest.id)
                .expect("permission row deleted"),
            None
        );
    }
}
