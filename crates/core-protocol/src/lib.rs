pub mod acp;
pub mod layout;
pub mod mcp;

pub use acp::{
    build_restored_context_prompt, detect_available_agents, extract_structured_json,
    infer_acp_engine, infer_turn_finished_status, permission_mode_for_acp_mode_id,
    resolve_acp_mode_id_for_permission, resolve_agent_command_for_engine, resolve_command_path,
    run_acp_prompt_once, AcpAgentConfig, AcpCancelOutcome, AcpClient, AcpClientOptions, AcpError,
    AcpEvent, AcpModeOption, AcpModelSetResult, AcpPromptRunOutput, AcpQueuedPromptItem,
    AcpRunOutcome, AcpSendOutcome, AcpSessionCapabilitiesSnapshot, AcpSessionEvent, AcpSessionPool,
    AcpSessionSpec, AcpSessionStatusInfo, AcpSessionTimelineSnapshot, AcpSpawnLayout,
    AcpSpawnOutcome, AcpSpawnParams, AcpTimelineItemRecord, DetectedAcpAgent,
    ACP_DRAWER_SESSION_ID,
};
pub use layout::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_auto_layout,
    compute_auto_layout_for_layouts, compute_card_chrome, compute_rendered_box,
    compute_rendered_layout_entry, find_non_overlapping_card_slot, AutoLayoutStrategy,
    CanvasGeometry, CardChromeMetrics, RenderedBox, RenderedLayoutEntry,
};
pub use mcp::{
    build_mcp_router, ContextEvaluator, JsonRpcRequest, JsonRpcResponse, McpError, McpServer,
    SandboxVerifier,
};

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use core_bus::{
        AcpLiveSessionMeta, AcpPermissionDelta, AcpToolCallDelta, EncryptedSqliteSecretResolver,
        EventBus, MemorySecretResolver, NetworkProxy, StateStore,
    };
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use widget_pkg::{
        AcpPermissionDecision, AcpPermissionOption, AcpSessionCardRecord, AcpSessionStatus,
        ActionSpec, CanvasLayoutItem, DesktopSettings, HitlAskStatus, HitlAskSubmission,
        HitlPresentStatus, RendererKind, SandboxContextResult, SandboxVerifyRequest,
        WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize, WidgetVerifyResult,
        DEFAULT_CANVAS_ID,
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
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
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

    type ContextStubHandler =
        Arc<dyn Fn(&str, &Value, &Value) -> SandboxContextResult + Send + Sync>;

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

    fn make_context_test_widget(
        id: &str,
        name: &str,
        renderer: RendererKind,
        topics: Vec<&str>,
        config_schema: Value,
        logic_js: Option<&str>,
        allow_ai_read: bool,
    ) -> WidgetPackage {
        WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: id.into(),
                name: name.into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer,
                default_size: WidgetSize { w: 320, h: 180 },
                topics: topics.into_iter().map(ToString::to_string).collect(),
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema,
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read,
                default_pinned: false,
            },
            logic_js: logic_js.map(ToString::to_string),
            view_js: "export default function render() { return {}; }".into(),
            view_html: None,
        }
    }

    #[tokio::test]
    async fn mcp_canvas_context_summary_defaults_to_active_canvas_respects_sharing_and_avoids_truncation(
    ) {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);

        // Create secondary canvas and mark it active in desktop settings.
        bus.store()
            .create_canvas("work-canvas", "Work Canvas")
            .expect("create work canvas");
        bus.store()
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
        bus.store()
            .upsert_widget(&legacy_pkg, 1_000)
            .expect("upsert legacy");
        bus.store()
            .save_widget_state("com.test.legacy-note", &json!({ "body": big_note }), 2_000)
            .expect("save large state");
        bus.store()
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
        bus.store()
            .upsert_widget(&custom_pkg, 1_100)
            .expect("upsert custom");
        bus.store()
            .save_widget_state(
                "com.test.custom-board",
                &json!({ "open": 4, "rawHtml": "<div/>" }),
                2_500,
            )
            .expect("save custom state");
        bus.store()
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
        bus.store()
            .upsert_widget(&private_pkg, 1_200)
            .expect("upsert private");
        bus.store()
            .save_widget_state(
                "com.test.private-notes",
                &json!({ "diary": "top-secret-personal-diary" }),
                2_600,
            )
            .expect("save private state");
        bus.store()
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
        bus.store()
            .upsert_widget(&hidden_pkg, 1_300)
            .expect("upsert hidden");
        bus.store()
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
        bus.store()
            .upsert_widget(&default_pkg, 1_400)
            .expect("upsert default");
        bus.store()
            .save_widget_state("com.test.default-only", &json!({ "ok": true }), 1_500)
            .expect("save default state");
        bus.store()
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
        let mcp = McpServer::with_context_evaluator(
            bus,
            std::env::temp_dir().join("pulse-hub-test-exports"),
            "mcp-tok".into(),
            stub_eval,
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
        assert!(tools.iter().any(|t| t["name"] == "canvas.context"));

        // Active canvas summary (omitting canvasId & widgetId).
        let summary_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/call".into(),
                params: json!({ "name": "canvas.context", "arguments": {} }),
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
                    "name": "canvas.context",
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
                    "name": "canvas.context",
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
        let secret_resolver =
            Arc::new(EncryptedSqliteSecretResolver::new(store.clone(), [5u8; 32]));
        secret_resolver
            .set_secret("gh_prod_key", "super-secret-gh-token-plaintext-9988")
            .expect("save encrypted secret");
        let proxy = NetworkProxy::new(secret_resolver).expect("proxy");
        let bus = EventBus::new(store, proxy);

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
        bus.store().upsert_widget(&pkg, 1_000).expect("upsert");
        bus.store()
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
        bus.store()
            .save_widget_config(
                "com.test.repo-card",
                &json!({
                    "repo": "One-h/pulse-hub",
                    "apiToken": "{{secret:gh_prod_key}}"
                }),
                1_200,
            )
            .expect("save config");
        bus.store()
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
        let mcp = McpServer::with_context_evaluator(
            bus,
            std::env::temp_dir().join("pulse-hub-test-exports"),
            "mcp-tok".into(),
            stub_eval,
        );

        let detail_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas.context",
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

    #[test]
    fn mcp_registers_acp_control_tools() {
        let defs = McpServer::tool_definitions();
        let tools = defs.as_array().expect("tools array");
        let by_name: std::collections::HashMap<&str, &Value> = tools
            .iter()
            .filter_map(|tool| Some((tool.get("name")?.as_str()?, tool)))
            .collect();

        let spawn = by_name.get("acp.spawn").expect("acp.spawn registered");
        let spawn_req = spawn["inputSchema"]["required"]
            .as_array()
            .expect("required");
        assert!(spawn_req.contains(&json!("title")));
        assert!(spawn_req.contains(&json!("cwd")));

        let send = by_name.get("acp.send").expect("acp.send registered");
        let send_req = send["inputSchema"]["required"]
            .as_array()
            .expect("required");
        assert!(send_req.contains(&json!("sessionId")));
        assert!(send_req.contains(&json!("prompt")));

        let cancel = by_name.get("acp.cancel").expect("acp.cancel registered");
        let cancel_req = cancel["inputSchema"]["required"]
            .as_array()
            .expect("required");
        assert!(cancel_req.contains(&json!("sessionId")));
    }

    #[tokio::test]
    async fn mcp_acp_spawn_places_cards_without_overlap_and_validates_inputs() {
        use crate::mcp::JsonRpcRequest;
        use std::time::Duration;
        use widget_pkg::{ActionSpec, CanvasLayoutItem, WidgetSize};

        let (mcp, bus) = test_mcp_server();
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
        bus.store()
            .upsert_widget(&tall_widget, 100)
            .expect("upsert");
        bus.store()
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
                    "name": "acp.spawn",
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
                    "name": "acp.spawn",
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
                    "name": "acp.spawn",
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
                    "name": "acp.spawn",
                    "arguments": {
                        "title": "Worker Agent",
                        "engine": "codex",
                        "cwd": cwd_str,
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

        let saved1 = bus
            .store()
            .get_acp_session(&sid1)
            .expect("get1")
            .expect("some1");
        assert_eq!(
            saved1.permission_mode,
            widget_pkg::AcpPermissionMode::AutoSession
        );
        assert_eq!(saved1.model.as_deref(), Some("sonnet"));
        let saved2 = bus
            .store()
            .get_acp_session(&sid2)
            .expect("get2")
            .expect("some2");
        assert_eq!(saved2.parent_session_id.as_deref(), Some(sid1.as_str()));

        let mut saw_acp_updated = false;
        while let Ok(Ok(evt)) =
            tokio::time::timeout(Duration::from_millis(100), bus_rx.recv()).await
        {
            if evt.topic == "hub.acp.updated" {
                saw_acp_updated = true;
                break;
            }
        }
        assert!(
            saw_acp_updated,
            "expected hub.acp.updated broadcast on acp.spawn"
        );

        let unknown_send = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(3)),
                method: "tools/call".into(),
                params: json!({
                    "name": "acp.send",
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
                    "name": "acp.cancel",
                    "arguments": { "sessionId": "non-existent" }
                }),
            })
            .await;
        assert!(unknown_cancel.error.is_some());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn mcp_layout_reads_writes_pinned_and_auto_layout_skips_pinned_cards() {
        let (mcp, bus) = test_mcp_server();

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
                    permissions: WidgetPermissions::default(),
                    config_schema: json!({}),
                    actions: vec![],
                    notification_presets: vec![],
                    i18n: None,
                    allow_ai_read: true,
                    default_pinned,
                },
                logic_js: None,
                view_js: "export function render() { return false; }".into(),
                view_html: None,
            };
            bus.store()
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
                    "name": "canvas.layout",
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

        // widget.list exposes defaultPinned on manifest and pinned on layouts & renderedBoxes
        let list_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(102)),
                method: "tools/call".into(),
                params: json!({ "name": "widget.list", "arguments": { "canvasId": "default" } }),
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

        // canvas.auto_layout MUST skip the pinned card and only arrange unpinned cards
        for strategy in ["grid", "masonry", "focus"] {
            let auto_resp = mcp
                .handle_rpc(JsonRpcRequest {
                    jsonrpc: "2.0".into(),
                    id: Some(json!(103)),
                    method: "tools/call".into(),
                    params: json!({
                        "name": "canvas.auto_layout",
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

            let persisted = bus
                .store()
                .list_layouts_for_canvas("default")
                .expect("layouts");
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
            parent_session_id: None,
            model_id: Some("claude-sonnet-4".into()),
            available_models: Vec::new(),
            model_switch_supported: true,
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
            timeline: Vec::new(),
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
            parent_session_id: None,
            model_id: Some("gpt-5-codex".into()),
            available_models: Vec::new(),
            model_switch_supported: true,
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
            timeline: Vec::new(),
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
            parent_session_id: None,
            model_id: Some("deepseek-r1".into()),
            available_models: Vec::new(),
            model_switch_supported: true,
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
            timeline: Vec::new(),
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
            parent_session_id: None,
            model_id: None,
            available_models: Vec::new(),
            model_switch_supported: true,
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
            timeline: Vec::new(),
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
            parent_session_id: None,
            model_id: None,
            available_models: Vec::new(),
            model_switch_supported: true,
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
            timeline: Vec::new(),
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

        // Seed timeline for sess-b-old including injected context and secret leak
        bus.acp_state().append_user_prompt(
            "sess-b-old",
            "[Pulse Hub ACP Session]\nactiveCanvasId: canvas-b\nUser request:\nAudit auth using vault-secret-token-778899",
            2100,
        );
        bus.acp_state()
            .append_text_chunk("sess-b-old", "Auth check passed.\nAll good.", 2200);
        bus.acp_state().flush_session("sess-b-old");

        // Unused drawer session (disconnected + empty timeline) must stay out of acp.list
        bus.acp_state().register_session(AcpLiveSessionMeta {
            session_id: ACP_DRAWER_SESSION_ID.into(),
            canvas_id: "canvas-b".into(),
            title: "Drawer".into(),
            engine: "claude".into(),
            model: None,
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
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

        let mcp = McpServer::new(
            bus.clone(),
            std::env::temp_dir().join("pulse-hub-test-acp-list"),
            "tok".into(),
        );

        // Verify tools/list includes acp.list and acp.read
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
        assert!(names.contains(&"acp.list"));
        assert!(names.contains(&"acp.read"));

        // Default acp.list: current canvas pinned first, sorted by updatedAt desc, archived & unused drawer excluded
        let list_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/call".into(),
                params: json!({
                    "name": "acp.list",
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
                    "name": "acp.list",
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
        bus.acp_state().append_user_prompt(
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
                    "name": "acp.list",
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
                parent_session_id: None,
                model_id: Some("gpt-5-codex".into()),
                available_models: Vec::new(),
                model_switch_supported: true,
                permission_mode: widget_pkg::AcpPermissionMode::Ask,
                timeline: Vec::new(),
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

        bus.acp_state().register_session(AcpLiveSessionMeta {
            session_id: "sess-read".into(),
            canvas_id: "canvas-a".into(),
            title: "Codex · UI".into(),
            engine: "codex".into(),
            model: Some("gpt-5-codex".into()),
            permission_mode: widget_pkg::AcpPermissionMode::Ask,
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

        bus.acp_state()
            .append_user_prompt("sess-read", "Inspect git diff", 2000);
        bus.acp_state()
            .append_thought_chunk("sess-read", "Checking changed files", 2100);
        bus.acp_state().record_tool_call(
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
        bus.acp_state().record_permission_request(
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
        bus.acp_state()
            .append_text_chunk("sess-read", "Waiting for patch confirmation.", 2400);

        let mcp = McpServer::new(
            bus.clone(),
            std::env::temp_dir().join("pulse-hub-test-acp-read"),
            "tok".into(),
        );

        // Default includeToolCalls = false: compact tool summary without raw input/output/locations
        let compact_resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: json!({
                    "name": "acp.read",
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
                    "name": "acp.read",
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
        bus.acp_state().record_permission_resolved(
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
                    "name": "acp.read",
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
                    "name": "acp.read",
                    "arguments": { "sessionId": "does-not-exist" }
                }),
            })
            .await;
        assert!(missing_resp.error.is_some());
    }
}
