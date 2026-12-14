mod common;

use agent_workspace::*;
use common::{make_context_test_widget, test_mcp_server_from_bus, test_mcp_server_with_store};
use core_bus::{EncryptedSqliteSecretResolver, EventBus, NetworkProxy};
use hub_contracts::acp::{
    AcpPermissionDecision, AcpPermissionOption, AcpSessionCardRecord, AcpSessionStatus,
};
use hub_contracts::canvas::{RenderedBox, RenderedLayoutEntry, DEFAULT_CANVAS_ID};
use hub_contracts::desktop::DesktopSettings;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::Arc;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

#[test]
fn mcp_registers_acp_control_tools() {
    let defs = McpServer::tool_definitions();
    let tools = defs.as_array().expect("tools array");
    let by_name: std::collections::HashMap<&str, &Value> = tools
        .iter()
        .filter_map(|tool| Some((tool.get("name")?.as_str()?, tool)))
        .collect();

    let spawn = by_name.get("acp_spawn").expect("acp_spawn registered");
    let spawn_req = spawn["inputSchema"]["required"]
        .as_array()
        .expect("required");
    assert!(spawn_req.contains(&json!("title")));
    assert!(spawn_req.contains(&json!("cwd")));
    assert_eq!(
        spawn["inputSchema"]["properties"]["systemPrompt"]["type"],
        json!("string")
    );

    let send = by_name.get("acp_send").expect("acp_send registered");
    let send_req = send["inputSchema"]["required"]
        .as_array()
        .expect("required");
    assert!(send_req.contains(&json!("sessionId")));
    assert!(send_req.contains(&json!("prompt")));

    let cancel = by_name.get("acp_cancel").expect("acp_cancel registered");
    let cancel_req = cancel["inputSchema"]["required"]
        .as_array()
        .expect("required");
    assert!(cancel_req.contains(&json!("sessionId")));
}

