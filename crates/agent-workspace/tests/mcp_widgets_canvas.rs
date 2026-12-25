mod common;

use agent_workspace::*;
use common::{test_mcp_server, test_mcp_server_with_store, test_services, StubVerifier};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::bus::WidgetVerifyResult;
use hub_store::StateStore;
use serde_json::json;
use std::sync::{Arc, Mutex};
use widget_pkg::{
    compute_rendered_box, ActionSpec, RendererKind, WidgetManifest, WidgetPackage,
    WidgetPermissions, WidgetSize,
};

#[tokio::test]
async fn mcp_write_verify_list_export_and_delete_guardrail() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.radar".into(),
            name: "Radar".into(),
            version: "0.1.0".into(),
            author: "agent:acp".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["ci.build".into()],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: Some(
            "export function onEvent(e, s) { return { ...s, last: e.payload }; }".into(),
        ),
        view_js: "export function render(ctx, s) { return false; }".into(),
        view_html: None,
    };

    // 1. Verify
    let verify_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_verify", "arguments": { "package": pkg } }),
        })
        .await;
    assert!(verify_resp.error.is_none());
    let verify_sc = &verify_resp.result.expect("result")["structuredContent"];
    assert_eq!(verify_sc["passed"], true);
    assert_eq!(verify_sc["withinFrameBudget"], true);

    // 2. Write
    let write_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_write", "arguments": { "package": pkg } }),
        })
        .await;
    assert!(write_resp.error.is_none());
    assert_eq!(store.list_widgets().expect("list").len(), 1);

    // 3. Export .pulsewidget
    let export_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_export", "arguments": { "id": "com.pulsehub.radar" } }),
        })
        .await;
    assert!(export_resp.error.is_none());

    // 4. Delete without confirmation MUST fail
    let delete_unconfirmed = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_delete", "arguments": { "id": "com.pulsehub.radar", "confirmed": false } }),
        })
        .await;
    assert!(delete_unconfirmed.error.is_some());

    // 5. Delete with confirmation succeeds
    let delete_ok = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_delete", "arguments": { "id": "com.pulsehub.radar", "confirmed": true } }),
        })
        .await;
    assert!(delete_ok.error.is_none());
    assert!(store.list_widgets().expect("list").is_empty());
}

#[tokio::test]
async fn mcp_widget_verify_returns_structured_error_for_static_violation_and_feeds_bus_sample() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    bus.publish(
        "ci.build",
        json!({ "build": 77, "status": "ok" }),
        "push:http",
    );

    let verifier = Arc::new(StubVerifier {
        captured: Mutex::new(Vec::new()),
        result: WidgetVerifyResult {
            passed: true,
            valid: true,
            id: String::new(),
            frame_duration_ms: 0.9,
            within_frame_budget: true,
            runtime_error: None,
            warning: None,
            static_passed: true,
            sandbox_executed: true,
            logic_duration_ms: Some(0.2),
            needs_next_frame: Some(true),
        },
    });
    let export_dir = std::env::temp_dir().join("pulse-hub-test-exports");
    let services = test_services(&store, &bus, &export_dir, "mcp-tok");
    let mcp = McpServer::new(
        services,
        bus,
        McpConfig::new(export_dir, "mcp-tok").with_verifier(verifier.clone()),
    );

    let unsafe_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.unsafe".into(),
            name: "Unsafe".into(),
            version: "0.1.0".into(),
            author: "agent".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 300, h: 160 },
            topics: vec!["ci.build".into()],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: Some("export function onEvent() { return eval('1+1'); }".into()),
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };

    let unsafe_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_verify", "arguments": { "package": unsafe_pkg } }),
        })
        .await;
    assert!(unsafe_resp.error.is_none());
    let sc = &unsafe_resp.result.expect("res")["structuredContent"];
    assert_eq!(sc["passed"], false);
    assert_eq!(sc["staticPassed"], false);
    assert!(sc["runtimeError"]
        .as_str()
        .unwrap_or_default()
        .contains("eval()"));
    assert!(verifier.captured.lock().expect("lock").is_empty());

    let valid_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.sample-feed".into(),
            name: "Feed".into(),
            version: "0.1.0".into(),
            author: "agent".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 300, h: 160 },
            topics: vec!["ci.build".into()],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: Some(
            "export function onEvent(e, s) { return { ...s, build: e.payload.build }; }".into(),
        ),
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };

    let valid_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(12)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_verify", "arguments": { "package": valid_pkg } }),
        })
        .await;
    assert!(valid_resp.error.is_none());
    let captured = verifier.captured.lock().expect("lock");
    assert_eq!(captured.len(), 1);
    assert_eq!(captured[0].sample_event.topic, "ci.build");
    assert_eq!(captured[0].sample_event.payload["build"], 77);
}

