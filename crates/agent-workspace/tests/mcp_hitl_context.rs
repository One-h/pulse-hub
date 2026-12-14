mod common;

use agent_workspace::*;
use async_trait::async_trait;
use common::{
    make_context_test_widget, test_mcp_server, test_mcp_server_with_store, test_services,
};
use core_bus::{EncryptedSqliteSecretResolver, EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::bus::SandboxContextResult;
use hub_contracts::canvas::CanvasLayoutItem;
use hub_contracts::desktop::DesktopSettings;
use hub_contracts::hitl::{HitlAskStatus, HitlAskSubmission, HitlPresentStatus};
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use widget_pkg::RendererKind;

#[tokio::test]
async fn mcp_exposes_ui_ask_and_ui_present_and_handles_concurrent_timeout_dismiss_and_upsert() {
    let (mcp, _bus) = test_mcp_server();
    let hitl = mcp.hitl().clone();

    // 1. tools/list exposes ui_ask and ui_present schemas
    let tools_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(tools_resp.error.is_none());
    let tools = tools_resp.result.expect("tools")["tools"]
        .as_array()
        .expect("arr")
        .clone();
    let ask_tool = tools
        .iter()
        .find(|t| t["name"] == "ui_ask")
        .expect("ui_ask schema");
    let present_tool = tools
        .iter()
        .find(|t| t["name"] == "ui_present")
        .expect("ui_present schema");
    assert!(ask_tool["inputSchema"]["properties"]["response"].is_object());
    assert!(present_tool["inputSchema"]["properties"]["cardId"].is_object());

    // 2. Concurrent ui_ask calls (choice + form) resolve independently
    let mcp_a = mcp.clone();
    let ask_a = tokio::spawn(async move {
        mcp_a
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(101)),
                method: "tools/call".into(),
                params: json!({
                    "name": "ui_ask",
                    "arguments": {
                        "title": "Confirm production replica change",
                        "sourceAgent": "codex",
                        "urgency": "attention",
                        "timeoutSec": 15,
                        "body": { "blocks": [{ "type": "markdown", "content": "Promote **replica-2**?" }] },
                        "response": {
                            "kind": "choice",
                            "options": [
                                { "id": "approve", "label": "Approve", "tone": "primary" },
                                { "id": "reject", "label": "Cancel", "tone": "danger" }
                            ],
                            "allowComment": true
                        }
                    }
                }),
            })
            .await
    });

    let mcp_b = mcp.clone();
    let ask_b = tokio::spawn(async move {
        mcp_b
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(102)),
                method: "tools/call".into(),
                params: json!({
                    "name": "ui_ask",
                    "arguments": {
                        "title": "Rollback parameters",
                        "sourceAgent": "claude-code",
                        "urgency": "normal",
                        "timeoutSec": 15,
                        "response": {
                            "kind": "form",
                            "fields": [
                                { "id": "target", "label": "Target", "type": "select", "required": true, "options": ["canary", "all"] },
                                { "id": "notify", "label": "Notify Slack", "type": "boolean", "defaultValue": true }
                            ]
                        }
                    }
                }),
            })
            .await
    });

    for _ in 0..40 {
        if hitl.snapshot().pending_ask_count == 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let snap = hitl.snapshot();
    assert_eq!(snap.pending_ask_count, 2);
    let codex_id = snap
        .pending_asks
        .iter()
        .find(|c| c.source_agent == "codex")
        .expect("codex card")
        .request_id
        .clone();
    let claude_id = snap
        .pending_asks
        .iter()
        .find(|c| c.source_agent == "claude-code")
        .expect("claude card")
        .request_id
        .clone();

    // Dismiss claude card, answer codex card
    hitl.submit_ask_response(HitlAskSubmission {
        request_id: claude_id,
        status: HitlAskStatus::Dismissed,
        choice: None,
        values: std::collections::HashMap::new(),
        comment: None,
    })
    .expect("dismiss claude");
    let resp_b = ask_b.await.expect("join b");
    let sc_b = &resp_b.result.expect("res b")["structuredContent"];
    assert_eq!(sc_b["status"], "dismissed");

    hitl.submit_ask_response(HitlAskSubmission {
        request_id: codex_id,
        status: HitlAskStatus::Answered,
        choice: Some("approve".into()),
        values: std::collections::HashMap::new(),
        comment: Some("Approved after dry run".into()),
    })
    .expect("answer codex");
    let resp_a = ask_a.await.expect("join a");
    let sc_a = &resp_a.result.expect("res a")["structuredContent"];
    assert_eq!(sc_a["status"], "answered");
    assert_eq!(sc_a["choice"], "approve");
    assert_eq!(sc_a["comment"], "Approved after dry run");

    // 3. Timeout returns status='timeout' cleanly without hanging
    let timeout_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(103)),
            method: "tools/call".into(),
            params: json!({
                "name": "ui_ask",
                "arguments": {
                    "title": "Ephemeral timeout test",
                    "timeoutSec": 0.08
                }
            }),
        })
        .await;
    assert!(timeout_resp.error.is_none());
    assert_eq!(
        timeout_resp.result.expect("timeout res")["structuredContent"]["status"],
        "timeout"
    );

    // 4. ui_present idempotent create/update & dismissal
    let p1 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(104)),
            method: "tools/call".into(),
            params: json!({
                "name": "ui_present",
                "arguments": {
                    "cardId": "ci-pipeline-88",
                    "title": "Running Cargo Workspace Suite",
                    "sourceAgent": "agy",
                    "status": "running",
                    "dismissible": false,
                    "body": { "blocks": [{ "type": "progress", "label": "Crates", "value": 50 }] }
                }
            }),
        })
        .await;
    assert!(p1.error.is_none());
    let p2 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(105)),
            method: "tools/call".into(),
            params: json!({
                "name": "ui_present",
                "arguments": {
                    "cardId": "ci-pipeline-88",
                    "title": "Cargo Suite Passed",
                    "sourceAgent": "agy",
                    "status": "success",
                    "dismissible": true,
                    "body": { "blocks": [{ "type": "progress", "label": "Crates", "value": 100 }] }
                }
            }),
        })
        .await;
    assert!(p2.error.is_none());
    let cards = hitl.snapshot().ephemeral_cards;
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].status, HitlPresentStatus::Success);
    assert!(hitl.dismiss_present("ci-pipeline-88").expect("dismiss"));
    assert!(hitl.snapshot().ephemeral_cards.is_empty());
}

