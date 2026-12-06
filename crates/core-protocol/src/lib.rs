pub mod acp;
pub mod layout;
pub mod mcp;

pub use acp::{
    detect_available_agents, extract_structured_json, infer_acp_engine, infer_turn_finished_status,
    resolve_agent_command_for_engine, resolve_command_path, run_acp_prompt_once, AcpAgentConfig,
    AcpClient, AcpClientOptions, AcpError, AcpEvent, AcpPromptRunOutput, AcpRunOutcome,
    AcpSessionEvent, AcpSessionPool, AcpSessionSpec, AcpSessionStatusInfo, DetectedAcpAgent,
};
pub use layout::{
    compute_auto_layout, compute_card_chrome, compute_rendered_box, compute_rendered_layout_entry,
    AutoLayoutStrategy, CanvasGeometry, CardChromeMetrics, RenderedBox, RenderedLayoutEntry,
};
pub use mcp::{
    build_mcp_router, JsonRpcRequest, JsonRpcResponse, McpError, McpServer, SandboxVerifier,
};

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use core_bus::{EventBus, MemorySecretResolver, NetworkProxy, StateStore};
    use serde_json::json;
    use std::sync::{Arc, Mutex};
    use widget_pkg::{
        ActionSpec, HitlAskStatus, HitlAskSubmission, HitlPresentStatus, RendererKind,
        SandboxVerifyRequest, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
        WidgetVerifyResult,
    };

    struct StubVerifier {
        captured: Mutex<Vec<SandboxVerifyRequest>>,
        result: WidgetVerifyResult,
    }

    #[async_trait]
    impl SandboxVerifier for StubVerifier {
        async fn verify(&self, req: SandboxVerifyRequest) -> WidgetVerifyResult {
            let id = req.package.manifest.id.clone();
            self.captured.lock().expect("lock").push(req);
            let mut out = self.result.clone();
            out.id = id;
            out
        }
    }

    fn test_mcp_server() -> (McpServer, EventBus) {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let export_dir = std::env::temp_dir().join("pulse-hub-test-exports");
        let verifier = Arc::new(StubVerifier {
            captured: Mutex::new(Vec::new()),
            result: WidgetVerifyResult {
                passed: true,
                valid: true,
                id: String::new(),
                frame_duration_ms: 0.42,
                within_frame_budget: true,
                runtime_error: None,
                warning: None,
                static_passed: true,
                sandbox_executed: true,
                logic_duration_ms: Some(0.18),
                needs_next_frame: Some(false),
            },
        });
        let mcp = McpServer::with_verifier(bus.clone(), export_dir, "mcp-tok".into(), verifier);
        (mcp, bus)
    }

    #[tokio::test]
    async fn mcp_write_verify_list_export_and_delete_guardrail() {
        let (mcp, bus) = test_mcp_server();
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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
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
                params: json!({ "name": "widget.verify", "arguments": { "package": pkg } }),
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
                params: json!({ "name": "widget.write", "arguments": { "package": pkg } }),
            })
            .await;
        assert!(write_resp.error.is_none());
        assert_eq!(bus.store().list_widgets().expect("list").len(), 1);

        // 3. Export .pulsewidget
        let export_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(3)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.export", "arguments": { "id": "com.pulsehub.radar" } }),
            })
            .await;
        assert!(export_resp.error.is_none());

        // 4. Delete without confirmation MUST fail
        let delete_unconfirmed = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(4)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.delete", "arguments": { "id": "com.pulsehub.radar", "confirmed": false } }),
            })
            .await;
        assert!(delete_unconfirmed.error.is_some());

        // 5. Delete with confirmation succeeds
        let delete_ok = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(5)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.delete", "arguments": { "id": "com.pulsehub.radar", "confirmed": true } }),
            })
            .await;
        assert!(delete_ok.error.is_none());
        assert!(bus.store().list_widgets().expect("list").is_empty());
    }

    #[tokio::test]
    async fn mcp_widget_verify_returns_structured_error_for_static_violation_and_feeds_bus_sample()
    {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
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
        let mcp = McpServer::with_verifier(
            bus,
            std::env::temp_dir().join("pulse-hub-test-exports"),
            "mcp-tok".into(),
            verifier.clone(),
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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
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
                params: json!({ "name": "widget.verify", "arguments": { "package": unsafe_pkg } }),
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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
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
                params: json!({ "name": "widget.verify", "arguments": { "package": valid_pkg } }),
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
                params: json!({ "name": "canvas.list", "arguments": {} }),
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
                params: json!({ "name": "canvas.create", "arguments": { "id": "ops", "name": "运维监控" } }),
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
                    "name": "canvas.layout",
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

        // Scoped widget.list on 'ops' returns 1 layout, 'default' returns 0
        let ops_list = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(13)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.list", "arguments": { "canvasId": "ops" } }),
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
                params: json!({ "name": "widget.list", "arguments": { "canvasId": "default" } }),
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
        let (mcp, bus) = test_mcp_server();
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
                    permissions: WidgetPermissions::default(),
                    config_schema: json!({}),
                    actions: vec![],
                    notification_presets: vec![],
                },
                logic_js: None,
                view_js: "export function render() { return false; }".into(),
                view_html: None,
            };
            bus.store()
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
                        "name": "canvas.auto_layout",
                        "arguments": { "strategy": strategy, "columns": 2 }
                    }),
                })
                .await;
            assert!(
                resp.error.is_none(),
                "strategy {strategy} failed: {:?}",
                resp.error
            );

            let layouts = bus.store().list_layouts().expect("layouts");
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
        let (mcp, bus) = test_mcp_server();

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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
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
                permissions: WidgetPermissions {
                    network: vec!["127.0.0.1:4820".into()],
                    commands: vec![],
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
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        bus.store()
            .upsert_widget(&pkg_plain, EventBus::now_ms())
            .expect("upsert plain");
        bus.store()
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
            .find(|t| t["name"] == "widget.list")
            .expect("widget.list tool");
        let layout_tool = tools
            .iter()
            .find(|t| t["name"] == "canvas.layout")
            .expect("canvas.layout tool");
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

        // 2. widget.read returns chrome metadata distinguishing actions vs no-actions
        let read_plain = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.read", "arguments": { "id": "com.pulsehub.plain" } }),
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
                params: json!({ "name": "widget.read", "arguments": { "id": "com.pulsehub.actioned" } }),
            })
            .await;
        let read_actions_sc = &read_actions.result.expect("actions read")["structuredContent"];
        assert_eq!(read_actions_sc["chrome"]["headerHeight"], 30.0);
        assert_eq!(read_actions_sc["chrome"]["actionBarHeight"], 40.0);
        assert_eq!(read_actions_sc["chrome"]["borderPx"], 2.0);

        // 3. canvas.layout returns computed renderedBoxes in a single round trip
        let layout_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(4)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas.layout",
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

        // 4. widget.list exposes canvasGeometry + backward-compatible widgets/layouts + renderedBoxes
        let list_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(5)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.list", "arguments": { "canvasId": "default" } }),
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

        // 5. Intentional overlapping placement in canvas.layout MUST succeed without coordinate mutation
        let overlap_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(6)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas.layout",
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
        let persisted = bus
            .store()
            .list_layouts_for_canvas("default")
            .expect("persisted");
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
                        "name": "canvas.auto_layout",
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
        let (mcp, bus) = test_mcp_server();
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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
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
                params: json!({ "name": "widget.verify", "arguments": { "package": pkg } }),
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
                params: json!({ "name": "widget.write", "arguments": { "package": pkg } }),
            })
            .await;
        assert!(write_resp.error.is_none());

        let read_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(22)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.read", "arguments": { "id": "com.pulsehub.html-mcp" } }),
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
                params: json!({ "name": "widget.export", "arguments": { "id": "com.pulsehub.html-mcp" } }),
            })
            .await;
        let zip_path = export_resp.result.expect("export")["structuredContent"]["path"]
            .as_str()
            .expect("path")
            .to_string();
        let bytes = std::fs::read(&zip_path).expect("read exported zip");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("reimport html zip");
        assert_eq!(restored, pkg);
        assert!(bus
            .store()
            .get_widget("com.pulsehub.html-mcp")
            .expect("db")
            .is_some());
    }

    #[tokio::test]
    async fn mcp_exposes_ui_ask_and_ui_present_and_handles_concurrent_timeout_dismiss_and_upsert() {
        let (mcp, bus) = test_mcp_server();

        // 1. tools/list exposes ui.ask and ui.present schemas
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
            .find(|t| t["name"] == "ui.ask")
            .expect("ui.ask schema");
        let present_tool = tools
            .iter()
            .find(|t| t["name"] == "ui.present")
            .expect("ui.present schema");
        assert!(ask_tool["inputSchema"]["properties"]["response"].is_object());
        assert!(present_tool["inputSchema"]["properties"]["cardId"].is_object());

        // 2. Concurrent ui.ask calls (choice + form) resolve independently
        let mcp_a = mcp.clone();
        let ask_a = tokio::spawn(async move {
            mcp_a
                .handle_rpc(JsonRpcRequest {
                    jsonrpc: "2.0".into(),
                    id: Some(json!(101)),
                    method: "tools/call".into(),
                    params: json!({
                        "name": "ui.ask",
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
                        "name": "ui.ask",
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
            if bus.hitl().snapshot().pending_ask_count == 2 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let snap = bus.hitl().snapshot();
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
        bus.hitl()
            .submit_ask_response(HitlAskSubmission {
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

        bus.hitl()
            .submit_ask_response(HitlAskSubmission {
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
                    "name": "ui.ask",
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

        // 4. ui.present idempotent create/update & dismissal
        let p1 = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(104)),
                method: "tools/call".into(),
                params: json!({
                    "name": "ui.present",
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
                    "name": "ui.present",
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
        let cards = bus.hitl().snapshot().ephemeral_cards;
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].status, HitlPresentStatus::Success);
        assert!(bus
            .hitl()
            .dismiss_present("ci-pipeline-88")
            .expect("dismiss"));
        assert!(bus.hitl().snapshot().ephemeral_cards.is_empty());
    }

    #[tokio::test]
    async fn mcp_http_client_disconnect_removes_stale_ui_ask_card_from_tray() {
        use tokio::io::AsyncWriteExt;

        let (mcp, bus) = test_mcp_server();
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
                "name": "ui.ask",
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
            if bus.hitl().snapshot().pending_ask_count == 1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(bus.hitl().snapshot().pending_ask_count, 1);
        let request_id = bus.hitl().snapshot().pending_asks[0].request_id.clone();

        // Simulate abrupt MCP client disconnect by dropping TCP socket before response
        drop(stream);

        for _ in 0..100 {
            if bus.hitl().snapshot().pending_ask_count == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        }
        assert_eq!(
            bus.hitl().snapshot().pending_ask_count,
            0,
            "stale card should be cleanly cancelled when HTTP client disconnects"
        );
        let (status, _) = bus
            .store()
            .get_hitl_ask_log(&request_id)
            .expect("db")
            .expect("row");
        assert_eq!(status, "cancelled");
    }
}
