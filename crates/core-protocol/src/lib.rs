pub mod acp;
pub mod layout;
pub mod mcp;

pub use acp::{
    detect_available_agents, resolve_command_path, AcpAgentConfig, AcpClient, AcpError, AcpEvent,
    DetectedAcpAgent,
};
pub use layout::{compute_auto_layout, AutoLayoutStrategy};
pub use mcp::{build_mcp_router, JsonRpcRequest, JsonRpcResponse, McpError, McpServer};

#[cfg(test)]
mod tests {
    use super::*;
    use core_bus::{EventBus, MemorySecretResolver, NetworkProxy, StateStore};
    use serde_json::json;
    use std::sync::Arc;
    use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

    fn test_mcp_server() -> (McpServer, EventBus) {
        let store = StateStore::open_in_memory().expect("store");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store, proxy);
        let export_dir = std::env::temp_dir().join("pulse-hub-test-exports");
        let mcp = McpServer::new(bus.clone(), export_dir, "mcp-tok".into());
        (mcp, bus)
    }

    #[test]
    fn mcp_write_verify_list_export_and_delete_guardrail() {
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
            },
            logic_js: Some(
                "export function onEvent(e, s) { return { ...s, last: e.payload }; }".into(),
            ),
            view_js: "export function render(ctx, s) { return false; }".into(),
        };

        // 1. Verify
        let verify_resp = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.verify", "arguments": { "package": pkg } }),
        });
        assert!(verify_resp.error.is_none());

        // 2. Write
        let write_resp = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.write", "arguments": { "package": pkg } }),
        });
        assert!(write_resp.error.is_none());
        assert_eq!(bus.store().list_widgets().expect("list").len(), 1);

        // 3. Export .pulsewidget
        let export_resp = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.export", "arguments": { "id": "com.pulsehub.radar" } }),
        });
        assert!(export_resp.error.is_none());

        // 4. Delete without confirmation MUST fail
        let delete_unconfirmed = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.delete", "arguments": { "id": "com.pulsehub.radar", "confirmed": false } }),
        });
        assert!(delete_unconfirmed.error.is_some());

        // 5. Delete with confirmation succeeds
        let delete_ok = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.delete", "arguments": { "id": "com.pulsehub.radar", "confirmed": true } }),
        });
        assert!(delete_ok.error.is_none());
        assert!(bus.store().list_widgets().expect("list").is_empty());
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

    #[test]
    fn mcp_canvas_list_create_and_scoped_layout() {
        let (mcp, _bus) = test_mcp_server();

        // List canvases -> has default
        let list_resp = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({ "name": "canvas.list", "arguments": {} }),
        });
        assert!(list_resp.error.is_none());
        let canvases = &list_resp.result.expect("result")["structuredContent"]["canvases"];
        assert_eq!(canvases.as_array().expect("arr").len(), 1);
        assert_eq!(canvases[0]["id"], "default");

        // Create custom canvas
        let create_resp = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({ "name": "canvas.create", "arguments": { "id": "ops", "name": "运维监控" } }),
        });
        assert!(create_resp.error.is_none());
        assert_eq!(
            create_resp.result.expect("result")["structuredContent"]["canvas"]["id"],
            "ops"
        );

        // Place layout on 'ops' via top-level canvasId
        let layout_resp = mcp.handle_rpc(JsonRpcRequest {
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
        });
        assert!(layout_resp.error.is_none());

        // Scoped widget.list on 'ops' returns 1 layout, 'default' returns 0
        let ops_list = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(13)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.list", "arguments": { "canvasId": "ops" } }),
        });
        assert_eq!(
            ops_list.result.expect("res")["structuredContent"]["layouts"]
                .as_array()
                .expect("arr")
                .len(),
            1
        );

        let def_list = mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(14)),
            method: "tools/call".into(),
            params: json!({ "name": "widget.list", "arguments": { "canvasId": "default" } }),
        });
        assert_eq!(
            def_list.result.expect("res")["structuredContent"]["layouts"]
                .as_array()
                .expect("arr")
                .len(),
            0
        );
    }

    #[test]
    fn mcp_auto_layout_arranges_widgets_without_overlap_and_broadcasts() {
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
                },
                logic_js: None,
                view_js: "export function render() { return false; }".into(),
            };
            bus.store()
                .upsert_widget(&pkg, EventBus::now_ms())
                .expect("upsert");
        }

        for strategy in ["grid", "masonry", "focus"] {
            let resp = mcp.handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas.auto_layout",
                    "arguments": { "strategy": strategy, "columns": 2 }
                }),
            });
            assert!(
                resp.error.is_none(),
                "strategy {strategy} failed: {:?}",
                resp.error
            );

            let layouts = bus.store().list_layouts().expect("layouts");
            assert_eq!(layouts.len(), 4);

            // Verify zero bounding-box overlap between any two cards
            for a in 0..layouts.len() {
                for b in (a + 1)..layouts.len() {
                    let la = &layouts[a];
                    let lb = &layouts[b];
                    let overlap_x = la.x < lb.x + f64::from(lb.w) && lb.x < la.x + f64::from(la.w);
                    let overlap_y = la.y < lb.y + f64::from(lb.h) + 30.0
                        && lb.y < la.y + f64::from(la.h) + 30.0;
                    assert!(
                        !(overlap_x && overlap_y),
                        "overlap detected in {strategy} between {} and {}",
                        la.widget_id,
                        lb.widget_id
                    );
                }
            }

            let evt = rx.try_recv().expect("hub.layout.updated broadcast");
            assert_eq!(evt.topic, "hub.layout.updated");
        }
    }
}
