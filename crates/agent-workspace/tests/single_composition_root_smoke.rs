mod common;

use agent_workspace::{build_mcp_router, McpConfig, McpServer};
use common::{create_temp_dir, in_memory_bus, test_services_with_options, TestServicesOptions};
use core_bus::bind_local_listener;
use hub_app::Origin;
use serde_json::{json, Value};
use std::sync::Arc;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

async fn post_http_mcp(
    client: &reqwest::Client,
    mcp_url: &str,
    token: &str,
    id: u64,
    tool_name: &str,
    arguments: Value,
) -> Value {
    let resp = client
        .post(mcp_url)
        .bearer_auth(token)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": tool_name,
                "arguments": arguments,
            }
        }))
        .send()
        .await
        .expect("send HTTP MCP request");
    assert_eq!(resp.status(), reqwest::StatusCode::OK);
    let body: Value = resp.json().await.expect("parse JSON-RPC response");
    assert!(
        body.get("error").is_none(),
        "tool '{tool_name}' returned JSON-RPC error: {body}"
    );
    body["result"]["structuredContent"].clone()
}

#[tokio::test]
async fn e2e_http_mcp_and_canvas_deletion_hook_share_single_services_container() {
    let root = create_temp_dir("pulse-hub-403-smoke");
    let export_dir = root.join("exports");
    let cwd = root.to_string_lossy().to_string();
    let (store, bus) = in_memory_bus();
    let token = "tok-403-smoke".to_string();

    let mut opts = TestServicesOptions::for_export_dir(&export_dir, &token);
    opts.acp_pool = Some(Arc::new(agent_workspace::AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        token.clone(),
    )));
    let services = test_services_with_options(&store, &bus, opts);
    services
        .acp_pool
        .set_engine_command_override("claude", "echo", vec![]);

    let mcp = McpServer::new(
        services.clone(),
        bus.clone(),
        McpConfig::new(export_dir, token.clone()),
    );
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, build_mcp_router(mcp)).await;
    });

    let mcp_url = format!("http://{addr}/mcp");
    let http = reqwest::Client::new();

    // 1. External HTTP MCP client calls widget_write
    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.smoke-403".into(),
            name: "Smoke 403 Widget".into(),
            version: "0.1.0".into(),
            author: "smoke".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["smoke.403".into()],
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
        logic_js: Some("export function onEvent(e) { return e.payload; }".into()),
        view_js: "export function render(ctx, s) { return false; }".into(),
        view_html: None,
    };
    let write_out = post_http_mcp(
        &http,
        &mcp_url,
        &token,
        1,
        "widget_write",
        json!({ "package": pkg }),
    )
    .await;
    assert_eq!(write_out["ok"], json!(true));
    assert_eq!(write_out["id"], json!("com.pulsehub.smoke-403"));
    assert!(services
        .widget
        .get("com.pulsehub.smoke-403")
        .expect("query widget")
        .is_some());

    // 2. Create a dedicated canvas and deliver an artifact onto it via HTTP MCP canvas_deliver
    let create_out = post_http_mcp(
        &http,
        &mcp_url,
        &token,
        2,
        "canvas_create",
        json!({ "id": "smoke-board", "name": "Smoke Board" }),
    )
    .await;
    assert_eq!(create_out["ok"], json!(true));

    let deliver_out = post_http_mcp(
        &http,
        &mcp_url,
        &token,
        3,
        "canvas_deliver",
        json!({
            "artifactId": "smoke-report",
            "kind": "rich",
            "title": "Smoke Report",
            "canvasId": "smoke-board",
            "content": {
                "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }]
            }
        }),
    )
    .await;
    assert_eq!(deliver_out["ok"], json!(true));
    assert_eq!(deliver_out["canvasId"], json!("smoke-board"));

    // 3. External HTTP MCP client calls acp_spawn on smoke-board
    let spawn_out = post_http_mcp(
        &http,
        &mcp_url,
        &token,
        4,
        "acp_spawn",
        json!({
            "canvasId": "smoke-board",
            "title": "Smoke ACP Session",
            "engine": "claude",
            "cwd": cwd
        }),
    )
    .await;
    let spawned_sid = spawn_out["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();
    assert_eq!(spawn_out["canvasId"], json!("smoke-board"));
    assert!(services
        .acp_pool
        .acp_state()
        .get_live_session(&spawned_sid)
        .is_some());

    // 4. Delete the canvas through the shared CanvasService and verify CanvasDeletionHook cleans up the session
    let delete_res = services
        .canvas
        .delete("smoke-board", Origin::UiCanvasDelete)
        .await
        .expect("delete smoke-board");
    assert!(delete_res.outcome.deleted);
    assert!(
        services
            .acp_pool
            .acp_state()
            .get_live_session(&spawned_sid)
            .is_none(),
        "CanvasDeletionHook must clean up live ACP session on deleted canvas"
    );
    assert!(
        store
            .get_acp_session(&spawned_sid)
            .expect("query session")
            .is_none(),
        "CanvasDeletionHook must remove stored ACP session on deleted canvas"
    );

    server_handle.abort();
    let _ = std::fs::remove_dir_all(&root);
}