#[test]
fn acp_session_new_injects_pulse_hub_mcp_server() {
    let params = AcpClient::build_session_new_params(
        "/tmp/workspace",
        "http://127.0.0.1:4820/mcp",
        "sess-tok",
    );
    assert_eq!(params["cwd"], "/tmp/workspace");
    assert_eq!(params["mcpServers"][0]["name"], "pulse-hub");
    assert_eq!(params["mcpServers"][0]["url"], "http://127.0.0.1:4820/mcp");
    assert_eq!(
        params["mcpServers"][0]["headers"][0]["value"],
        "Bearer sess-tok"
    );
}

#[tokio::test]
async fn mcp_canvas_list_create_and_scoped_layout() {
    let (mcp, _bus) = test_mcp_server();

    // List canvases -> has default
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({ "name": "canvas_list", "arguments": {} }),
        })
        .await;
    assert!(list_resp.error.is_none());
    let canvases = &list_resp.result.expect("result")["structuredContent"]["canvases"];
    assert_eq!(canvases.as_array().expect("arr").len(), 1);
    assert_eq!(canvases[0]["id"], "default");

    // Create custom canvas
    let create_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({ "name": "canvas_create", "arguments": { "id": "ops", "name": "运维监控" } }),
        })
        .await;
    assert!(create_resp.error.is_none());
    assert_eq!(
        create_resp.result.expect("result")["structuredContent"]["canvas"]["id"],
        "ops"
    );

    // Place layout on 'ops' via top-level canvasId
    let layout_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(12)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_layout",
                "arguments": {
                    "canvasId": "ops",
                    "items": [{
                        "widgetId": "com.pulsehub.radar",
                        "x": 100.0,
                        "y": 120.0,
                        "w": 300,
                        "h": 180
                    }]
                }
            }),
        })
        .await;
    assert!(layout_resp.error.is_none());

    // Scoped widget_list on 'ops' returns 1 layout, 'default' returns 0
    let ops_list = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(13)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_list", "arguments": { "canvasId": "ops" } }),
        })
        .await;
    assert_eq!(
        ops_list.result.expect("res")["structuredContent"]["layouts"]
            .as_array()
            .expect("arr")
            .len(),
        1
    );

    let def_list = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(14)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_list", "arguments": { "canvasId": "default" } }),
        })
        .await;
    assert_eq!(
        def_list.result.expect("res")["structuredContent"]["layouts"]
            .as_array()
            .expect("arr")
            .len(),
        0
    );
}

