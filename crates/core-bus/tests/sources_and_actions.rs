use axum::routing::get;
use axum::{Json, Router};
use core_bus::*;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use widget_pkg::{
    ActionSpec, DataSourceSpec, IntervalSpec, RendererKind, WidgetManifest, WidgetPackage,
    WidgetPermissions, WidgetSize,
};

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
            artifact: None,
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
            artifact: None,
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
            artifact: None,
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
            artifact: None,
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
            artifact: None,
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
            artifact: None,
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

#[cfg(unix)]
#[tokio::test]
async fn local_command_resolves_binary_under_restricted_path_and_enriches_child_path() {
    use std::ffi::OsString;
    use std::os::unix::fs::PermissionsExt;

    let base_dir = std::env::temp_dir().join(format!(
        "pulse-hub-issue135-path-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let fake_homebrew_bin = base_dir.join("opt-homebrew-bin");
    std::fs::create_dir_all(&fake_homebrew_bin).expect("mkdir fake homebrew bin");

    let helper_bin = fake_homebrew_bin.join("fake-helper");
    std::fs::write(&helper_bin, "#!/bin/sh\nprintf 'helper-ok'\n").expect("write helper");
    std::fs::set_permissions(&helper_bin, std::fs::Permissions::from_mode(0o755))
        .expect("chmod helper");

    let fake_gh = fake_homebrew_bin.join("fake-gh");
    std::fs::write(
        &fake_gh,
        "#!/bin/sh\nhelper_out=$(fake-helper)\nprintf '{\"ok\":true,\"helper\":\"%s\",\"childPath\":\"%s\"}' \"$helper_out\" \"$PATH\"\n",
    )
    .expect("write fake-gh");
    std::fs::set_permissions(&fake_gh, std::fs::Permissions::from_mode(0o755))
        .expect("chmod fake-gh");

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    // Simulate a macOS Finder/Dock .app launch whose inherited PATH only contains /usr/bin:/bin
    bus.set_local_command_env_for_test(Some(LocalCommandEnv::custom(
        Some(OsString::from("/usr/bin:/bin")),
        None,
        vec![fake_homebrew_bin.clone()],
        None,
    )));
    let mut rx = bus.subscribe();

    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.issue135-gh".into(),
            name: "Restricted PATH CLI".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["dev.gh.issues".into()],
            sources: vec![DataSourceSpec {
                id: "gh-cli".into(),
                source_type: "local_command".into(),
                interval_sec: IntervalSpec::Seconds(5),
                topic: "dev.gh.issues".into(),
                command: Some("fake-gh".into()),
                args: vec![],
                timeout_sec: Some(10),
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
            permissions: WidgetPermissions {
                network: vec![],
                commands: vec!["fake-gh".into()],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };

    bus.schedule_widget_sources(&pkg)
        .expect("schedule local_command");

    let evt = timeout(Duration::from_secs(3), rx.recv())
        .await
        .expect("restricted PATH command timeout")
        .expect("recv event");
    assert_eq!(evt.topic, "dev.gh.issues");
    assert_eq!(evt.payload["ok"], true);
    assert_eq!(evt.payload["helper"], "helper-ok");
    let child_path = evt.payload["childPath"].as_str().unwrap_or_default();
    assert!(
        child_path.contains(&fake_homebrew_bin.to_string_lossy().to_string()),
        "expected child PATH to contain enriched bin dir, got: {child_path}"
    );

    bus.stop_widget_sources(&pkg.manifest.id);
    let _ = std::fs::remove_dir_all(&base_dir);
}

#[tokio::test]
async fn local_command_enforces_permissions_and_publishes_structured_errors_on_not_found() {
    use std::ffi::OsString;

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    bus.set_local_command_env_for_test(Some(LocalCommandEnv::custom(
        Some(OsString::from("/usr/bin:/bin")),
        None,
        vec![],
        None,
    )));
    let mut rx = bus.subscribe();

    let make_pkg = |id: &str, cmd: &str, allowed: Vec<String>| WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: "Local Cmd Security".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["dev.cmd.err".into()],
            sources: vec![DataSourceSpec {
                id: "cli".into(),
                source_type: "local_command".into(),
                interval_sec: IntervalSpec::Seconds(5),
                topic: "dev.cmd.err".into(),
                command: Some(cmd.into()),
                args: vec![],
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
            permissions: WidgetPermissions {
                network: vec![],
                commands: allowed,
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };

    // 1. Command not in permissions.commands is rejected
    let unwhitelisted = make_pkg("com.pulsehub.cmd-denied", "gh", vec![]);
    assert!(matches!(
        bus.schedule_widget_sources(&unwhitelisted),
        Err(BusError::WidgetPkg(
            widget_pkg::WidgetPkgError::CommandPermissionDenied(_)
        ))
    ));

    // 2. Forbidden raw shell interpreter is rejected even if listed in permissions.commands
    let forbidden_shell = make_pkg("com.pulsehub.cmd-shell", "sh", vec!["sh".into()]);
    assert!(matches!(
        bus.schedule_widget_sources(&forbidden_shell),
        Err(BusError::WidgetPkg(
            widget_pkg::WidgetPkgError::ShellCommandForbidden(_)
        ))
    ));

    // 3. Whitelisted missing command publishes structured error event (no silent failure)
    let missing_cmd = "nonexistent-pulse-hub-cli-135";
    let missing_pkg = make_pkg(
        "com.pulsehub.cmd-missing",
        missing_cmd,
        vec![missing_cmd.into()],
    );
    bus.schedule_widget_sources(&missing_pkg)
        .expect("schedule missing cli");

    let evt = timeout(Duration::from_secs(3), rx.recv())
        .await
        .expect("missing command error event timeout")
        .expect("recv error event");
    assert_eq!(evt.topic, "dev.cmd.err");
    assert_eq!(evt.payload["status"], "error");
    assert_eq!(evt.payload["exitCode"], -1);
    assert_eq!(evt.payload["timedOut"], false);
    assert_eq!(evt.payload["errorKind"], "not_found");
    assert_eq!(evt.payload["command"], missing_cmd);
    assert_eq!(evt.payload["stdout"], "");
    assert!(
        evt.payload["error"]
            .as_str()
            .unwrap_or_default()
            .contains(missing_cmd),
        "expected error message to mention command name: {:?}",
        evt.payload
    );

    bus.stop_widget_sources(&missing_pkg.manifest.id);
}

#[cfg(unix)]
#[tokio::test]
async fn local_command_publishes_structured_error_on_timeout_symlink_shell_and_redacts_stderr() {
    use std::ffi::OsString;
    use std::os::unix::fs::PermissionsExt;

    let base_dir = std::env::temp_dir().join(format!(
        "pulse-hub-issue135-err-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let bin_dir = base_dir.join("bin");
    std::fs::create_dir_all(&bin_dir).expect("mkdir bin");

    // Slow command to trigger deterministic timeout
    let slow_bin = bin_dir.join("slow-cli");
    std::fs::write(&slow_bin, "#!/bin/sh\nsleep 5\n").expect("write slow-cli");
    std::fs::set_permissions(&slow_bin, std::fs::Permissions::from_mode(0o755))
        .expect("chmod slow-cli");

    // Failing command emitting a token on stderr to verify secret redaction
    let failing_bin = bin_dir.join("fail-cli");
    std::fs::write(
        &failing_bin,
        "#!/bin/sh\necho 'auth failed for token ghp_secretToken1234567890' >&2\nexit 2\n",
    )
    .expect("write fail-cli");
    std::fs::set_permissions(&failing_bin, std::fs::Permissions::from_mode(0o755))
        .expect("chmod fail-cli");

    // Symlink pointing directly to /bin/sh to verify symlink-to-shell defense
    let sneaky_link = bin_dir.join("sneaky-cli");
    std::os::unix::fs::symlink("/bin/sh", &sneaky_link).expect("symlink /bin/sh");

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    bus.set_local_command_env_for_test(Some(LocalCommandEnv::custom(
        Some(OsString::from("/usr/bin:/bin")),
        None,
        vec![bin_dir.clone()],
        None,
    )));
    bus.set_local_command_timeout_for_test(Some(Duration::from_millis(200)));
    let mut rx = bus.subscribe();

    let make_pkg = |id: &str, topic: &str, cmd: &str| WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec![topic.into()],
            sources: vec![DataSourceSpec {
                id: "cli".into(),
                source_type: "local_command".into(),
                interval_sec: IntervalSpec::Seconds(5),
                topic: topic.into(),
                command: Some(cmd.into()),
                args: vec![],
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
            permissions: WidgetPermissions {
                network: vec![],
                commands: vec![cmd.into()],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };

    // 1. Timeout event
    let slow_pkg = make_pkg("com.pulsehub.slow-cli", "dev.cmd.timeout", "slow-cli");
    bus.schedule_widget_sources(&slow_pkg)
        .expect("schedule slow-cli");
    let timeout_evt = loop {
        let evt = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("timeout event wait")
            .expect("recv");
        if evt.topic == "dev.cmd.timeout" {
            break evt;
        }
    };
    assert_eq!(timeout_evt.payload["status"], "error");
    assert_eq!(timeout_evt.payload["exitCode"], -1);
    assert_eq!(timeout_evt.payload["timedOut"], true);
    assert_eq!(timeout_evt.payload["errorKind"], "timeout");
    assert_eq!(timeout_evt.payload["command"], "slow-cli");
    assert!(timeout_evt.payload["error"]
        .as_str()
        .unwrap_or_default()
        .contains("timed out"));
    bus.stop_widget_sources(&slow_pkg.manifest.id);

    // 2. Non-zero exit code with stderr redaction
    bus.set_local_command_timeout_for_test(Some(Duration::from_secs(5)));
    let fail_pkg = make_pkg("com.pulsehub.fail-cli", "dev.cmd.fail", "fail-cli");
    bus.schedule_widget_sources(&fail_pkg)
        .expect("schedule fail-cli");
    let fail_evt = loop {
        let evt = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("fail event wait")
            .expect("recv");
        if evt.topic == "dev.cmd.fail" {
            break evt;
        }
    };
    assert_eq!(fail_evt.payload["status"], "error");
    assert_eq!(fail_evt.payload["exitCode"], 2);
    assert_eq!(fail_evt.payload["timedOut"], false);
    let err_text = fail_evt.payload["error"].as_str().unwrap_or_default();
    assert!(
        err_text.contains("[REDACTED]") && !err_text.contains("ghp_secretToken1234567890"),
        "expected stderr secret to be redacted, got: {err_text}"
    );
    bus.stop_widget_sources(&fail_pkg.manifest.id);

    // 3. Symlink resolving to forbidden shell is blocked with structured permission_denied error
    let sneaky_pkg = make_pkg("com.pulsehub.sneaky-cli", "dev.cmd.sneaky", "sneaky-cli");
    bus.schedule_widget_sources(&sneaky_pkg)
        .expect("schedule sneaky-cli");
    let sneaky_evt = loop {
        let evt = timeout(Duration::from_secs(3), rx.recv())
            .await
            .expect("sneaky event wait")
            .expect("recv");
        if evt.topic == "dev.cmd.sneaky" {
            break evt;
        }
    };
    assert_eq!(sneaky_evt.payload["status"], "error");
    assert_eq!(sneaky_evt.payload["errorKind"], "permission_denied");
    assert_eq!(sneaky_evt.payload["exitCode"], -1);
    assert_eq!(sneaky_evt.payload["timedOut"], false);
    bus.stop_widget_sources(&sneaky_pkg.manifest.id);

    let _ = std::fs::remove_dir_all(&base_dir);
}