#[tokio::test]
async fn mcp_http_client_disconnect_removes_stale_ui_ask_card_from_tray() {
    use tokio::io::AsyncWriteExt;

    let (store, mcp, _bus) = test_mcp_server_with_store();
    let hitl = mcp.hitl().clone();
    let (listener, addr) = core_bus::bind_local_listener(0).await.expect("bind mcp");
    let app = build_mcp_router(mcp);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let payload = json!({
        "jsonrpc": "2.0",
        "id": 999,
        "method": "tools/call",
        "params": {
            "name": "ui_ask",
            "arguments": {
                "title": "Stale disconnected prompt",
                "sourceAgent": "opencode",
                "timeoutSec": 60
            }
        }
    })
    .to_string();

    let mut stream = tokio::net::TcpStream::connect(addr)
        .await
        .expect("connect tcp");
    let req = format!(
        "POST /mcp HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer mcp-tok\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).await.expect("write req");
    stream.flush().await.expect("flush req");

    // Wait until card registers in coordinator
    for _ in 0..50 {
        if hitl.snapshot().pending_ask_count == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(hitl.snapshot().pending_ask_count, 1);
    let request_id = hitl.snapshot().pending_asks[0].request_id.clone();

    // Simulate abrupt MCP client disconnect by dropping TCP socket before response
    drop(stream);

    for _ in 0..100 {
        if hitl.snapshot().pending_ask_count == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    assert_eq!(
        hitl.snapshot().pending_ask_count,
        0,
        "stale card should be cleanly cancelled when HTTP client disconnects"
    );
    let (status, _) = store
        .get_hitl_ask_log(&request_id)
        .expect("db")
        .expect("row");
    assert_eq!(status, "cancelled");
}

type ContextStubHandler = Arc<dyn Fn(&str, &Value, &Value) -> SandboxContextResult + Send + Sync>;

struct StubContextEvaluator {
    calls: Mutex<Vec<(String, Value, Value)>>,
    handler: ContextStubHandler,
}

#[async_trait]
impl ContextEvaluator for StubContextEvaluator {
    async fn evaluate_context(
        &self,
        _bus: &EventBus,
        widget_id: &str,
        _logic_js: &str,
        state: Value,
        config: Value,
        _timeout: Duration,
    ) -> SandboxContextResult {
        self.calls.lock().expect("lock").push((
            widget_id.to_string(),
            state.clone(),
            config.clone(),
        ));
        (self.handler)(widget_id, &state, &config)
    }
}

#[tokio::test]
async fn mcp_canvas_context_summary_defaults_to_active_canvas_respects_sharing_and_avoids_truncation(
) {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    // Create secondary canvas and mark it active in desktop settings.
    store
        .create_canvas("work-canvas", "Work Canvas")
        .expect("create work canvas");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "work-canvas".into(),
                ..DesktopSettings::default()
            },
            EventBus::now_ms(),
        )
        .expect("save settings");

    // 1. Legacy card without toContext and state > 4KB (must NOT truncate).
    let big_note = "A".repeat(9_000);
    let legacy_pkg = make_context_test_widget(
        "com.test.legacy-note",
        "Legacy Large Note",
        RendererKind::HtmlSandbox,
        vec!["notes.updated"],
        json!({}),
        Some("export function onEvent(e, s) { return s; }"),
        true,
    );
    store
        .upsert_widget(&legacy_pkg, 1_000)
        .expect("upsert legacy");
    store
        .save_widget_state("com.test.legacy-note", &json!({ "body": big_note }), 2_000)
        .expect("save large state");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "work-canvas".into(),
            widget_id: "com.test.legacy-note".into(),
            x: 40.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout legacy");

    // 2. Card with custom toContext hook on work-canvas.
    let custom_pkg = make_context_test_widget(
        "com.test.custom-board",
        "Custom Board",
        RendererKind::HtmlSandbox,
        vec!["board.updated"],
        json!({}),
        Some("export function onEvent(e, s) { return s; } export function toContext(s) { return { openCount: s.open }; }"),
        true,
    );
    store
        .upsert_widget(&custom_pkg, 1_100)
        .expect("upsert custom");
    store
        .save_widget_state(
            "com.test.custom-board",
            &json!({ "open": 4, "rawHtml": "<div/>" }),
            2_500,
        )
        .expect("save custom state");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "work-canvas".into(),
            widget_id: "com.test.custom-board".into(),
            x: 400.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 2,
            pinned: false,
        })
        .expect("layout custom");

    // 3. Private card on work-canvas disabled via lightweight sharing switch.
    let private_pkg = make_context_test_widget(
        "com.test.private-notes",
        "Private Notes",
        RendererKind::Schema,
        vec!["private.notes"],
        json!({}),
        Some("export function onEvent(e, s) { return s; }"),
        true,
    );
    store
        .upsert_widget(&private_pkg, 1_200)
        .expect("upsert private");
    store
        .save_widget_state(
            "com.test.private-notes",
            &json!({ "diary": "top-secret-personal-diary" }),
            2_600,
        )
        .expect("save private state");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "work-canvas".into(),
            widget_id: "com.test.private-notes".into(),
            x: 80.0,
            y: 300.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 3,
            pinned: false,
        })
        .expect("layout private");
    bus.set_widget_ai_readable("com.test.private-notes", false)
        .expect("disable sharing");

    // 4. Hidden card on work-canvas (visible: false) & card on default canvas.
    let hidden_pkg = make_context_test_widget(
        "com.test.hidden-card",
        "Hidden Card",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    store
        .upsert_widget(&hidden_pkg, 1_300)
        .expect("upsert hidden");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "work-canvas".into(),
            widget_id: "com.test.hidden-card".into(),
            x: 80.0,
            y: 500.0,
            w: 320,
            h: 180,
            visible: false,
            z_index: 4,
            pinned: false,
        })
        .expect("layout hidden");

    let default_pkg = make_context_test_widget(
        "com.test.default-only",
        "Default Only",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    store
        .upsert_widget(&default_pkg, 1_400)
        .expect("upsert default");
    store
        .save_widget_state("com.test.default-only", &json!({ "ok": true }), 1_500)
        .expect("save default state");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "default".into(),
            widget_id: "com.test.default-only".into(),
            x: 40.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout default");

    let stub_eval = Arc::new(StubContextEvaluator {
        calls: Mutex::new(Vec::new()),
        handler: Arc::new(|_id, state, _cfg| SandboxContextResult {
            ok: true,
            has_to_context: true,
            context: Some(json!({ "openCount": state["open"] })),
            error: None,
            duration_ms: 0.3,
        }),
    });
    let export_dir = std::env::temp_dir().join("pulse-hub-test-exports");
    let services = test_services(&store, &bus, &export_dir, "mcp-tok");
    let mcp = McpServer::new(
        services,
        bus,
        McpConfig::new(export_dir, "mcp-tok").with_context_evaluator(stub_eval),
    );

    // Verify tool registration in tools/list.
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    let tools = list_resp.result.expect("tools/list")["tools"]
        .as_array()
        .cloned()
        .expect("array");
    assert!(tools.iter().any(|t| t["name"] == "canvas_context"));

    // Active canvas summary (omitting canvasId & widgetId).
    let summary_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({ "name": "canvas_context", "arguments": {} }),
        })
        .await;
    assert!(summary_resp.error.is_none());
    let summary = &summary_resp.result.expect("summary")["structuredContent"];
    assert_eq!(summary["mode"], "summary");
    assert_eq!(summary["canvasId"], "work-canvas");
    assert_eq!(summary["canvasName"], "Work Canvas");
    assert_eq!(summary["count"], 2);

    let items = summary["widgets"].as_array().expect("widgets array");
    assert_eq!(items.len(), 2);
    let ids: Vec<&str> = items
        .iter()
        .filter_map(|w| w["widgetId"].as_str())
        .collect();
    assert!(ids.contains(&"com.test.legacy-note"));
    assert!(ids.contains(&"com.test.custom-board"));
    assert!(!ids.contains(&"com.test.private-notes"));
    assert!(!ids.contains(&"com.test.hidden-card"));
    assert!(!ids.contains(&"com.test.default-only"));

    let legacy_item = items
        .iter()
        .find(|w| w["widgetId"] == "com.test.legacy-note")
        .expect("legacy item");
    assert_eq!(legacy_item["hasCustomContext"], false);
    assert_eq!(legacy_item["updatedAt"], 2_000);
    assert_eq!(
        legacy_item["context"]["body"].as_str().map(str::len),
        Some(9_000),
        "must NOT apply 4KB truncation when toContext is omitted",
    );

    let custom_item = items
        .iter()
        .find(|w| w["widgetId"] == "com.test.custom-board")
        .expect("custom item");
    assert_eq!(custom_item["hasCustomContext"], true);
    assert_eq!(custom_item["updatedAt"], 2_500);
    assert_eq!(custom_item["context"], json!({ "openCount": 4 }));

    // Explicit canvasId="default" returns default canvas cards only.
    let default_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_context",
                "arguments": { "canvasId": "default" }
            }),
        })
        .await;
    let default_sc = &default_resp.result.expect("default summary")["structuredContent"];
    assert_eq!(default_sc["canvasId"], "default");
    assert_eq!(default_sc["count"], 1);
    assert_eq!(
        default_sc["widgets"][0]["widgetId"],
        "com.test.default-only"
    );

    // Detail query on AI-disabled widget must fail and leak zero data.
    let blocked_detail = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_context",
                "arguments": { "widgetId": "com.test.private-notes" }
            }),
        })
        .await;
    assert!(blocked_detail.error.is_some());
    let err_json = serde_json::to_string(&blocked_detail.error).expect("serialize");
    assert!(!err_json.contains("top-secret-personal-diary"));
}

