mod common;

use agent_workspace::*;
use common::{
    test_mcp_server_with_pool, test_mcp_server_with_store, test_services_with_options,
    TestServicesOptions,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    AcpAttachmentKind, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineMessageKind,
};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::graph::DEFAULT_GRAPH_BRANCH_ID;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

fn sample_png_bytes() -> Vec<u8> {
    decode_base64(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    )
    .expect("valid sample png")
}

fn make_temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-{tag}-{}",
        &Uuid::new_v4().simple().to_string()[..10]
    ));
    std::fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

fn make_session_record(
    session_id: &str,
    canvas_id: &str,
    cwd: &str,
    status: AcpSessionStatus,
    archived: bool,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: format!("Session {session_id}"),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived,
        x: 60.0,
        y: 80.0,
        w: 380,
        h: 280,
        visible: !archived && session_id != ACP_DRAWER_SESSION_ID,
        z_index: 1,
        pinned: false,
        status,
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: archived.then_some(2_000),
        created_at: 1_000,
        updated_at: 1_000,
    }
}

fn make_timeline_entry(id: &str, text: &str) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: id.to_string(),
        seq: 1,
        kind: AcpTimelineMessageKind::User,
        text: Some(text.to_string()),
        tool_call_id: None,
        title: None,
        status: None,
        tool_kind: None,
        detail: None,
        raw_input: None,
        raw_output: None,
        locations: Vec::new(),
        request_id: None,
        options: Vec::new(),
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: Vec::new(),
        ts: 1_000,
    }
}

async fn call_tool(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> JsonRpcResponse {
    mcp.handle_rpc(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(id)),
        method: "tools/call".into(),
        params: json!({
            "name": name,
            "arguments": arguments,
        }),
    })
    .await
}