#[tokio::test]
async fn mcp_acp_spawn_places_cards_without_overlap_and_validates_inputs() {
    use hub_contracts::canvas::CanvasLayoutItem;
    use std::time::Duration;
    use widget_pkg::{ActionSpec, WidgetSize};

    let (store, mcp, bus) = test_mcp_server_with_store();
    let mut bus_rx = bus.subscribe();

    // Install a tall widget with actions (260x260 inner + 30px header + 40px action bar + 2px border = 262x332 outer box)
    let mut tall_widget = make_context_test_widget(
        "tall-monitor",
        "Tall Monitor",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    tall_widget.manifest.default_size = WidgetSize { w: 260, h: 260 };
    tall_widget
        .manifest
        .permissions
        .network
        .push("127.0.0.1:4820".into());
    tall_widget.manifest.actions.push(ActionSpec {
        id: "probe".into(),
        label: "Inspect".into(),
        action_type: "http_webhook".into(),
        url: "http://127.0.0.1:4820/api/v1/health".into(),
        method: "GET".into(),
        ..ActionSpec::default()
    });
    store.upsert_widget(&tall_widget, 100).expect("upsert");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "default".into(),
            widget_id: "tall-monitor".into(),
            x: 60.0,
            y: 80.0,
            w: 260,
            h: 260,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout");

    let tmp_dir = std::env::temp_dir().join(format!(
        "pulse-hub-test-acp-spawn-cwd-{}",
        EventBus::now_ms()
    ));
    std::fs::create_dir_all(&tmp_dir).expect("mkdir");
    let cwd_str = tmp_dir.to_string_lossy().to_string();

    // Missing/invalid arguments fail cleanly with JSON-RPC error
    let invalid_cwd_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Bad",
                    "cwd": "/definitely/does/not/exist/pulse-hub-nope"
                }
            }),
        })
        .await;
    assert!(invalid_cwd_resp.error.is_some());

    let unknown_engine_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Bad Engine",
                    "engine": "unknown-agent-xyz",
                    "cwd": cwd_str
                }
            }),
        })
        .await;
    assert!(unknown_engine_resp.error.is_some());

    // First spawned card avoids tall widget outer box (60, 80, 262x332)
    let resp1 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Planner Agent",
                    "engine": "claude",
                    "cwd": cwd_str,
                    "permissionMode": "bypass",
                    "model": "sonnet"
                }
            }),
        })
        .await;
    assert!(resp1.error.is_none(), "spawn 1 failed: {:?}", resp1.error);
    let out1 = &resp1.result.as_ref().expect("res1")["structuredContent"];
    let sid1 = out1["sessionId"].as_str().expect("sid1").to_string();
    assert_eq!(out1["canvasId"], "default");
    assert_eq!(out1["status"], "idle");
    let rb1 = &out1["layout"]["renderedBox"];
    let card1_outer = (
        rb1["x"].as_f64().expect("rb1.x"),
        rb1["y"].as_f64().expect("rb1.y"),
        rb1["width"].as_f64().expect("rb1.w"),
        rb1["height"].as_f64().expect("rb1.h"),
    );
    assert_eq!(out1["layout"]["visible"], true);

    let widget_outer = (60.0_f64, 80.0_f64, 262.0_f64, 332.0_f64);
    let overlaps_widget = card1_outer.0 < widget_outer.0 + widget_outer.2
        && card1_outer.0 + card1_outer.2 > widget_outer.0
        && card1_outer.1 < widget_outer.1 + widget_outer.3
        && card1_outer.1 + card1_outer.3 > widget_outer.1;
    assert!(
        !overlaps_widget,
        "card1 should not overlap widget: {card1_outer:?} vs {widget_outer:?}"
    );

    // Second spawned card referencing parentSessionId avoids both widget and card1
    let resp2 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Worker Agent",
                    "engine": "codex",
                    "cwd": cwd_str,
                    "systemPrompt": "Monitor CI pipelines.\nSummarize failures concisely.",
                    "parentSessionId": sid1
                }
            }),
        })
        .await;
    assert!(resp2.error.is_none(), "spawn 2 failed: {:?}", resp2.error);
    let out2 = &resp2.result.as_ref().expect("res2")["structuredContent"];
    let sid2 = out2["sessionId"].as_str().expect("sid2").to_string();
    assert_ne!(sid1, sid2);
    let rb2 = &out2["layout"]["renderedBox"];
    let card2_outer = (
        rb2["x"].as_f64().expect("rb2.x"),
        rb2["y"].as_f64().expect("rb2.y"),
        rb2["width"].as_f64().expect("rb2.w"),
        rb2["height"].as_f64().expect("rb2.h"),
    );
    let overlaps_card1 = card2_outer.0 < card1_outer.0 + card1_outer.2
        && card2_outer.0 + card2_outer.2 > card1_outer.0
        && card2_outer.1 < card1_outer.1 + card1_outer.3
        && card2_outer.1 + card2_outer.3 > card1_outer.1;
    assert!(
        !overlaps_card1,
        "card2 should not overlap card1: {card2_outer:?} vs {card1_outer:?}"
    );

    let saved1 = store.get_acp_session(&sid1).expect("get1").expect("some1");
    assert_eq!(
        saved1.permission_mode,
        hub_contracts::acp::AcpPermissionMode::AutoSession
    );
    assert_eq!(saved1.model.as_deref(), Some("sonnet"));
    let saved2 = store.get_acp_session(&sid2).expect("get2").expect("some2");
    assert_eq!(saved2.parent_session_id.as_deref(), Some(sid1.as_str()));
    assert_eq!(
        saved2.system_prompt.as_deref(),
        Some("Monitor CI pipelines.\nSummarize failures concisely.")
    );
    assert_eq!(saved1.system_prompt, None);

    let mut saw_acp_updated = false;
    while let Ok(Ok(evt)) = tokio::time::timeout(Duration::from_millis(100), bus_rx.recv()).await {
        if evt.topic == "hub.acp.updated" {
            saw_acp_updated = true;
            break;
        }
    }
    assert!(
        saw_acp_updated,
        "expected hub.acp.updated broadcast on acp_spawn"
    );

    let unknown_send = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_send",
                "arguments": { "sessionId": "non-existent", "prompt": "hi" }
            }),
        })
        .await;
    assert!(unknown_send.error.is_some());

    let unknown_cancel = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_cancel",
                "arguments": { "sessionId": "non-existent" }
            }),
        })
        .await;
    assert!(unknown_cancel.error.is_some());

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn mcp_layout_reads_writes_pinned_and_auto_layout_skips_pinned_cards() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    for (id, default_pinned) in [
        ("com.pulsehub.pinned-monitor", true),
        ("com.pulsehub.stage-a", false),
        ("com.pulsehub.stage-b", false),
    ] {
        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: id.into(),
                name: id.into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize { w: 320, h: 180 },
                topics: vec![],
                sources: vec![],
                resolvers: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned,
                artifact: None,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        store
            .upsert_widget(&pkg, EventBus::now_ms())
            .expect("upsert widget");
    }

    // Pin com.pulsehub.pinned-monitor at custom viewport coordinates (24, 72)
    let layout_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(101)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_layout",
                "arguments": {
                    "items": [
                        {
                            "widgetId": "com.pulsehub.pinned-monitor",
                            "x": 24.0,
                            "y": 72.0,
                            "w": 320,
                            "h": 180,
                            "pinned": true
                        },
                        {
                            "widgetId": "com.pulsehub.stage-a",
                            "x": 500.0,
                            "y": 400.0,
                            "w": 320,
                            "h": 180
                        }
                    ]
                }
            }),
        })
        .await;
    assert!(layout_resp.error.is_none());
    let layout_sc = &layout_resp.result.expect("layout res")["structuredContent"];
    assert_eq!(layout_sc["renderedBoxes"][0]["pinned"], true);
    assert_eq!(layout_sc["renderedBoxes"][1]["pinned"], false);

    // widget_list exposes defaultPinned on manifest and pinned on layouts & renderedBoxes
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(102)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_list", "arguments": { "canvasId": "default" } }),
        })
        .await;
    assert!(list_resp.error.is_none());
    let list_sc = &list_resp.result.expect("list res")["structuredContent"];
    let pinned_widget = list_sc["widgets"]
        .as_array()
        .expect("widgets")
        .iter()
        .find(|w| w["manifest"]["id"] == "com.pulsehub.pinned-monitor")
        .expect("pinned widget");
    assert_eq!(pinned_widget["manifest"]["defaultPinned"], true);
    let pinned_layout = list_sc["layouts"]
        .as_array()
        .expect("layouts")
        .iter()
        .find(|l| l["widgetId"] == "com.pulsehub.pinned-monitor")
        .expect("pinned layout");
    assert_eq!(pinned_layout["pinned"], true);
    assert_eq!(pinned_layout["x"], 24.0);
    assert_eq!(pinned_layout["y"], 72.0);

    // canvas_auto_layout MUST skip the pinned card and only arrange unpinned cards
    for strategy in ["grid", "masonry", "focus"] {
        let auto_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(103)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_auto_layout",
                    "arguments": { "canvasId": "default", "strategy": strategy }
                }),
            })
            .await;
        assert!(auto_resp.error.is_none());
        let auto_sc = &auto_resp.result.expect("auto res")["structuredContent"];
        assert_eq!(auto_sc["count"], 2);
        let arranged_ids: Vec<&str> = auto_sc["items"]
            .as_array()
            .expect("items")
            .iter()
            .filter_map(|item| item["widgetId"].as_str())
            .collect();
        assert!(!arranged_ids.contains(&"com.pulsehub.pinned-monitor"));
        assert!(arranged_ids.contains(&"com.pulsehub.stage-a"));
        assert!(arranged_ids.contains(&"com.pulsehub.stage-b"));

        let persisted = store.list_layouts_for_canvas("default").expect("layouts");
        let still_pinned = persisted
            .iter()
            .find(|l| l.widget_id == "com.pulsehub.pinned-monitor")
            .expect("pinned preserved");
        assert!(still_pinned.pinned);
        assert_eq!(still_pinned.x, 24.0);
        assert_eq!(still_pinned.y, 72.0);
    }
}