#[tokio::test]
async fn mcp_auto_layout_arranges_widgets_without_overlap_and_broadcasts() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let mut rx = bus.subscribe();

    for i in 1..=4 {
        let pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: format!("com.pulsehub.card-{i}"),
                name: format!("Card {i}"),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::Schema,
                default_size: WidgetSize {
                    w: 300,
                    h: 160 + i * 20,
                },
                topics: vec![],
                sources: vec![],
                resolvers: vec![],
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
        store
            .upsert_widget(&pkg, EventBus::now_ms())
            .expect("upsert");
    }

    for strategy in ["grid", "masonry", "focus"] {
        let resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_auto_layout",
                    "arguments": { "strategy": strategy, "columns": 2 }
                }),
            })
            .await;
        assert!(
            resp.error.is_none(),
            "strategy {strategy} failed: {:?}",
            resp.error
        );

        let layouts = store.list_layouts().expect("layouts");
        assert_eq!(layouts.len(), 4);

        // Verify zero outer bounding-box overlap between any two cards
        let boxes: Vec<_> = layouts
            .iter()
            .map(|l| compute_rendered_box(l, None))
            .collect();
        for a in 0..boxes.len() {
            for b in (a + 1)..boxes.len() {
                let ba = &boxes[a];
                let bb = &boxes[b];
                let overlap_x = ba.x < bb.x + bb.width && bb.x < ba.x + ba.width;
                let overlap_y = ba.y < bb.y + bb.height && bb.y < ba.y + ba.height;
                assert!(
                    !(overlap_x && overlap_y),
                    "overlap detected in {strategy} between {} and {}",
                    layouts[a].widget_id,
                    layouts[b].widget_id
                );
            }
        }

        let evt = rx.try_recv().expect("hub.layout.updated broadcast");
        assert_eq!(evt.topic, "hub.layout.updated");
    }
}