#[tokio::test]
async fn mcp_acp_delete_cleans_db_records_and_managed_attachments_dir() {
    let root = make_temp_dir("mcp-acp-delete-att");
    let attachments_dir = root.join("acp-attachments");
    std::fs::create_dir_all(&attachments_dir).expect("create attachments dir");
    let cwd = root.to_string_lossy().to_string();

    let (store, _base_mcp, bus) = test_mcp_server_with_store();
    let pool = Arc::new(
        AcpSessionPool::new(
            store.clone(),
            bus.clone(),
            "http://127.0.0.1:4820/mcp".into(),
            "tok".into(),
        )
        .with_acp_attachments_dir(attachments_dir.clone()),
    );
    let export_dir = root.join("exports");
    let mut opts = TestServicesOptions::for_export_dir(&export_dir, "tok");
    opts.paths.acp_attachments_dir = attachments_dir.clone();
    opts.acp_pool = Some(pool.clone());
    let services = test_services_with_options(&store, &bus, opts);
    let mcp = McpServer::new(services, bus.clone(), McpConfig::new(export_dir, "tok"));

    let png = sample_png_bytes();

    // Seed active idle session, archived session, running session, and survivor session
    let sessions = [
        ("acp-del-active", AcpSessionStatus::Idle, false),
        ("acp-del-archived", AcpSessionStatus::Idle, true),
        ("acp-del-running", AcpSessionStatus::Running, false),
        ("acp-survivor", AcpSessionStatus::Idle, false),
    ];
    let mut saved_paths = std::collections::HashMap::new();
    for (sid, status, archived) in sessions {
        store
            .upsert_acp_session(&make_session_record(
                sid,
                DEFAULT_CANVAS_ID,
                &cwd,
                status,
                archived,
            ))
            .expect("seed session");
        store
            .upsert_acp_timeline_entry(sid, &make_timeline_entry(&format!("e-{sid}"), "hi"))
            .expect("seed timeline");
        let att = save_managed_attachment_bytes(
            &attachments_dir,
            sid,
            "shot.png",
            "image/png",
            &png,
            Some(AcpAttachmentKind::Image),
        )
        .expect("save attachment");
        let path = PathBuf::from(att.path.expect("attachment path"));
        assert!(path.exists());
        saved_paths.insert(sid, path);
    }

    // 1. Unconfirmed delete must fail and leave attachments intact
    let unconfirmed = call_tool(
        &mcp,
        1,
        "acp_delete",
        json!({ "sessionId": "acp-del-active", "confirmed": false }),
    )
    .await;
    assert!(unconfirmed.error.is_some());
    assert!(saved_paths["acp-del-active"].exists());

    // 2. Running session without force=true must fail and leave attachments intact
    pool.acp_state().register_session(AcpLiveSessionMeta {
        session_id: "acp-del-running".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Running".into(),
        engine: "claude".into(),
        model: None,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        cwd: cwd.clone(),
        remote_session_id: None,
        status: AcpSessionStatus::Running,
        last_error: None,
        archived: false,
        visible: true,
        connected: true,
        is_drawer: false,
        created_at: 1_000,
        updated_at: 1_000,
    });
    let running_refused = call_tool(
        &mcp,
        2,
        "acp_delete",
        json!({ "sessionId": "acp-del-running", "confirmed": true }),
    )
    .await;
    assert!(running_refused.error.is_some());
    assert!(saved_paths["acp-del-running"].exists());

    // 3. Confirmed delete on active idle session removes DB + attachments dir
    let deleted_active = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({ "sessionId": "acp-del-active", "confirmed": true }),
    )
    .await;
    assert!(deleted_active.error.is_none());
    assert_eq!(
        deleted_active.result.expect("result")["structuredContent"]["deleted"],
        json!(true)
    );
    assert!(store
        .get_acp_session("acp-del-active")
        .expect("query")
        .is_none());
    assert!(store
        .list_acp_timeline_entries("acp-del-active")
        .expect("timeline")
        .is_empty());
    assert!(!attachments_dir.join("acp-del-active").exists());
    assert!(!saved_paths["acp-del-active"].exists());

    // 4. Confirmed delete on archived session removes DB + attachments dir
    let deleted_archived = call_tool(
        &mcp,
        4,
        "acp_delete",
        json!({ "sessionId": "acp-del-archived", "confirmed": true }),
    )
    .await;
    assert!(deleted_archived.error.is_none());
    assert_eq!(
        deleted_archived.result.expect("result")["structuredContent"]["deleted"],
        json!(true)
    );
    assert!(store
        .get_acp_session("acp-del-archived")
        .expect("query")
        .is_none());
    assert!(!attachments_dir.join("acp-del-archived").exists());

    // 5. Force delete on running session removes DB + attachments dir
    let deleted_running = call_tool(
        &mcp,
        5,
        "acp_delete",
        json!({ "sessionId": "acp-del-running", "confirmed": true, "force": true }),
    )
    .await;
    assert!(deleted_running.error.is_none());
    assert!(!attachments_dir.join("acp-del-running").exists());

    // 6. Survivor session attachments remain untouched
    assert!(saved_paths["acp-survivor"].exists());

    // 7. McpServer inheriting acp_attachments_dir from AcpSessionPool also cleans disk
    let mcp_via_pool =
        test_mcp_server_with_pool(&store, &bus, root.join("exports"), "tok", pool.clone());
    let deleted_survivor = call_tool(
        &mcp_via_pool,
        6,
        "acp_delete",
        json!({ "sessionId": "acp-survivor", "confirmed": true }),
    )
    .await;
    assert!(deleted_survivor.error.is_none());
    assert!(!attachments_dir.join("acp-survivor").exists());

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn reset_session_clears_managed_attachments_for_card_and_drawer_and_allows_recreation() {
    let root = make_temp_dir("acp-reset-att");
    let attachments_dir = root.join("acp-attachments");
    std::fs::create_dir_all(&attachments_dir).expect("create attachments dir");
    let cwd = root.to_string_lossy().to_string();

    let store = StateStore::open_in_memory().expect("in-memory sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let pool = Arc::new(
        AcpSessionPool::new(
            store.clone(),
            bus.clone(),
            "http://127.0.0.1:4820/mcp".into(),
            "tok".into(),
        )
        .with_acp_attachments_dir(attachments_dir.clone()),
    );

    let png = sample_png_bytes();
    for sid in ["acp-card-reset", ACP_DRAWER_SESSION_ID, "acp-other"] {
        store
            .upsert_acp_session(&make_session_record(
                sid,
                DEFAULT_CANVAS_ID,
                &cwd,
                AcpSessionStatus::Idle,
                false,
            ))
            .expect("seed session");
        store
            .upsert_acp_timeline_entry(sid, &make_timeline_entry(&format!("e-{sid}"), "old msg"))
            .expect("seed timeline");
        let att = save_managed_attachment_bytes(
            &attachments_dir,
            sid,
            "before.png",
            "image/png",
            &png,
            Some(AcpAttachmentKind::Image),
        )
        .expect("save before attachment");
        assert!(PathBuf::from(att.path.expect("path")).exists());
    }

    // Reset regular session card and built-in acp-drawer
    pool.reset_session("acp-card-reset")
        .await
        .expect("reset card session");
    pool.reset_session(ACP_DRAWER_SESSION_ID)
        .await
        .expect("reset drawer session");

    // Timelines cleared, sessions preserved, old attachment dirs removed
    assert!(store
        .get_acp_session("acp-card-reset")
        .expect("card exists")
        .is_some());
    assert!(store
        .list_acp_timeline_entries("acp-card-reset")
        .expect("card timeline")
        .is_empty());
    assert!(!attachments_dir.join("acp-card-reset").exists());

    assert!(store
        .get_acp_session(ACP_DRAWER_SESSION_ID)
        .expect("drawer exists")
        .is_some());
    assert!(store
        .list_acp_timeline_entries(ACP_DRAWER_SESSION_ID)
        .expect("drawer timeline")
        .is_empty());
    assert!(!attachments_dir.join(ACP_DRAWER_SESSION_ID).exists());

    // Unrelated session's attachments remain intact
    assert!(attachments_dir.join("acp-other").exists());

    // Subsequent new attachments can be cleanly recreated and previewed for both sessions
    for sid in ["acp-card-reset", ACP_DRAWER_SESSION_ID] {
        let recreated = save_managed_attachment_bytes(
            &attachments_dir,
            sid,
            "after.png",
            "image/png",
            &png,
            Some(AcpAttachmentKind::Image),
        )
        .expect("recreate attachment after reset");
        let recreated_path = PathBuf::from(recreated.path.expect("recreated path"));
        assert!(recreated_path.exists());
        let preview = read_managed_image_preview_data_url(&attachments_dir, &recreated_path)
            .expect("preview recreated image");
        assert!(preview.starts_with("data:image/png;base64,"));
    }

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn delete_canvas_cleans_non_drawer_attachments_and_exclusive_delivered_artifacts() {
    let root = make_temp_dir("canvas-delete-e2e");
    let attachments_dir = root.join("acp-attachments");
    std::fs::create_dir_all(&attachments_dir).expect("create attachments dir");
    let cwd = root.to_string_lossy().to_string();

    let (store, _base_mcp, bus) = test_mcp_server_with_store();
    store
        .create_canvas("sprint-1", "Sprint 1")
        .expect("create sprint-1");

    let pool = Arc::new(
        AcpSessionPool::new(
            store.clone(),
            bus.clone(),
            "http://127.0.0.1:4820/mcp".into(),
            "tok".into(),
        )
        .with_acp_attachments_dir(attachments_dir.clone()),
    );
    let export_dir = root.join("exports");
    let mut opts = TestServicesOptions::for_export_dir(&export_dir, "tok");
    opts.paths.acp_attachments_dir = attachments_dir.clone();
    opts.acp_pool = Some(pool.clone());
    let services = test_services_with_options(&store, &bus, opts);
    let mcp = McpServer::new(services, bus, McpConfig::new(export_dir, "tok"));

    let png = sample_png_bytes();

    // Seed sessions: 2 non-drawer on sprint-1 (active + archived), drawer on sprint-1, and 1 on default
    for (sid, cid, archived) in [
        ("acp-s1-live", "sprint-1", false),
        ("acp-s1-archived", "sprint-1", true),
        (ACP_DRAWER_SESSION_ID, "sprint-1", false),
        ("acp-default-keep", DEFAULT_CANVAS_ID, false),
    ] {
        store
            .upsert_acp_session(&make_session_record(
                sid,
                cid,
                &cwd,
                AcpSessionStatus::Idle,
                archived,
            ))
            .expect("seed session");
        save_managed_attachment_bytes(
            &attachments_dir,
            sid,
            "evidence.png",
            "image/png",
            &png,
            Some(AcpAttachmentKind::Image),
        )
        .expect("save attachment");
    }

    // Deliver exclusive Living Graph artifact on sprint-1 via MCP canvas_deliver + canvas_graph_patch
    let deliver_graph = call_tool(
        &mcp,
        10,
        "canvas_deliver",
        json!({
            "artifactId": "sprint-1-graph",
            "canvasId": "sprint-1",
            "kind": "graph",
            "title": "Sprint 1 Graph",
            "content": {}
        }),
    )
    .await;
    assert!(deliver_graph.error.is_none());

    let patch_graph = call_tool(
        &mcp,
        11,
        "canvas_graph_patch",
        json!({
            "artifactId": "sprint-1-graph",
            "ops": [
                { "op": "add_node", "id": "n1", "title": "Investigate", "status": "active" }
            ]
        }),
    )
    .await;
    assert!(patch_graph.error.is_none());

    // Deliver another artifact on sprint-1 and ALSO mount it on default (cross-canvas shared)
    let deliver_shared = call_tool(
        &mcp,
        12,
        "canvas_deliver",
        json!({
            "artifactId": "shared-brief",
            "canvasId": "sprint-1",
            "kind": "markdown",
            "title": "Shared Brief",
            "content": "# Shared across canvases"
        }),
    )
    .await;
    assert!(deliver_shared.error.is_none());
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "com.pulsehub.artifact.shared-brief".into(),
            x: 80.0,
            y: 100.0,
            w: 400,
            h: 300,
            visible: true,
            z_index: 2,
            pinned: false,
        })
        .expect("mount shared artifact on default canvas");

    // Seed a normal widget on sprint-1
    let normal_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.example.normal-card".into(),
            name: "Normal Card".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 280, h: 160 },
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
        .upsert_widget(&normal_pkg, 1_000)
        .expect("upsert normal widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "sprint-1".into(),
            widget_id: normal_pkg.manifest.id.clone(),
            x: 120.0,
            y: 120.0,
            w: 280,
            h: 160,
            visible: true,
            z_index: 3,
            pinned: false,
        })
        .expect("layout normal widget on sprint-1");

    // Delete canvas `sprint-1` through CanvasService with AcpSessionPool injected as CanvasDeletionHook
    let outcome = mcp
        .canvas_service()
        .delete("sprint-1", hub_app::Origin::UiCanvasDelete)
        .await
        .expect("delete sprint-1 canvas")
        .outcome;
    assert!(outcome.deleted);
    assert_eq!(
        outcome.deleted_session_ids,
        vec!["acp-s1-archived".to_string(), "acp-s1-live".to_string()]
    );
    assert_eq!(
        outcome.deleted_artifact_widget_ids,
        vec!["com.pulsehub.artifact.sprint-1-graph".to_string()]
    );

    // Non-drawer sessions & their disk attachments cleaned up
    assert!(!attachments_dir.join("acp-s1-live").exists());
    assert!(!attachments_dir.join("acp-s1-archived").exists());
    assert!(store.get_acp_session("acp-s1-live").expect("s1").is_none());
    assert!(store
        .get_acp_session("acp-s1-archived")
        .expect("s2")
        .is_none());

    // acp-drawer & default session keep DB records AND disk attachments
    assert!(attachments_dir.join(ACP_DRAWER_SESSION_ID).exists());
    assert!(attachments_dir.join("acp-default-keep").exists());
    let drawer = store
        .get_acp_session(ACP_DRAWER_SESSION_ID)
        .expect("drawer")
        .expect("drawer survives");
    assert_eq!(drawer.canvas_id, DEFAULT_CANVAS_ID);

    // Exclusive graph artifact & graph tables cleaned up
    assert!(store
        .get_widget("com.pulsehub.artifact.sprint-1-graph")
        .expect("exclusive graph")
        .is_none());
    assert!(store
        .list_graph_branches("sprint-1-graph")
        .expect("graph branches")
        .is_empty());
    assert!(store
        .get_graph_branch("sprint-1-graph", DEFAULT_GRAPH_BRANCH_ID)
        .expect("main branch")
        .is_none());
    assert!(store
        .resolve_branch_lineage_ops("sprint-1-graph", DEFAULT_GRAPH_BRANCH_ID, None)
        .expect("ops")
        .is_empty());

    // Cross-canvas shared artifact & normal widget preserved
    assert!(store
        .get_widget("com.pulsehub.artifact.shared-brief")
        .expect("shared brief")
        .is_some());
    assert!(store
        .get_widget("com.example.normal-card")
        .expect("normal card")
        .is_some());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn remove_managed_session_attachments_blocks_path_traversal_sibling_escape_and_symlinks() {
    let root = make_temp_dir("att-traversal-guard");
    let managed_root = root.join("acp-attachments");
    let outside_dir = root.join("outside-secret");
    let victim_session_dir = managed_root.join("victim-session");
    std::fs::create_dir_all(&managed_root).expect("managed root");
    std::fs::create_dir_all(&outside_dir).expect("outside dir");
    std::fs::create_dir_all(&victim_session_dir).expect("victim dir");

    let outside_file = outside_dir.join("keep.txt");
    let victim_file = victim_session_dir.join("keep.txt");
    std::fs::write(&outside_file, b"important").expect("write outside");
    std::fs::write(&victim_file, b"victim").expect("write victim");

    #[cfg(unix)]
    {
        let symlink_path = managed_root.join("symlink-session");
        std::os::unix::fs::symlink(&outside_dir, &symlink_path).expect("create symlink");
        remove_managed_session_attachments(&managed_root, "symlink-session");
        assert!(
            outside_file.exists(),
            "symlink inside managed_root must never cause external directory deletion"
        );
    }

    for malicious in [
        "",
        "   ",
        ".",
        "..",
        "../outside-secret",
        "../victim-session",
        "../../etc",
        "nested/victim-session",
        "nested\\victim-session",
        "victim-session\0evil",
    ] {
        remove_managed_session_attachments(&managed_root, malicious);
    }

    assert!(
        outside_file.exists(),
        "external file must never be deleted by traversal session_id"
    );
    assert!(
        victim_file.exists(),
        "sibling session must never be deleted via traversal session_id"
    );

    // Legitimate deletion still removes only the target directory
    remove_managed_session_attachments(&managed_root, "victim-session");
    assert!(!victim_session_dir.exists());
    assert!(outside_file.exists());

    let _ = std::fs::remove_dir_all(&root);
}