#[tokio::test]
async fn mcp_acp_list_prioritizes_active_canvas_and_filters_sessions() {
    let store = StateStore::open_in_memory().expect("store");
    store
        .create_canvas("canvas-b", "Backend API")
        .expect("canvas-b");
    store
        .create_canvas("canvas-c", "Mobile UI")
        .expect("canvas-c");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "canvas-b".into(),
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("settings");

    let resolver = Arc::new(EncryptedSqliteSecretResolver::new(store.clone(), [7u8; 32]));
    resolver
        .set_secret("secret_vault_key", "vault-secret-token-778899")
        .expect("set secret");
    let proxy = NetworkProxy::new(resolver).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    // Seed sessions across 3 canvases with different timestamps
    let card_default_newer = AcpSessionCardRecord {
        session_id: "sess-default-new".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Claude · default".into(),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: "/workspace/default".into(),
        remote_session_id: Some("remote-claude-1".into()),
        model: Some("claude-sonnet-4".into()),
        system_prompt: None,
        parent_session_id: None,
        model_id: Some("claude-sonnet-4".into()),
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        archived: false,
        x: 0.0,
        y: 0.0,
        w: 400,
        h: 320,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Done,
        last_error: None,
        created_at: 1000,
        updated_at: 9000, // Newer than canvas-b, but NOT current canvas!
    };
    let card_b_older = AcpSessionCardRecord {
        session_id: "sess-b-old".into(),
        canvas_id: "canvas-b".into(),
        title: "Codex · backend".into(),
        engine: "codex".into(),
        command: None,
        args: Vec::new(),
        cwd: "/workspace/api".into(),
        remote_session_id: Some("remote-codex-1".into()),
        model: Some("gpt-5-codex".into()),
        system_prompt: None,
        parent_session_id: None,
        model_id: Some("gpt-5-codex".into()),
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        archived: false,
        x: 20.0,
        y: 20.0,
        w: 400,
        h: 320,
        visible: true,
        z_index: 2,
        pinned: false,
        status: AcpSessionStatus::Running,
        last_error: None,
        created_at: 1000,
        updated_at: 2000,
    };
    let card_b_newer = AcpSessionCardRecord {
        session_id: "sess-b-new".into(),
        canvas_id: "canvas-b".into(),
        title: "OpenCode · auth".into(),
        engine: "opencode".into(),
        command: None,
        args: Vec::new(),
        cwd: "/workspace/auth".into(),
        remote_session_id: Some("remote-oc-1".into()),
        model: Some("deepseek-r1".into()),
        system_prompt: None,
        parent_session_id: None,
        model_id: Some("deepseek-r1".into()),
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        archived: false,
        x: 40.0,
        y: 40.0,
        w: 400,
        h: 320,
        visible: true,
        z_index: 3,
        pinned: false,
        status: AcpSessionStatus::Waiting,
        last_error: None,
        created_at: 1000,
        updated_at: 5000,
    };
    let card_b_archived = AcpSessionCardRecord {
        session_id: "sess-b-archived".into(),
        canvas_id: "canvas-b".into(),
        title: "AGY · old".into(),
        engine: "agy".into(),
        command: None,
        args: Vec::new(),
        cwd: "/workspace/old".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: Some(6000),
        archived: true,
        x: 60.0,
        y: 60.0,
        w: 400,
        h: 320,
        visible: false,
        z_index: 4,
        pinned: false,
        status: AcpSessionStatus::Done,
        last_error: None,
        created_at: 1000,
        updated_at: 6000,
    };
    let card_c_mid = AcpSessionCardRecord {
        session_id: "sess-c-mid".into(),
        canvas_id: "canvas-c".into(),
        title: "Codex · mobile".into(),
        engine: "codex".into(),
        command: None,
        args: Vec::new(),
        cwd: "/workspace/mobile".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        archived: false,
        x: 0.0,
        y: 0.0,
        w: 400,
        h: 320,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        created_at: 1000,
        updated_at: 4000,
    };

    for rec in [
        &card_default_newer,
        &card_b_older,
        &card_b_newer,
        &card_b_archived,
        &card_c_mid,
    ] {
        store.upsert_acp_session(rec).expect("upsert session");
    }

    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-acp-list"),
        "tok",
    );

    // Seed timeline for sess-b-old including injected context and secret leak
    mcp.acp_pool().acp_state().append_user_prompt(
        "sess-b-old",
        "[Pulse Hub ACP Session]\nactiveCanvasId: canvas-b\nUser request:\nAudit auth using vault-secret-token-778899",
        2100,
    );
    mcp.acp_pool().acp_state().append_text_chunk(
        "sess-b-old",
        "Auth check passed.\nAll good.",
        2200,
    );
    mcp.acp_pool().acp_state().flush_session("sess-b-old");

    // Unused drawer session (disconnected + empty timeline) must stay out of acp_list
    mcp.acp_pool()
        .acp_state()
        .register_session(AcpLiveSessionMeta {
            session_id: ACP_DRAWER_SESSION_ID.into(),
            canvas_id: "canvas-b".into(),
            title: "Drawer".into(),
            engine: "claude".into(),
            model: None,
            permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
            auto_deliver_artifacts: false,
            observer_paused: false,
            cwd: "/workspace".into(),
            remote_session_id: None,
            status: AcpSessionStatus::Idle,
            last_error: None,
            archived: false,
            visible: true,
            connected: false,
            is_drawer: true,
            created_at: 1000,
            updated_at: 8000,
        });

    // Verify tools/list includes acp_list and acp_read
    let tools_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    let tools = tools_resp.result.expect("tools/list")["tools"]
        .as_array()
        .expect("tools array")
        .clone();
    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(names.contains(&"acp_list"));
    assert!(names.contains(&"acp_read"));

    // Default acp_list: current canvas pinned first, sorted by updatedAt desc, archived & unused drawer excluded
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_list",
                "arguments": {}
            }),
        })
        .await;
    assert!(list_resp.error.is_none());
    let list_val = &list_resp.result.expect("list")["structuredContent"];
    assert_eq!(list_val["activeCanvasId"], "canvas-b");
    assert_eq!(list_val["activeCanvasName"], "Backend API");
    let sessions = list_val["sessions"].as_array().expect("sessions array");
    let ids: Vec<&str> = sessions
        .iter()
        .filter_map(|s| s["sessionId"].as_str())
        .collect();
    assert_eq!(
        ids,
        vec!["sess-b-new", "sess-b-old", "sess-default-new", "sess-c-mid"]
    );
    assert_eq!(sessions[0]["isCurrentCanvas"], true);
    assert_eq!(sessions[1]["isCurrentCanvas"], true);
    assert_eq!(sessions[2]["isCurrentCanvas"], false);
    assert_eq!(sessions[2]["canvasName"], "默认画布");
    assert_eq!(sessions[1]["messageCount"], 2);
    let prompt_preview = sessions[1]["lastUserPrompt"]
        .as_str()
        .expect("lastUserPrompt");
    assert!(prompt_preview.contains("Audit auth"));
    assert!(!prompt_preview.contains("[Pulse Hub"));
    assert!(!prompt_preview.contains("vault-secret-token-778899"));
    assert_eq!(
        sessions[1]["lastAssistantSummary"],
        "Auth check passed. All good."
    );

    // excludeSessionId + includeArchived
    let filtered_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_list",
                "arguments": {
                    "excludeSessionId": "sess-b-new",
                    "includeArchived": true
                }
            }),
        })
        .await;
    let filtered_result = filtered_resp.result.expect("filtered");
    let filtered_ids: Vec<&str> = filtered_result["structuredContent"]["sessions"]
        .as_array()
        .expect("sessions")
        .iter()
        .filter_map(|s| s["sessionId"].as_str())
        .collect();
    assert_eq!(
        filtered_ids,
        vec![
            "sess-b-archived",
            "sess-b-old",
            "sess-default-new",
            "sess-c-mid"
        ]
    );

    // Explicit canvasId filter + live drawer session with message now visible
    mcp.acp_pool().acp_state().append_user_prompt(
        ACP_DRAWER_SESSION_ID,
        "Compare card results across canvases",
        9500,
    );
    let canvas_only_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_list",
                "arguments": {
                    "canvasId": "canvas-b",
                    "excludeSessionId": "sess-b-new"
                }
            }),
        })
        .await;
    let canvas_only_result = canvas_only_resp.result.expect("canvas filtered");
    let canvas_only_ids: Vec<&str> = canvas_only_result["structuredContent"]["sessions"]
        .as_array()
        .expect("sessions")
        .iter()
        .filter_map(|s| s["sessionId"].as_str())
        .collect();
    assert_eq!(canvas_only_ids, vec![ACP_DRAWER_SESSION_ID, "sess-b-old"]);
}