#[tokio::test]
async fn mcp_exposes_outer_card_geometry_and_allows_overlapping_canvas_layout() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    let pkg_plain = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.plain".into(),
            name: "Plain Card".into(),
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
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };

    let pkg_actions = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.actioned".into(),
            name: "Actioned Card".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 300, h: 180 },
            topics: vec![],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions {
                network: vec!["127.0.0.1:4820".into()],
                commands: vec![],
                resolvers: vec![],
            },
            config_schema: json!({}),
            actions: vec![ActionSpec {
                id: "probe".into(),
                label: "探活".into(),
                action_type: "http_webhook".into(),
                url: "http://127.0.0.1:4820/api/v1/health".into(),
                method: "GET".into(),
                requires_confirm: false,
                headers: std::collections::HashMap::new(),
                ..ActionSpec::default()
            }],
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

    store
        .upsert_widget(&pkg_plain, EventBus::now_ms())
        .expect("upsert plain");
    store
        .upsert_widget(&pkg_actions, EventBus::now_ms())
        .expect("upsert actioned");

    // 1. tools/list documents inner content w/h vs outer renderedBox and spacing rules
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
        .expect("tools arr")
        .clone();
    let list_tool = tools
        .iter()
        .find(|t| t["name"] == "widget_list")
        .expect("widget_list tool");
    let layout_tool = tools
        .iter()
        .find(|t| t["name"] == "canvas_layout")
        .expect("canvas_layout tool");
    assert!(list_tool["description"]
        .as_str()
        .unwrap_or_default()
        .contains("renderedBox"));
    assert!(layout_tool["description"]
        .as_str()
        .unwrap_or_default()
        .contains("inner .widget-content"));
    assert!(layout_tool["description"]
        .as_str()
        .unwrap_or_default()
        .contains("Overlapping"));

    // 2. widget_read returns chrome metadata distinguishing actions vs no-actions
    let read_plain = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_read", "arguments": { "id": "com.pulsehub.plain" } }),
        })
        .await;
    let read_plain_sc = &read_plain.result.expect("plain read")["structuredContent"];
    assert_eq!(read_plain_sc["chrome"]["headerHeight"], 30.0);
    assert_eq!(read_plain_sc["chrome"]["actionBarHeight"], 0.0);
    assert_eq!(read_plain_sc["chrome"]["borderPx"], 2.0);

    let read_actions = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_read", "arguments": { "id": "com.pulsehub.actioned" } }),
        })
        .await;
    let read_actions_sc = &read_actions.result.expect("actions read")["structuredContent"];
    assert_eq!(read_actions_sc["chrome"]["headerHeight"], 30.0);
    assert_eq!(read_actions_sc["chrome"]["actionBarHeight"], 40.0);
    assert_eq!(read_actions_sc["chrome"]["borderPx"], 2.0);

    // 3. canvas_layout returns computed renderedBoxes in a single round trip
    let layout_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_layout",
                "arguments": {
                    "items": [
                        { "widgetId": "com.pulsehub.actioned", "x": 60.0, "y": 80.0, "w": 300, "h": 180 },
                        { "widgetId": "com.pulsehub.plain", "x": 60.0, "y": 360.0, "w": 320, "h": 180 }
                    ]
                }
            }),
        })
        .await;
    assert!(layout_resp.error.is_none());
    let layout_sc = &layout_resp.result.expect("layout res")["structuredContent"];
    assert_eq!(layout_sc["ok"], true);
    assert_eq!(layout_sc["count"], 2);
    let boxes = layout_sc["renderedBoxes"]
        .as_array()
        .expect("renderedBoxes");
    assert_eq!(boxes.len(), 2);
    // Actioned card: w=300+2=302, h=180+30+40+2=252
    assert_eq!(boxes[0]["renderedBox"]["width"], 302.0);
    assert_eq!(boxes[0]["renderedBox"]["height"], 252.0);
    assert_eq!(boxes[0]["chrome"]["actionBarHeight"], 40.0);
    // Plain card: w=320+2=322, h=180+30+0+2=212
    assert_eq!(boxes[1]["renderedBox"]["width"], 322.0);
    assert_eq!(boxes[1]["renderedBox"]["height"], 212.0);
    assert_eq!(boxes[1]["chrome"]["actionBarHeight"], 0.0);

    // 4. widget_list exposes canvasGeometry + backward-compatible widgets/layouts + renderedBoxes
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_list", "arguments": { "canvasId": "default" } }),
        })
        .await;
    assert!(list_resp.error.is_none());
    let list_sc = &list_resp.result.expect("list res")["structuredContent"];
    assert_eq!(list_sc["widgets"].as_array().expect("widgets").len(), 2);
    assert_eq!(list_sc["layouts"].as_array().expect("layouts").len(), 2);
    assert_eq!(list_sc["canvasGeometry"]["safeOriginX"], 60.0);
    assert_eq!(list_sc["canvasGeometry"]["safeOriginY"], 80.0);
    assert_eq!(list_sc["canvasGeometry"]["recommendedGap"], 24.0);
    assert_eq!(list_sc["canvasGeometry"]["gridSnap"], 20.0);
    assert_eq!(list_sc["canvasGeometry"]["headerHeight"], 30.0);
    assert_eq!(list_sc["canvasGeometry"]["defaultActionBarHeight"], 40.0);
    assert_eq!(list_sc["canvasGeometry"]["frameBorderPx"], 2.0);
    let list_boxes = list_sc["renderedBoxes"]
        .as_array()
        .expect("list renderedBoxes");
    assert_eq!(list_boxes.len(), 2);
    assert_eq!(list_boxes[0]["renderedBox"]["height"], 252.0);
    assert_eq!(list_boxes[1]["renderedBox"]["height"], 212.0);

    // 5. Intentional overlapping placement in canvas_layout MUST succeed without coordinate mutation
    let overlap_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(6)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_layout",
                "arguments": {
                    "items": [
                        { "widgetId": "com.pulsehub.actioned", "x": 100.0, "y": 100.0, "w": 300, "h": 180 },
                        { "widgetId": "com.pulsehub.plain", "x": 140.0, "y": 140.0, "w": 320, "h": 180 }
                    ]
                }
            }),
        })
        .await;
    assert!(overlap_resp.error.is_none());
    let overlap_sc = &overlap_resp.result.expect("overlap res")["structuredContent"];
    assert_eq!(overlap_sc["renderedBoxes"][0]["renderedBox"]["x"], 100.0);
    assert_eq!(overlap_sc["renderedBoxes"][0]["renderedBox"]["y"], 100.0);
    assert_eq!(overlap_sc["renderedBoxes"][1]["renderedBox"]["x"], 140.0);
    assert_eq!(overlap_sc["renderedBoxes"][1]["renderedBox"]["y"], 140.0);
    let persisted = store.list_layouts_for_canvas("default").expect("persisted");
    assert_eq!(
        persisted
            .iter()
            .find(|l| l.widget_id == "com.pulsehub.plain")
            .expect("plain")
            .y,
        140.0
    );

    // 6. compute_auto_layout accounts for actionBarHeight and frameBorderPx so actioned cards never overlap
    for strategy in ["grid", "masonry", "focus"] {
        let auto_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(7)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_auto_layout",
                    "arguments": { "strategy": strategy, "columns": 1 }
                }),
            })
            .await;
        assert!(auto_resp.error.is_none());
        let auto_sc = &auto_resp.result.expect("auto res")["structuredContent"];
        let auto_boxes = auto_sc["renderedBoxes"].as_array().expect("auto boxes");
        assert_eq!(auto_boxes.len(), 2);
        let b0 = &auto_boxes[0]["renderedBox"];
        let b1 = &auto_boxes[1]["renderedBox"];
        let x0 = b0["x"].as_f64().expect("x0");
        let y0 = b0["y"].as_f64().expect("y0");
        let w0 = b0["width"].as_f64().expect("w0");
        let h0 = b0["height"].as_f64().expect("h0");
        let x1 = b1["x"].as_f64().expect("x1");
        let y1 = b1["y"].as_f64().expect("y1");
        let w1 = b1["width"].as_f64().expect("w1");
        let h1 = b1["height"].as_f64().expect("h1");
        let ox = x0 < x1 + w1 && x1 < x0 + w0;
        let oy = y0 < y1 + h1 && y1 < y0 + h0;
        assert!(
            !(ox && oy),
            "auto_layout {strategy} overlapped actioned cards: b0={b0}, b1={b1}"
        );
    }
}

