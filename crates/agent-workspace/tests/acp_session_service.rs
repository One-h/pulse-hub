mod common;

use agent_workspace::{
    AcpArchiveSessionParams, AcpCreateSessionParams, AcpDeleteSessionParams, AcpListForMcpParams,
    AcpLiveSessionMeta, AcpReadForMcpParams, AcpRestoreSessionParams, AcpSessionError,
    AcpSessionPool, AcpSessionService, AcpSessionSpec, AcpUpdateSessionLayoutParams,
    ArtifactService, JsonRpcRequest, JsonRpcResponse, McpConfig, McpServer, ACP_DRAWER_SESSION_ID,
};
use common::{test_services_with_options, TestServicesOptions};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::AppPaths;
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineItem,
};
use hub_contracts::artifact::CascadeArtifactsPolicy;
use hub_contracts::bus::BusEvent;
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

fn make_temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("pulse-hub-svc-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_session_record(
    session_id: &str,
    canvas_id: &str,
    title: &str,
    cwd: &str,
    status: AcpSessionStatus,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: title.to_string(),
        engine: "claude".to_string(),
        command: None,
        args: vec![],
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 380,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
        status,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: true,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1_000,
        updated_at: 1_000,
    }
}

fn make_service_and_mcp(
    root: &std::path::Path,
) -> (
    EventBus,
    Arc<AcpSessionPool>,
    Arc<AcpSessionService>,
    McpServer,
) {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let attachments_dir = root.join("acp-attachments");
    let widgets_dir = root.join("widgets");
    let export_dir = root.join("exports");
    let artifacts_dir = root.join("artifacts");
    let _ = std::fs::create_dir_all(&attachments_dir);
    let _ = std::fs::create_dir_all(&widgets_dir);
    let _ = std::fs::create_dir_all(&export_dir);
    let _ = std::fs::create_dir_all(&artifacts_dir);

    let pool = Arc::new(
        AcpSessionPool::new(store.clone(), bus.clone(), String::new(), "svc-tok".into())
            .with_acp_attachments_dir(attachments_dir.clone()),
    );
    let service = Arc::new(
        AcpSessionService::new(store.clone(), bus.clone(), pool.clone())
            .with_acp_attachments_dir(attachments_dir.clone())
            .with_widgets_dir(widgets_dir),
    );
    let mut opts = TestServicesOptions::for_export_dir(&export_dir, "svc-tok");
    opts.paths.artifacts_dir = artifacts_dir;
    opts.paths.acp_attachments_dir = attachments_dir;
    opts.acp_session_service = Some(service.clone());
    let services = test_services_with_options(&store, &bus, opts);
    let mcp = McpServer::new(services, bus.clone(), McpConfig::new(export_dir, "svc-tok"));
    (bus, pool, service, mcp)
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

fn drain_acp_events(rx: &mut tokio::sync::broadcast::Receiver<BusEvent>) -> Vec<BusEvent> {
    let mut out = Vec::new();
    while let Ok(evt) = rx.try_recv() {
        if evt.topic == "hub.acp.updated" {
            out.push(evt);
        }
    }
    out
}

async fn deliver_and_activate_feedback_widget(
    mcp: &McpServer,
    artifact_service: &ArtifactService,
    id: i64,
    slug: &str,
    session_id: &str,
) -> String {
    let resp = call_tool(
        mcp,
        id,
        "canvas_deliver",
        json!({
            "artifactId": slug,
            "kind": "rich",
            "title": format!("Monitor {slug}"),
            "sourceSessionId": session_id,
            "content": { "blocks": [{ "type": "kpi", "label": "State", "value": "OK" }] },
            "liveProposal": {
                "sources": [{ "id": "push-1", "type": "push", "topic": format!("mon.{slug}") }],
                "acpFeedback": [{ "summary": format!("Feedback {slug}"), "cooldownSec": 60 }]
            }
        }),
    )
    .await;
    assert!(resp.error.is_none(), "deliver error: {:?}", resp.error);
    let wid = resp.result.expect("result")["structuredContent"]["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();
    artifact_service
        .activate_live(&wid, true)
        .expect("activate monitor");
    wid
}

#[tokio::test]
async fn ui_and_mcp_archive_produce_identical_state_cascade_rules_and_events() {
    let root_ui = make_temp_dir("archive-ui");
    let root_mcp = make_temp_dir("archive-mcp");
    let cwd_ui = make_temp_dir("archive-cwd-ui");
    let cwd_mcp = make_temp_dir("archive-cwd-mcp");

    let (bus_ui, _pool_ui, svc_ui, mcp_ui) = make_service_and_mcp(&root_ui);
    let (bus_mcp, _pool_mcp, svc_mcp, mcp_mcp) = make_service_and_mcp(&root_mcp);
    let art_ui = ArtifactService::new(
        svc_ui.store().clone(),
        bus_ui.clone(),
        AppPaths::from_data_dir(root_ui.as_path()),
    );
    let art_mcp = ArtifactService::new(
        svc_mcp.store().clone(),
        bus_mcp.clone(),
        AppPaths::from_data_dir(root_mcp.as_path()),
    );

    let sid = "acp-parity-arch";
    let rec_ui = make_session_record(
        sid,
        DEFAULT_CANVAS_ID,
        "Parity Archive",
        cwd_ui.to_str().unwrap(),
        AcpSessionStatus::Done,
    );
    let rec_mcp = make_session_record(
        sid,
        DEFAULT_CANVAS_ID,
        "Parity Archive",
        cwd_mcp.to_str().unwrap(),
        AcpSessionStatus::Done,
    );
    svc_ui.store().upsert_acp_session(&rec_ui).expect("seed ui");
    svc_mcp
        .store()
        .upsert_acp_session(&rec_mcp)
        .expect("seed mcp");

    let wid_ui =
        deliver_and_activate_feedback_widget(&mcp_ui, &art_ui, 1, "arch-parity", sid).await;
    let wid_mcp =
        deliver_and_activate_feedback_widget(&mcp_mcp, &art_mcp, 1, "arch-parity", sid).await;
    assert_eq!(wid_ui, wid_mcp);

    let mut rx_ui = bus_ui.subscribe();
    let mut rx_mcp = bus_mcp.subscribe();

    // Archive via UI adapter path
    let ui_outcome = svc_ui
        .archive(AcpArchiveSessionParams {
            session_id: sid.to_string(),
            timeline: None,
            cascade_artifacts: CascadeArtifactsPolicy::Archive,
            force: true,
            origin: "ui:acp_archive".to_string(),
        })
        .await
        .expect("ui archive");

    // Archive via MCP adapter path
    let mcp_resp = call_tool(
        &mcp_mcp,
        2,
        "acp_archive",
        json!({
            "sessionId": sid,
            "cascadeArtifacts": "archive"
        }),
    )
    .await;
    assert!(mcp_resp.error.is_none(), "mcp error: {:?}", mcp_resp.error);
    let mcp_body = &mcp_resp.result.expect("result")["structuredContent"];

    // 1. Storage state parity
    let stored_ui = svc_ui
        .store()
        .get_acp_session(sid)
        .expect("get ui")
        .expect("ui row");
    let stored_mcp = svc_mcp
        .store()
        .get_acp_session(sid)
        .expect("get mcp")
        .expect("mcp row");
    assert_eq!(stored_ui.archived, stored_mcp.archived);
    assert!(stored_ui.archived);
    assert_eq!(stored_ui.visible, stored_mcp.visible);
    assert!(!stored_ui.visible);
    assert!(stored_ui.archived_at.is_some() && stored_mcp.archived_at.is_some());
    assert!(!ui_outcome.already_archived);
    assert_eq!(mcp_body["alreadyArchived"], json!(false));

    // 2. Cascade artifact outcome parity
    assert_eq!(
        serde_json::to_value(&ui_outcome.affected_artifacts).unwrap(),
        mcp_body["affectedArtifacts"]
    );
    assert_eq!(ui_outcome.affected_artifacts.count, 1);
    let pkg_ui = svc_ui.store().get_widget(&wid_ui).unwrap().unwrap();
    let pkg_mcp = svc_mcp.store().get_widget(&wid_mcp).unwrap().unwrap();
    assert!(pkg_ui
        .manifest
        .artifact
        .as_ref()
        .unwrap()
        .archived_at
        .is_some());
    assert!(pkg_mcp
        .manifest
        .artifact
        .as_ref()
        .unwrap()
        .archived_at
        .is_some());

    // 3. Feedback rules disabled parity
    assert!(
        !art_ui
            .list_managed_feedback_rules_for_widget(&wid_ui)
            .unwrap()[0]
            .enabled
    );
    assert!(
        !art_mcp
            .list_managed_feedback_rules_for_widget(&wid_mcp)
            .unwrap()[0]
            .enabled
    );

    // 4. Published hub.acp.updated event payload parity (only source differs)
    let evts_ui = drain_acp_events(&mut rx_ui);
    let evts_mcp = drain_acp_events(&mut rx_mcp);
    assert_eq!(evts_ui.len(), 1);
    assert_eq!(evts_mcp.len(), 1);
    assert_eq!(evts_ui[0].source, "ui:acp_archive");
    assert_eq!(evts_mcp[0].source, "mcp:acp_archive");
    assert_eq!(evts_ui[0].payload, evts_mcp[0].payload);
    assert_eq!(evts_ui[0].payload["action"], json!("archived"));

    // 5. Rejects cascadeArtifacts: "delete" on both UI and MCP paths
    let ui_bad = svc_ui
        .archive(AcpArchiveSessionParams {
            session_id: sid.to_string(),
            timeline: None,
            cascade_artifacts: CascadeArtifactsPolicy::Delete,
            force: true,
            origin: "ui:acp_archive".to_string(),
        })
        .await;
    assert!(matches!(ui_bad, Err(AcpSessionError::InvalidParams(_))));

    let mcp_bad = call_tool(
        &mcp_mcp,
        3,
        "acp_archive",
        json!({ "sessionId": sid, "cascadeArtifacts": "delete" }),
    )
    .await;
    assert!(mcp_bad.error.is_some());

    let _ = std::fs::remove_dir_all(&root_ui);
    let _ = std::fs::remove_dir_all(&root_mcp);
    let _ = std::fs::remove_dir_all(&cwd_ui);
    let _ = std::fs::remove_dir_all(&cwd_mcp);
}

#[tokio::test]
async fn ui_and_mcp_delete_produce_identical_state_cascade_cleanup_and_events() {
    let root_ui = make_temp_dir("delete-ui");
    let root_mcp = make_temp_dir("delete-mcp");
    let cwd_ui = make_temp_dir("delete-cwd-ui");
    let cwd_mcp = make_temp_dir("delete-cwd-mcp");

    let (bus_ui, _pool_ui, svc_ui, mcp_ui) = make_service_and_mcp(&root_ui);
    let (bus_mcp, _pool_mcp, svc_mcp, mcp_mcp) = make_service_and_mcp(&root_mcp);
    let art_ui = ArtifactService::new(
        svc_ui.store().clone(),
        bus_ui.clone(),
        AppPaths::from_data_dir(root_ui.as_path()),
    );
    let art_mcp = ArtifactService::new(
        svc_mcp.store().clone(),
        bus_mcp.clone(),
        AppPaths::from_data_dir(root_mcp.as_path()),
    );

    let sid = "acp-parity-del";
    svc_ui
        .store()
        .upsert_acp_session(&make_session_record(
            sid,
            DEFAULT_CANVAS_ID,
            "Parity Delete",
            cwd_ui.to_str().unwrap(),
            AcpSessionStatus::Done,
        ))
        .expect("seed ui");
    svc_mcp
        .store()
        .upsert_acp_session(&make_session_record(
            sid,
            DEFAULT_CANVAS_ID,
            "Parity Delete",
            cwd_mcp.to_str().unwrap(),
            AcpSessionStatus::Done,
        ))
        .expect("seed mcp");

    let wid_ui = deliver_and_activate_feedback_widget(&mcp_ui, &art_ui, 1, "del-parity", sid).await;
    let wid_mcp =
        deliver_and_activate_feedback_widget(&mcp_mcp, &art_mcp, 1, "del-parity", sid).await;

    // Seed disk mirrors & session attachments on both
    std::fs::create_dir_all(root_ui.join("widgets").join(&wid_ui)).unwrap();
    std::fs::create_dir_all(root_mcp.join("widgets").join(&wid_mcp)).unwrap();
    std::fs::create_dir_all(root_ui.join("acp-attachments").join(sid)).unwrap();
    std::fs::create_dir_all(root_mcp.join("acp-attachments").join(sid)).unwrap();

    let mut rx_ui = bus_ui.subscribe();
    let mut rx_mcp = bus_mcp.subscribe();

    // Delete via UI adapter path
    let ui_del = svc_ui
        .delete(AcpDeleteSessionParams {
            session_id: sid.to_string(),
            confirmed: true,
            force: true,
            cascade_artifacts: CascadeArtifactsPolicy::Delete,
            origin: "ui:acp_destroy".to_string(),
        })
        .await
        .expect("ui delete");

    // Delete via MCP adapter path
    let mcp_resp = call_tool(
        &mcp_mcp,
        2,
        "acp_delete",
        json!({
            "sessionId": sid,
            "confirmed": true,
            "cascadeArtifacts": "delete"
        }),
    )
    .await;
    assert!(
        mcp_resp.error.is_none(),
        "mcp delete err: {:?}",
        mcp_resp.error
    );
    let mcp_body = &mcp_resp.result.expect("result")["structuredContent"];

    // 1. Storage & live state deleted
    assert!(ui_del.deleted);
    assert_eq!(mcp_body["deleted"], json!(true));
    assert!(svc_ui.store().get_acp_session(sid).unwrap().is_none());
    assert!(svc_mcp.store().get_acp_session(sid).unwrap().is_none());
    assert!(svc_ui.store().get_widget(&wid_ui).unwrap().is_none());
    assert!(svc_mcp.store().get_widget(&wid_mcp).unwrap().is_none());

    // 2. Cascade summary parity
    assert_eq!(
        serde_json::to_value(&ui_del.affected_artifacts).unwrap(),
        mcp_body["affectedArtifacts"]
    );
    assert_eq!(ui_del.affected_artifacts.count, 1);

    // 3. Feedback rules, widget disk dirs & attachments cleaned up on both
    assert!(art_ui
        .list_managed_feedback_rules_for_widget(&wid_ui)
        .unwrap()
        .is_empty());
    assert!(art_mcp
        .list_managed_feedback_rules_for_widget(&wid_mcp)
        .unwrap()
        .is_empty());
    assert!(!root_ui.join("widgets").join(&wid_ui).exists());
    assert!(!root_mcp.join("widgets").join(&wid_mcp).exists());
    assert!(!root_ui.join("acp-attachments").join(sid).exists());
    assert!(!root_mcp.join("acp-attachments").join(sid).exists());

    // 4. Event parity
    let evts_ui = drain_acp_events(&mut rx_ui);
    let evts_mcp = drain_acp_events(&mut rx_mcp);
    assert_eq!(evts_ui.len(), 1);
    assert_eq!(evts_mcp.len(), 1);
    assert_eq!(evts_ui[0].source, "ui:acp_destroy");
    assert_eq!(evts_mcp[0].source, "mcp:acp_delete");
    assert_eq!(evts_ui[0].payload, evts_mcp[0].payload);
    assert_eq!(evts_ui[0].payload["action"], json!("deleted"));

    // 5. Drawer deletion rejected by service
    let drawer_err = svc_ui
        .delete(AcpDeleteSessionParams {
            session_id: ACP_DRAWER_SESSION_ID.to_string(),
            confirmed: true,
            force: true,
            cascade_artifacts: CascadeArtifactsPolicy::Keep,
            origin: "ui:acp_destroy".to_string(),
        })
        .await;
    assert!(matches!(drawer_err, Err(AcpSessionError::InvalidParams(_))));

    let _ = std::fs::remove_dir_all(&root_ui);
    let _ = std::fs::remove_dir_all(&root_mcp);
    let _ = std::fs::remove_dir_all(&cwd_ui);
    let _ = std::fs::remove_dir_all(&cwd_mcp);
}

#[tokio::test]
async fn service_handles_create_recent_cwds_layout_restore_and_unified_state_merge() {
    let root = make_temp_dir("lifecycle");
    let cwd = make_temp_dir("lifecycle-cwd");
    let cwd_str = cwd.to_string_lossy().to_string();
    let (_bus, pool, service, mcp) = make_service_and_mcp(&root);

    // Create canvas "second"
    service
        .store()
        .create_canvas("second", "Second Canvas")
        .expect("create second canvas");

    // 1. Create session + recent_cwds
    let created = service
        .create(AcpCreateSessionParams {
            session_id: Some("acp-svc-1".into()),
            canvas_id: Some(DEFAULT_CANVAS_ID.into()),
            title: None,
            engine: "claude".into(),
            command: None,
            args: vec![],
            cwd: cwd_str.clone(),
            system_prompt: None,
            model_id: Some("claude-sonnet-4".into()),
            thought_level: Some("medium".into()),
            permission_mode: Some(AcpPermissionMode::Ask),
            auto_deliver_artifacts: Some(true),
            x: Some(120.0),
            y: Some(160.0),
            w: Some(400),
            h: Some(300),
            z_index: None,
            pinned: Some(false),
        })
        .await
        .expect("create session");
    assert_eq!(created.session_id, "acp-svc-1");
    assert_eq!(service.list_recent_cwds().unwrap(), vec![cwd_str.clone()]);

    let remaining = service.remove_recent_cwd(&cwd_str).unwrap();
    assert!(remaining.is_empty());

    // 2. Unified merge rule: pool status + acp_state override SQLite consistently for UI & MCP
    pool.register_session_in_canvas(
        AcpSessionSpec {
            session_id: "acp-svc-1".into(),
            canvas_id: DEFAULT_CANVAS_ID.into(),
            engine: "claude".into(),
            title: "Updated Runtime Title".into(),
            cwd: cwd_str.clone(),
            model_id: Some("claude-opus-4".into()),
            thought_level: Some("high".into()),
            permission_mode: AcpPermissionMode::AutoSession,
            auto_deliver_artifacts: true,
            ..AcpSessionSpec::default()
        },
        Some(DEFAULT_CANVAS_ID),
    )
    .await;
    pool.acp_state().register_session(AcpLiveSessionMeta {
        session_id: "acp-svc-1".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Updated Runtime Title".into(),
        engine: "claude".into(),
        model: Some("claude-opus-4".into()),
        permission_mode: AcpPermissionMode::AutoSession,
        auto_deliver_artifacts: true,
        observer_paused: false,
        cwd: cwd_str.clone(),
        remote_session_id: Some("remote-99".into()),
        status: AcpSessionStatus::Running,
        last_error: None,
        archived: false,
        visible: true,
        connected: false,
        is_drawer: false,
        created_at: created.created_at,
        updated_at: created.updated_at + 10,
    });

    let ui_cards = service
        .list_canvas_cards(Some(DEFAULT_CANVAS_ID))
        .await
        .expect("ui list");
    assert_eq!(ui_cards.len(), 1);
    assert_eq!(ui_cards[0].title, "Updated Runtime Title");
    assert_eq!(ui_cards[0].model.as_deref(), Some("claude-opus-4"));
    assert_eq!(ui_cards[0].thought_level.as_deref(), Some("high"));

    let mcp_list = service
        .list_for_mcp(AcpListForMcpParams {
            canvas_id: Some(DEFAULT_CANVAS_ID.into()),
            include_archived: false,
            exclude_session_id: None,
        })
        .await
        .expect("mcp list");
    assert_eq!(mcp_list.count, 1);
    assert_eq!(mcp_list.sessions[0].title, "Updated Runtime Title");
    assert_eq!(mcp_list.sessions[0].model.as_deref(), Some("claude-opus-4"));

    let mcp_read = service
        .read_for_mcp(AcpReadForMcpParams {
            session_id: "acp-svc-1".into(),
            limit: 10,
            before_seq: None,
            include_tool_calls: false,
        })
        .await
        .expect("mcp read");
    assert_eq!(mcp_read.title, "Updated Runtime Title");
    assert_eq!(mcp_read.model.as_deref(), Some("claude-opus-4"));

    // 3. Layout update moves session to "second" canvas and syncs live state
    let moved = service
        .update_layout(AcpUpdateSessionLayoutParams {
            session_id: "acp-svc-1".into(),
            canvas_id: "second".into(),
            x: 200.0,
            y: 240.0,
            w: 420,
            h: 320,
            visible: Some(true),
            z_index: Some(5),
            pinned: Some(true),
        })
        .expect("update layout");
    assert!(moved);
    let stored_moved = service
        .store()
        .get_acp_session("acp-svc-1")
        .unwrap()
        .unwrap();
    assert_eq!(stored_moved.canvas_id, "second");
    assert!(stored_moved.pinned);
    assert_eq!(
        pool.acp_state()
            .get_live_session("acp-svc-1")
            .unwrap()
            .canvas_id,
        "second"
    );

    // 4. Archive + restore
    let _ = service
        .archive(AcpArchiveSessionParams {
            session_id: "acp-svc-1".into(),
            timeline: Some(vec![AcpTimelineItem::User {
                id: "u1".into(),
                text: "hi".into(),
                attachments: vec![],
                ts: 2_000,
            }]),
            cascade_artifacts: CascadeArtifactsPolicy::Keep,
            force: true,
            origin: "ui:acp_archive".into(),
        })
        .await
        .expect("archive");

    let restored = service
        .restore(AcpRestoreSessionParams {
            session_id: "acp-svc-1".into(),
            fallback_canvas_id: None,
        })
        .await
        .expect("restore")
        .expect("restored record");
    assert!(!restored.archived);
    assert!(restored.visible);

    // Also verify MCP acp_read matches after restore
    let read_after_restore =
        call_tool(&mcp, 1, "acp_read", json!({ "sessionId": "acp-svc-1" })).await;
    assert!(read_after_restore.error.is_none());

    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&cwd);
}