#[tokio::test]
async fn mcp_acp_read_returns_summary_vs_expanded_tools_and_permissions() {
    let store = StateStore::open_in_memory().expect("store");
    store
        .create_canvas("canvas-a", "Frontend")
        .expect("canvas-a");
    let resolver = Arc::new(EncryptedSqliteSecretResolver::new(store.clone(), [8u8; 32]));
    resolver
        .set_secret("api_secret", "super-secret-acp-key-12345")
        .expect("set secret");
    let proxy = NetworkProxy::new(resolver).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    store
        .upsert_acp_session(&AcpSessionCardRecord {
            session_id: "sess-read".into(),
            canvas_id: "canvas-a".into(),
            title: "Codex · UI".into(),
            engine: "codex".into(),
            command: None,
            args: Vec::new(),
            cwd: "/workspace/ui".into(),
            remote_session_id: Some("remote-99".into()),
            model: Some("gpt-5-codex".into()),
            system_prompt: None,
            parent_session_id: None,
            model_id: Some("gpt-5-codex".into()),
            available_models: Vec::new(),
            model_switch_supported: true,
            thought_level: None,
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: false,
            permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
            auto_deliver_artifacts: false,
            observer_paused: false,
            prompt_capabilities: None,
            timeline: Vec::new(),
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived_at: None,
            archived: false,
            x: 0.0,
            y: 0.0,
            w: 420,
            h: 340,
            visible: true,
            z_index: 1,
            pinned: false,
            status: AcpSessionStatus::Waiting,
            last_error: None,
            created_at: 1000,
            updated_at: 1000,
        })
        .expect("upsert");

    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-acp-read"),
        "tok",
    );

    mcp.acp_pool()
        .acp_state()
        .register_session(AcpLiveSessionMeta {
            session_id: "sess-read".into(),
            canvas_id: "canvas-a".into(),
            title: "Codex · UI".into(),
            engine: "codex".into(),
            model: Some("gpt-5-codex".into()),
            permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
            auto_deliver_artifacts: false,
            observer_paused: false,
            cwd: "/workspace/ui".into(),
            remote_session_id: Some("remote-99".into()),
            status: AcpSessionStatus::Waiting,
            last_error: None,
            archived: false,
            visible: true,
            connected: true,
            is_drawer: false,
            created_at: 1000,
            updated_at: 1000,
        });

    mcp.acp_pool().acp_state().append_user_prompt(
        "sess-read",
        "[Pulse Hub Context]\ncanvasId: canvas-a | activeCanvasId: canvas-a | sessionId: sess-read\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\n[System Prompt]\nAlways check git diff first.\n\nUser request: Inspect git diff",
        2000,
    );
    mcp.acp_pool()
        .acp_state()
        .append_thought_chunk("sess-read", "Checking changed files", 2100);
    mcp.acp_pool().acp_state().record_tool_call(
        "sess-read",
        AcpToolCallDelta {
            tool_call_id: Some("tc-diff".into()),
            title: "Run git diff".into(),
            title_explicit: true,
            status: "completed".into(),
            tool_kind: Some("execute".into()),
            detail: Some("diff includes super-secret-acp-key-12345".into()),
            raw_input: Some(json!({ "cmd": "git diff", "token": "ghp_1234567890abcdefghij" })),
            raw_output: Some(json!({ "stdout": "line super-secret-acp-key-12345" })),
            locations: vec!["src/App.tsx".into()],
        },
        2200,
    );
    mcp.acp_pool().acp_state().record_permission_request(
        "sess-read",
        AcpPermissionDelta {
            request_id: "perm-write-1".into(),
            tool_call_id: Some("tc-write".into()),
            title: "Apply patch".into(),
            tool_kind: Some("edit".into()),
            raw_input: Some(json!({ "path": "src/App.tsx" })),
            options: vec![AcpPermissionOption {
                option_id: "allow".into(),
                name: "Allow once".into(),
                kind: "allow_once".into(),
            }],
        },
        2300,
    );
    mcp.acp_pool().acp_state().append_text_chunk(
        "sess-read",
        "Waiting for patch confirmation.",
        2400,
    );

    // Default includeToolCalls = false: compact tool summary without raw input/output/locations
    let compact_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_read",
                "arguments": {
                    "sessionId": "sess-read"
                }
            }),
        })
        .await;
    assert!(compact_resp.error.is_none());
    let compact = &compact_resp.result.expect("compact")["structuredContent"];
    assert_eq!(compact["sessionId"], "sess-read");
    assert_eq!(compact["engine"], "codex");
    assert_eq!(compact["model"], "gpt-5-codex");
    assert_eq!(compact["remoteSessionId"], "remote-99");
    assert_eq!(compact["includeToolCalls"], false);
    assert_eq!(compact["totalMessages"], 5);
    assert_eq!(compact["truncated"], false);
    let perms = compact["pendingPermissions"]
        .as_array()
        .expect("pendingPermissions");
    assert_eq!(perms.len(), 1);
    assert_eq!(perms[0]["requestId"], "perm-write-1");
    let msgs = compact["messages"].as_array().expect("messages");
    assert_eq!(msgs.len(), 5);
    assert_eq!(msgs[0]["kind"], "user");
    assert_eq!(msgs[0]["text"], "Inspect git diff");
    assert_eq!(msgs[2]["kind"], "tool");
    assert!(msgs[2]["summary"]
        .as_str()
        .unwrap_or("")
        .contains("[execute] Run git diff (completed)"));
    assert!(msgs[2].get("input").is_none());
    assert!(msgs[2].get("output").is_none());
    assert!(msgs[2].get("detail").is_none());

    // includeToolCalls = true + limit = 3: expands last 3 items with redaction while keeping pendingPermissions
    let full_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_read",
                "arguments": {
                    "sessionId": "sess-read",
                    "limit": 3,
                    "includeToolCalls": true
                }
            }),
        })
        .await;
    let full = &full_resp.result.expect("full")["structuredContent"];
    assert_eq!(full["includeToolCalls"], true);
    assert_eq!(full["totalMessages"], 5);
    assert_eq!(full["truncated"], true);
    let tail_msgs = full["messages"].as_array().expect("tail");
    assert_eq!(tail_msgs.len(), 3);
    let tool_msg = &tail_msgs[0];
    assert_eq!(tool_msg["kind"], "tool");
    assert_eq!(tool_msg["input"]["token"], "[REDACTED]");
    assert!(!tool_msg["output"]["stdout"]
        .as_str()
        .unwrap_or("")
        .contains("super-secret-acp-key-12345"));
    assert_eq!(tool_msg["locations"], json!(["src/App.tsx"]));

    // Permission resolution clears pendingPermissions
    mcp.acp_pool().acp_state().record_permission_resolved(
        "sess-read",
        "perm-write-1",
        AcpPermissionDecision::AllowOnce,
        2500,
    );
    let resolved_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(12)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_read",
                "arguments": { "sessionId": "sess-read" }
            }),
        })
        .await;
    let resolved = &resolved_resp.result.expect("resolved")["structuredContent"];
    assert_eq!(
        resolved["pendingPermissions"]
            .as_array()
            .expect("perms")
            .len(),
        0
    );

    // Unknown session returns JSON-RPC error
    let missing_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(13)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_read",
                "arguments": { "sessionId": "does-not-exist" }
            }),
        })
        .await;
    assert!(missing_resp.error.is_some());
}