#[tokio::test]
async fn mcp_supports_html_sandbox_write_read_verify_and_export() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.html-mcp".into(),
            name: "HTML Micro App".into(),
            version: "0.1.0".into(),
            author: "agent:acp".into(),
            renderer: RendererKind::HtmlSandbox,
            default_size: WidgetSize { w: 360, h: 260 },
            topics: vec!["focus.timer".into()],
            sources: vec![],
            resolvers: vec![],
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
        view_js: String::new(),
        view_html: Some("<div>Interactive Micro App</div>".into()),
    };

    let verify_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(20)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_verify", "arguments": { "package": pkg } }),
        })
        .await;
    assert!(verify_resp.error.is_none());
    assert_eq!(
        verify_resp.result.expect("verify")["structuredContent"]["passed"],
        true
    );

    let write_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(21)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_write", "arguments": { "package": pkg } }),
        })
        .await;
    assert!(write_resp.error.is_none());

    let read_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(22)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_read", "arguments": { "id": "com.pulsehub.html-mcp" } }),
        })
        .await;
    let read_pkg: WidgetPackage = serde_json::from_value(
        read_resp.result.expect("read")["structuredContent"]["widget"].clone(),
    )
    .expect("deserialize read html-sandbox widget");
    assert_eq!(read_pkg, pkg);

    let export_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(23)),
            method: "tools/call".into(),
            params: json!({ "name": "widget_export", "arguments": { "id": "com.pulsehub.html-mcp" } }),
        })
        .await;
    let zip_path = export_resp.result.expect("export")["structuredContent"]["path"]
        .as_str()
        .expect("path")
        .to_string();
    let bytes = std::fs::read(&zip_path).expect("read exported zip");
    let restored = WidgetPackage::import_zip_bytes(&bytes).expect("reimport html zip");
    assert_eq!(restored, pkg);
    assert!(store
        .get_widget("com.pulsehub.html-mcp")
        .expect("db")
        .is_some());
}

