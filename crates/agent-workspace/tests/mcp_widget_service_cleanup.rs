mod common;

use agent_workspace::{McpConfig, McpServer};
use common::{
    call_mcp_tool, create_temp_dir, in_memory_bus, structured_content, test_services_with_options,
    TestServicesOptions,
};
use hub_app::{AppPaths, WidgetService};
use serde_json::json;
use std::sync::Arc;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

fn make_regular_package(id: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: "MCP Lifecycle Test".into(),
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
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[tokio::test]
async fn mcp_widget_write_creates_mirror_and_widget_delete_cleans_mirror_and_managed_artifact() {
    let root = create_temp_dir("mcp-widget-service-cleanup");
    let paths = AppPaths::from_data_dir(&root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets_dir");
    std::fs::create_dir_all(&paths.artifacts_dir).expect("artifacts_dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export_dir");
    std::fs::create_dir_all(&paths.acp_attachments_dir).expect("acp_attachments_dir");

    let (store, bus) = in_memory_bus();
    let widget_service = Arc::new(WidgetService::new(
        store.clone(),
        bus.clone(),
        paths.clone(),
    ));
    let mut opts = TestServicesOptions::for_export_dir(&paths.export_dir, "tok-cleanup");
    opts.paths = paths.clone();
    opts.widget_service = Some(widget_service);
    let services = test_services_with_options(&store, &bus, opts);
    let mcp = McpServer::new(
        services,
        bus,
        McpConfig::new(paths.export_dir.clone(), "tok-cleanup"),
    );

    // 1. MCP widget_write for a non-artifact widget MUST create a disk mirror directory
    let pkg = make_regular_package("com.pulsehub.mcp-mirror-test");
    let write_resp = call_mcp_tool(&mcp, 1, "widget_write", json!({ "package": pkg })).await;
    assert!(
        write_resp.error.is_none(),
        "write err: {:?}",
        write_resp.error
    );
    assert_eq!(structured_content(&write_resp)["ok"], true);

    let mirror_dir = paths.widgets_dir.join("com.pulsehub.mcp-mirror-test");
    assert!(
        mirror_dir.join("manifest.json").is_file(),
        "widget_write must mirror non-artifact widget to disk"
    );

    // 2. MCP widget_delete MUST remove the disk mirror directory (no orphan directory left behind)
    let del_resp = call_mcp_tool(
        &mcp,
        2,
        "widget_delete",
        json!({ "id": "com.pulsehub.mcp-mirror-test", "confirmed": true }),
    )
    .await;
    assert!(del_resp.error.is_none(), "delete err: {:?}", del_resp.error);
    assert_eq!(structured_content(&del_resp)["deleted"], true);
    assert!(
        !mirror_dir.exists(),
        "widget_delete must clean up disk mirror directory"
    );

    // 3. Deliver a managed markdown artifact via canvas_deliver -> creates managed file, no widget mirror
    let deliver_resp = call_mcp_tool(
        &mcp,
        3,
        "canvas_deliver",
        json!({
            "artifactId": "managed-cleanup-doc",
            "kind": "markdown",
            "title": "Managed Doc",
            "content": "# Cleanup Test\n\nBody"
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "deliver err: {:?}",
        deliver_resp.error
    );
    let deliver_out = structured_content(&deliver_resp);
    let widget_id = deliver_out["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();
    let managed_path = std::path::PathBuf::from(
        deliver_out["sourcePath"]
            .as_str()
            .expect("managed sourcePath"),
    );
    assert_eq!(deliver_out["sourceManaged"], true);
    assert!(managed_path.is_file(), "managed artifact file must exist");
    assert!(
        !paths.widgets_dir.join(&widget_id).exists(),
        "artifact widget must not create disk mirror"
    );

    // 4. Deleting the managed artifact via MCP widget_delete MUST delete its managed file too
    let del_art_resp = call_mcp_tool(
        &mcp,
        4,
        "widget_delete",
        json!({ "id": widget_id, "confirmed": true }),
    )
    .await;
    assert!(
        del_art_resp.error.is_none(),
        "delete artifact err: {:?}",
        del_art_resp.error
    );
    assert_eq!(structured_content(&del_art_resp)["deleted"], true);
    assert!(
        !managed_path.exists(),
        "widget_delete must remove owned managed artifact file"
    );

    // 5. External sourcePath (sourceManaged = false) MUST NEVER be deleted by widget_delete
    let external_dir = root.join("external-workspace");
    std::fs::create_dir_all(&external_dir).expect("external dir");
    let external_file = external_dir.join("do-not-delete.md");
    std::fs::write(&external_file, "# User Owned").expect("write external");

    let ext_deliver_resp = call_mcp_tool(
        &mcp,
        5,
        "canvas_deliver",
        json!({
            "artifactId": "external-keep-doc",
            "kind": "markdown",
            "title": "External Doc",
            "sourcePath": external_file.to_string_lossy().to_string()
        }),
    )
    .await;
    assert!(
        ext_deliver_resp.error.is_none(),
        "external deliver err: {:?}",
        ext_deliver_resp.error
    );
    let ext_widget_id = structured_content(&ext_deliver_resp)["widgetId"]
        .as_str()
        .expect("ext widgetId")
        .to_string();

    let del_ext_resp = call_mcp_tool(
        &mcp,
        6,
        "widget_delete",
        json!({ "id": ext_widget_id, "confirmed": true }),
    )
    .await;
    assert!(del_ext_resp.error.is_none());
    assert_eq!(structured_content(&del_ext_resp)["deleted"], true);
    assert!(
        external_file.exists(),
        "external user file must NEVER be deleted by widget_delete"
    );

    let _ = std::fs::remove_dir_all(&root);
}