#[tokio::test]
async fn mcp_canvas_auto_layout_arranges_unpinned_acp_cards_with_widgets_and_preserves_pinned_and_archived(
) {
    let (store, mcp, bus) = test_mcp_server_with_store();

    let pkg = make_context_test_widget(
        "com.pulsehub.widget-a",
        "Widget A",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    store.upsert_widget(&pkg, 1000).expect("upsert widget");

    let mut active_acp = AcpSessionCardRecord {
        session_id: "acp-unpinned".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Offscreen ACP".into(),
        engine: "codex".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: -360.0,
        y: -1020.0,
        w: 360,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: Default::default(),
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1000,
        updated_at: 1000,
    };
    let mut pinned_acp = active_acp.clone();
    pinned_acp.session_id = "acp-pinned".into();
    pinned_acp.pinned = true;
    pinned_acp.x = 24.0;
    pinned_acp.y = 64.0;

    let mut archived_acp = active_acp.clone();
    archived_acp.session_id = "acp-archived".into();
    archived_acp.archived = true;
    archived_acp.archived_at = Some(2000);
    archived_acp.visible = false;
    archived_acp.x = 900.0;
    archived_acp.y = 900.0;

    store
        .upsert_acp_session(&active_acp)
        .expect("upsert active acp");
    store
        .upsert_acp_session(&pinned_acp)
        .expect("upsert pinned acp");
    store
        .upsert_acp_session(&archived_acp)
        .expect("upsert archived acp");

    active_acp.x = -360.0;

    for strategy in ["grid", "masonry", "focus"] {
        let mut rx = bus.subscribe();
        let resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(201)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_auto_layout",
                    "arguments": { "canvasId": "default", "strategy": strategy, "columns": 2 }
                }),
            })
            .await;
        assert!(resp.error.is_none(), "strategy {strategy} failed");
        let sc = &resp.result.expect("auto layout result")["structuredContent"];
        assert_eq!(sc["count"], 2);
        assert_eq!(sc["items"].as_array().expect("items").len(), 1);
        assert_eq!(sc["acpItems"].as_array().expect("acpItems").len(), 1);
        assert_eq!(sc["acpItems"][0]["widgetId"], "acp-unpinned");

        let boxes: Vec<RenderedBox> = sc["renderedBoxes"]
            .as_array()
            .expect("renderedBoxes")
            .iter()
            .map(|entry| {
                serde_json::from_value::<RenderedLayoutEntry>(entry.clone())
                    .expect("rendered layout entry")
                    .rendered_box
            })
            .collect();
        assert_eq!(boxes.len(), 2);
        let a = &boxes[0];
        let b = &boxes[1];
        let overlap_x = a.x < b.x + b.width && b.x < a.x + a.width;
        let overlap_y = a.y < b.y + b.height && b.y < a.y + a.height;
        assert!(!(overlap_x && overlap_y), "cards overlapped in {strategy}");

        let updated_active = store
            .get_acp_session("acp-unpinned")
            .expect("get active")
            .expect("exists");
        assert!(updated_active.x >= 60.0 && updated_active.y >= 80.0);

        let untouched_pinned = store
            .get_acp_session("acp-pinned")
            .expect("get pinned")
            .expect("exists");
        assert!(untouched_pinned.pinned);
        assert_eq!(untouched_pinned.x, 24.0);
        assert_eq!(untouched_pinned.y, 64.0);

        let untouched_archived = store
            .get_acp_session("acp-archived")
            .expect("get archived")
            .expect("exists");
        assert!(untouched_archived.archived);
        assert_eq!(untouched_archived.x, 900.0);
        assert_eq!(untouched_archived.y, 900.0);

        let evt1 = rx.try_recv().expect("hub.layout.updated");
        assert_eq!(evt1.topic, "hub.layout.updated");
        let evt2 = rx.try_recv().expect("hub.acp.updated");
        assert_eq!(evt2.topic, "hub.acp.updated");
    }
}