#[tokio::test]
async fn mcp_canvas_context_detail_and_strict_privacy_redaction() {
    let store = StateStore::open_in_memory().expect("store");
    let secret_resolver = Arc::new(EncryptedSqliteSecretResolver::new(store.clone(), [5u8; 32]));
    secret_resolver
        .set_secret("gh_prod_key", "super-secret-gh-token-plaintext-9988")
        .expect("save encrypted secret");
    let proxy = NetworkProxy::new(secret_resolver).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    let schema = json!({
        "type": "object",
        "properties": {
            "repo": { "type": "string", "default": "One-h/pulse-hub" },
            "apiToken": { "type": "string", "format": "secret", "default": "{{secret:gh_prod_key}}" }
        }
    });
    let pkg = make_context_test_widget(
        "com.test.repo-card",
        "Repo Card",
        RendererKind::Schema,
        vec!["repo.updates", "build.*"],
        schema,
        Some("export function onEvent(e, s) { return s; } export function toContext(s, cfg) { return { repo: cfg.repo, summary: s.summary, leaked: s.rawAuth }; }"),
        true,
    );
    store.upsert_widget(&pkg, 1_000).expect("upsert");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "default".into(),
            widget_id: "com.test.repo-card".into(),
            x: 40.0,
            y: 80.0,
            w: 360,
            h: 220,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout");
    store
        .save_widget_config(
            "com.test.repo-card",
            &json!({
                "repo": "One-h/pulse-hub",
                "apiToken": "{{secret:gh_prod_key}}"
            }),
            1_200,
        )
        .expect("save config");
    store
        .save_widget_state(
            "com.test.repo-card",
            &json!({
                "summary": "PR checks green; key=super-secret-gh-token-plaintext-9988; task-12345678",
                "accessToken": "ghp_1234567890abcdefghij",
                "rawAuth": "Bearer my-bearer-credential-001122",
                "apiToken": "should-never-escape"
            }),
            3_000,
        )
        .expect("save state");

    // Publish bus events matching both exact and wildcard topics plus an unrelated topic.
    bus.publish(
        "repo.updates",
        json!({ "msg": "commit 1", "header": "Bearer abcdef1234567890" }),
        "pull:http",
    );
    tokio::time::sleep(Duration::from_millis(5)).await;
    bus.publish("unrelated.other", json!({ "msg": "ignore" }), "pull:http");
    tokio::time::sleep(Duration::from_millis(5)).await;
    bus.publish(
        "build.ci",
        json!({
            "status": "passing",
            "secretEcho": "super-secret-gh-token-plaintext-9988"
        }),
        "push:http",
    );

    let stub_eval = Arc::new(StubContextEvaluator {
        calls: Mutex::new(Vec::new()),
        handler: Arc::new(|_id, state, cfg| SandboxContextResult {
            ok: true,
            has_to_context: true,
            context: Some(json!({
                "repo": cfg.get("repo").cloned().unwrap_or(Value::Null),
                "sawApiField": cfg.get("apiToken").is_some(),
                "summary": state["summary"],
                "leaked": state["rawAuth"],
            })),
            error: None,
            duration_ms: 0.4,
        }),
    });
    let captured_eval = Arc::clone(&stub_eval);
    let export_dir = std::env::temp_dir().join("pulse-hub-test-exports");
    let services = test_services(&store, &bus, &export_dir, "mcp-tok");
    let mcp = McpServer::new(
        services,
        bus,
        McpConfig::new(export_dir, "mcp-tok").with_context_evaluator(stub_eval),
    );

    let detail_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_context",
                "arguments": {
                    "widgetId": "com.test.repo-card",
                    "includeRecentEvents": true,
                    "eventLimit": 2
                }
            }),
        })
        .await;
    assert!(detail_resp.error.is_none());
    let detail = &detail_resp.result.expect("detail")["structuredContent"];
    assert_eq!(detail["mode"], "detail");
    assert_eq!(detail["widgetId"], "com.test.repo-card");
    assert_eq!(detail["hasCustomContext"], true);
    assert_eq!(detail["updatedAt"], 3_000);
    assert_eq!(detail["topics"], json!(["repo.updates", "build.*"]));

    // Non-secret config present; secret field strictly omitted before & after toContext.
    assert_eq!(detail["config"], json!({ "repo": "One-h/pulse-hub" }));
    assert_eq!(detail["context"]["sawApiField"], false);
    assert_eq!(detail["context"]["repo"], "One-h/pulse-hub");
    let calls = captured_eval.calls.lock().expect("lock");
    assert_eq!(calls.len(), 1);
    assert!(calls[0].2.get("apiToken").is_none());

    // State and context have secret plaintexts, sensitive keys, and bearer tokens redacted,
    // while keeping legitimate IDs like task-12345678 intact.
    assert_eq!(detail["state"]["accessToken"], "[REDACTED]");
    assert!(detail["state"].get("apiToken").is_none());
    let summary_text = detail["state"]["summary"].as_str().expect("summary");
    assert!(summary_text.contains("task-12345678"));
    assert!(!summary_text.contains("super-secret-gh-token-plaintext-9988"));
    assert!(!detail["context"]["leaked"]
        .as_str()
        .unwrap_or("")
        .contains("my-bearer-credential-001122"));

    // Recent events respect eventLimit=2, newest-first order, wildcard matching, and redaction.
    let recent = detail["recentEvents"].as_array().expect("recentEvents");
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0]["topic"], "build.ci");
    assert_eq!(recent[1]["topic"], "repo.updates");
    let serialized_all = serde_json::to_string(detail).expect("json");
    assert!(!serialized_all.contains("super-secret-gh-token-plaintext-9988"));
    assert!(!serialized_all.contains("ghp_1234567890abcdefghij"));
    assert!(!serialized_all.contains("my-bearer-credential-001122"));
    assert!(!serialized_all.contains("abcdef1234567890"));
    assert!(!serialized_all.contains("should-never-escape"));
}