#[tokio::test]
async fn mcp_tools_list_uses_canonical_underscore_names_and_valid_schemas() {
    let (mcp, _bus) = test_mcp_server();

    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(list_resp.error.is_none());
    let tools = list_resp.result.expect("tools/list")["tools"]
        .as_array()
        .expect("tools array")
        .clone();

    let expected_names = [
        "topic_list",
        "topic_inspect",
        "widget_list",
        "widget_read",
        "widget_write",
        "widget_verify",
        "widget_export",
        "widget_delete",
        "canvas_list",
        "canvas_create",
        "canvas_layout",
        "canvas_auto_layout",
        "canvas_context",
        "canvas_deliver",
        "canvas_rich_patch",
        "canvas_graph_patch",
        "canvas_graph_read",
        "ui_ask",
        "ui_present",
        "acp_list",
        "acp_read",
        "acp_spawn",
        "acp_send",
        "acp_cancel",
        "acp_archive",
        "acp_delete",
        "rule_list",
        "rule_upsert",
        "rule_delete",
        "schedule_list",
        "schedule_upsert",
        "schedule_delete",
    ];

    let actual_names: Vec<&str> = tools
        .iter()
        .map(|t| t["name"].as_str().expect("tool name string"))
        .collect();
    assert_eq!(actual_names.len(), expected_names.len());
    for expected in expected_names {
        assert!(
            actual_names.contains(&expected),
            "missing canonical tool '{expected}' in tools/list"
        );
    }

    for tool in &tools {
        let name = tool["name"].as_str().expect("name");
        assert!(
            !name.contains('.'),
            "tools/list must not advertise dotted name: {name}"
        );
        let agy_prefixed = format!("mcp_pulse-hub_{name}");
        assert!(
            agy_prefixed.len() <= 64
                && agy_prefixed
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'),
            "tool name '{agy_prefixed}' violates AGY regex ^[a-zA-Z0-9_-]{{1,64}}$"
        );
        let schema = tool["inputSchema"]
            .as_object()
            .unwrap_or_else(|| panic!("inputSchema for '{name}' must be an object"));
        assert_eq!(
            schema.get("type").and_then(|v| v.as_str()),
            Some("object"),
            "inputSchema.type for '{name}' must be 'object'"
        );
        assert!(
            schema.get("properties").is_some_and(|v| v.is_object()),
            "inputSchema.properties for '{name}' must be an object"
        );
    }
}

#[tokio::test]
async fn mcp_dispatch_tool_supports_legacy_dotted_aliases_and_null_arguments() {
    let (mcp, _bus) = test_mcp_server();

    for dotted in [
        "topic.list",
        "widget.list",
        "canvas.list",
        "canvas.context",
        "acp.list",
    ] {
        let resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(100)),
                method: "tools/call".into(),
                params: json!({ "name": dotted, "arguments": null }),
            })
            .await;
        assert!(
            resp.error.is_none(),
            "legacy alias '{dotted}' should still dispatch cleanly, got: {:?}",
            resp.error
        );
    }

    let present_alias = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(101)),
            method: "tools/call".into(),
            params: json!({
                "name": "ui.present",
                "arguments": {
                    "cardId": "alias-present-1",
                    "title": "Legacy alias check"
                }
            }),
        })
        .await;
    assert!(
        present_alias.error.is_none(),
        "ui.present alias failed: {:?}",
        present_alias.error
    );

    let unknown_alias = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(102)),
            method: "tools/call".into(),
            params: json!({ "name": "unknown.tool", "arguments": {} }),
        })
        .await;
    let err = unknown_alias.error.expect("unknown dotted tool must fail");
    assert!(err.message.contains("unknown.tool"));
}