#[tokio::test]
async fn mcp_acp_spawn_inherits_global_default_permission_mode_and_allows_explicit_override() {
    use hub_contracts::acp::AcpPermissionMode;
    use hub_contracts::desktop::DefaultAcpPermissionMode;

    let (store, mcp, _bus) = test_mcp_server_with_store();
    let tmp_dir = std::env::temp_dir().join(format!(
        "pulse-hub-test-acp-spawn-perm-{}",
        EventBus::now_ms()
    ));
    std::fs::create_dir_all(&tmp_dir).expect("mkdir");
    let cwd_str = tmp_dir.to_string_lossy().to_string();

    // 1. Out-of-the-box default is Ask
    let default_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(20)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp.spawn",
                "arguments": {
                    "title": "Default Ask",
                    "engine": "claude",
                    "cwd": cwd_str
                }
            }),
        })
        .await;
    assert!(default_resp.error.is_none());
    let sid_default = default_resp.result.expect("res")["structuredContent"]["sessionId"]
        .as_str()
        .expect("sid")
        .to_string();
    assert_eq!(
        store
            .get_acp_session(&sid_default)
            .expect("get")
            .expect("some")
            .permission_mode,
        AcpPermissionMode::Ask
    );

    // 2. Global default = Plan -> omitted permissionMode inherits ReadOnly
    store
        .save_desktop_settings(
            &DesktopSettings {
                default_acp_permission_mode: DefaultAcpPermissionMode::Plan,
                ..DesktopSettings::default()
            },
            EventBus::now_ms(),
        )
        .expect("save Plan default");

    let plan_inherited_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(21)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp.spawn",
                "arguments": {
                    "title": "Inherited Plan",
                    "engine": "codex",
                    "cwd": cwd_str
                }
            }),
        })
        .await;
    assert!(plan_inherited_resp.error.is_none());
    let sid_plan = plan_inherited_resp.result.expect("res")["structuredContent"]["sessionId"]
        .as_str()
        .expect("sid")
        .to_string();
    assert_eq!(
        store
            .get_acp_session(&sid_plan)
            .expect("get")
            .expect("some")
            .permission_mode,
        AcpPermissionMode::ReadOnly
    );

    // 3. Explicit permissionMode="auto_allow" overrides global Plan default
    let override_auto_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(22)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp.spawn",
                "arguments": {
                    "title": "Explicit Auto",
                    "engine": "claude",
                    "cwd": cwd_str,
                    "permissionMode": "auto_allow"
                }
            }),
        })
        .await;
    assert!(override_auto_resp.error.is_none());
    let sid_auto = override_auto_resp.result.expect("res")["structuredContent"]["sessionId"]
        .as_str()
        .expect("sid")
        .to_string();
    assert_eq!(
        store
            .get_acp_session(&sid_auto)
            .expect("get")
            .expect("some")
            .permission_mode,
        AcpPermissionMode::AutoSession
    );

    // 4. Global default = AutoAllow -> omitted inherits AutoSession; explicit "ask" overrides
    store
        .save_desktop_settings(
            &DesktopSettings {
                default_acp_permission_mode: DefaultAcpPermissionMode::AutoAllow,
                ..DesktopSettings::default()
            },
            EventBus::now_ms(),
        )
        .expect("save AutoAllow default");

    let auto_inherited_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(23)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp.spawn",
                "arguments": {
                    "title": "Inherited Auto",
                    "engine": "opencode",
                    "cwd": cwd_str
                }
            }),
        })
        .await;
    assert!(auto_inherited_resp.error.is_none());
    let sid_auto_inh = auto_inherited_resp.result.expect("res")["structuredContent"]["sessionId"]
        .as_str()
        .expect("sid")
        .to_string();
    assert_eq!(
        store
            .get_acp_session(&sid_auto_inh)
            .expect("get")
            .expect("some")
            .permission_mode,
        AcpPermissionMode::AutoSession
    );

    let override_ask_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(24)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp.spawn",
                "arguments": {
                    "title": "Explicit Ask",
                    "engine": "claude",
                    "cwd": cwd_str,
                    "permissionMode": "ask"
                }
            }),
        })
        .await;
    assert!(override_ask_resp.error.is_none());
    let sid_ask = override_ask_resp.result.expect("res")["structuredContent"]["sessionId"]
        .as_str()
        .expect("sid")
        .to_string();
    assert_eq!(
        store
            .get_acp_session(&sid_ask)
            .expect("get")
            .expect("some")
            .permission_mode,
        AcpPermissionMode::Ask
    );

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn mcp_acp_spawn_places_children_adjacent_to_parent_and_emits_dispatch_pulses() {
    use hub_contracts::canvas::CanvasLayoutItem;
    use std::time::Duration;
    use widget_pkg::{ActionSpec, WidgetSize};

    let (store, mcp, bus) = test_mcp_server_with_store();
    let mut rx = bus.subscribe();
    let tmp_dir =
        std::env::temp_dir().join(format!("pulse-hub-test-acp-lineage-{}", EventBus::now_ms()));
    std::fs::create_dir_all(&tmp_dir).expect("mkdir");
    let cwd_str = tmp_dir.to_string_lossy().to_string();

    // Create parent card at (60, 80) -> outer renderedBox (60, 80, 362x472)
    let parent_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(101)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Coordinator",
                    "engine": "claude",
                    "cwd": cwd_str
                }
            }),
        })
        .await;
    assert!(parent_resp.error.is_none());
    let parent_out = &parent_resp.result.expect("parent res")["structuredContent"];
    let parent_id = parent_out["sessionId"].as_str().expect("pid").to_string();
    assert_eq!(parent_out["layout"]["x"], 60.0);
    assert_eq!(parent_out["layout"]["y"], 80.0);

    // Move parent to custom coordinates (120, 140) to prove children anchor to parent's real position
    store
        .update_acp_session_layout(
            &CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: parent_id.clone(),
                x: 120.0,
                y: 140.0,
                w: 360,
                h: 280,
                visible: true,
                z_index: 1,
                pinned: false,
            },
            EventBus::now_ms(),
        )
        .expect("move parent");

    // Child 1 -> right of parent: 120 + 362 + 24 = 506 -> snapped 520, y = 140
    let c1_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(102)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Worker 1",
                    "engine": "codex",
                    "cwd": cwd_str,
                    "parentSessionId": parent_id
                }
            }),
        })
        .await;
    assert!(c1_resp.error.is_none());
    let c1_out = &c1_resp.result.expect("c1 res")["structuredContent"];
    let c1_id = c1_out["sessionId"].as_str().expect("c1 id").to_string();
    assert_eq!(c1_out["layout"]["x"], 520.0);
    assert_eq!(c1_out["layout"]["y"], 140.0);

    // Child 2 -> stacks below Child 1 along right column: 140 + 472 + 24 = 636 -> snapped 640
    let c2_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(103)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Worker 2",
                    "engine": "codex",
                    "cwd": cwd_str,
                    "parentSessionId": parent_id
                }
            }),
        })
        .await;
    assert!(c2_resp.error.is_none());
    let c2_out = &c2_resp.result.expect("c2 res")["structuredContent"];
    assert_eq!(c2_out["layout"]["x"], 520.0);
    assert_eq!(c2_out["layout"]["y"], 640.0);

    // Verify hub.acp.dispatched event was emitted on acp_spawn with parentSessionId
    let mut saw_spawn_dispatch = false;
    while let Ok(Ok(evt)) = tokio::time::timeout(Duration::from_millis(80), rx.recv()).await {
        if evt.topic == "hub.acp.dispatched"
            && evt.payload["action"] == "acp_spawn"
            && evt.payload["sourceSessionId"] == parent_id
            && evt.payload["targetSessionId"] == c1_id
        {
            saw_spawn_dispatch = true;
            break;
        }
    }
    assert!(
        saw_spawn_dispatch,
        "expected hub.acp.dispatched on acp_spawn with parentSessionId"
    );

    // Test acp_send emits hub.acp.dispatched from parent -> child
    let pool_cfg_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(104)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_send",
                "arguments": {
                    "sessionId": c1_id,
                    "prompt": "Run checks",
                    "source": parent_id
                }
            }),
        })
        .await;
    assert!(pool_cfg_resp.error.is_none());

    let mut saw_send_dispatch = false;
    while let Ok(Ok(evt)) = tokio::time::timeout(Duration::from_millis(80), rx.recv()).await {
        if evt.topic == "hub.acp.dispatched"
            && evt.payload["action"] == "acp_send"
            && evt.payload["sourceSessionId"] == parent_id
            && evt.payload["targetSessionId"] == c1_id
        {
            saw_send_dispatch = true;
            break;
        }
    }
    assert!(
        saw_send_dispatch,
        "expected hub.acp.dispatched on acp_send with source"
    );

    // Test right-blocked fallback on a separate canvas with an unrelated widget occupying parent's right slot
    store
        .create_canvas("ops", "Ops")
        .expect("create ops canvas");
    let ops_parent_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(105)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "canvasId": "ops",
                    "title": "Ops Lead",
                    "engine": "claude",
                    "cwd": cwd_str
                }
            }),
        })
        .await;
    assert!(ops_parent_resp.error.is_none());
    let ops_parent_id = ops_parent_resp.result.expect("ops parent")["structuredContent"]
        ["sessionId"]
        .as_str()
        .expect("ops pid")
        .to_string();

    // Place a widget with actions right beside ops_parent at (460, 80)
    let mut blocker_widget = make_context_test_widget(
        "ops-blocker",
        "Blocker",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    blocker_widget.manifest.default_size = WidgetSize { w: 320, h: 180 };
    blocker_widget
        .manifest
        .permissions
        .network
        .push("127.0.0.1:4820".into());
    blocker_widget.manifest.actions.push(ActionSpec {
        id: "ping".into(),
        label: "Ping".into(),
        action_type: "http_webhook".into(),
        url: "http://127.0.0.1:4820/api/v1/health".into(),
        method: "GET".into(),
        ..ActionSpec::default()
    });
    store
        .upsert_widget(&blocker_widget, 100)
        .expect("upsert widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "ops".into(),
            widget_id: "ops-blocker".into(),
            x: 460.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("upsert blocker layout");

    // Spawn child on ops canvas -> right slot is blocked by ops-blocker -> falls back directly below parent (60, 580)
    let ops_child_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(106)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "canvasId": "ops",
                    "title": "Ops Worker",
                    "engine": "codex",
                    "cwd": cwd_str,
                    "parentSessionId": ops_parent_id
                }
            }),
        })
        .await;
    assert!(ops_child_resp.error.is_none());
    let ops_child_out = &ops_child_resp.result.expect("ops child")["structuredContent"];
    assert_eq!(ops_child_out["layout"]["x"], 60.0);
    assert_eq!(ops_child_out["layout"]["y"], 580.0);

    // Cross-canvas parent falls back to standard non-overlapping slot on target canvas (does not use default canvas parent coords)
    let cross_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(107)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "canvasId": "ops",
                    "title": "Cross Worker",
                    "engine": "codex",
                    "cwd": cwd_str,
                    "parentSessionId": parent_id
                }
            }),
        })
        .await;
    assert!(cross_resp.error.is_none());
    let cross_box =
        &cross_resp.result.expect("cross")["structuredContent"]["layout"]["renderedBox"];
    let cx = cross_box["x"].as_f64().expect("cx");
    let cy = cross_box["y"].as_f64().expect("cy");
    let cw = cross_box["width"].as_f64().expect("cw");
    let ch = cross_box["height"].as_f64().expect("ch");
    // Must not overlap ops-blocker (460, 80, 322x252), ops_parent (60, 80, 362x472), or ops_child (60, 580, 362x472)
    for (ox, oy, ow, oh) in [
        (60.0_f64, 80.0_f64, 362.0_f64, 472.0_f64),
        (460.0_f64, 80.0_f64, 322.0_f64, 252.0_f64),
        (60.0_f64, 580.0_f64, 362.0_f64, 472.0_f64),
    ] {
        let overlap_x = cx < ox + ow && cx + cw > ox;
        let overlap_y = cy < oy + oh && cy + ch > oy;
        assert!(
            !(overlap_x && overlap_y),
            "cross child overlapped existing card"
        );
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[tokio::test]
async fn mcp_acp_list_hides_persisted_empty_drawer_without_live_cache() {
    let store = StateStore::open_in_memory().expect("store");
    let resolver = Arc::new(EncryptedSqliteSecretResolver::new(store.clone(), [9u8; 32]));
    let proxy = NetworkProxy::new(resolver).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    // Persisted idle drawer row only in SQLite (not registered in AcpLiveStore yet)
    store
        .upsert_acp_session(&AcpSessionCardRecord {
            session_id: ACP_DRAWER_SESSION_ID.into(),
            canvas_id: "default".into(),
            title: "Claude Code · repo".into(),
            engine: "claude".into(),
            command: None,
            args: Vec::new(),
            cwd: "/tmp".into(),
            remote_session_id: None,
            model: None,
            system_prompt: None,
            parent_session_id: None,
            model_id: None,
            available_models: Vec::new(),
            model_switch_supported: true,
            thought_level: None,
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: false,
            permission_mode: hub_contracts::acp::AcpPermissionMode::Ask,
            auto_deliver_artifacts: false,
            observer_paused: false,
            prompt_capabilities: None,
            timeline: Vec::new(),
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived_at: None,
            archived: false,
            x: 0.0,
            y: 0.0,
            w: 360,
            h: 280,
            visible: false,
            z_index: 0,
            pinned: false,
            status: AcpSessionStatus::Idle,
            last_error: None,
            created_at: 1000,
            updated_at: 1000,
        })
        .expect("persist empty drawer");

    let mcp = test_mcp_server_from_bus(&store, &bus, std::env::temp_dir(), "tok-drawer-sqlite");
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_list",
                "arguments": {}
            }),
        })
        .await;
    assert!(resp.error.is_none());
    let sessions = resp.result.expect("res")["structuredContent"]["sessions"]
        .as_array()
        .expect("sessions array")
        .clone();
    assert!(
        sessions
            .iter()
            .all(|s| s["sessionId"].as_str() != Some(ACP_DRAWER_SESSION_ID)),
        "empty idle persisted acp-drawer must remain hidden when not loaded into live cache: {sessions:?}"
    );
}
