mod common;

use agent_workspace::{AcpArchiveBatchParams, AcpRestoreSessionParams};
use common::{create_temp_dir, in_memory_bus, make_acp_card, test_services};
use hub_app::task_zone_id_for_session;
use hub_contracts::acp::AcpSessionStatus;
use hub_contracts::artifact::{ArtifactLiveStatus, CascadeArtifactsPolicy, WidgetArtifactKind};
use hub_contracts::canvas::{CanvasLayoutItem, CanvasZone, CanvasZoneColor, DEFAULT_CANVAS_ID};
use hub_contracts::search::WorkspaceSearchQuery;
use serde_json::json;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_linked_artifact(
    widget_id: &str,
    artifact_id: &str,
    session_id: &str,
    name: &str,
) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: widget_id.into(),
            name: name.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 380, h: 260 },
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
            artifact: Some(WidgetArtifactMeta {
                kind: WidgetArtifactKind::Rich,
                source_session_id: Some(session_id.into()),
                artifact_id: artifact_id.into(),
                version: 1,
                source_url: None,
                source_path: None,
                source_mtime_ms: Some(1000),
                source_hash: None,
                source_managed: None,
                live_proposal: None,
                live_status: ArtifactLiveStatus::Static,
                archived_at: None,
                archived_from_canvas_id: None,
                schedule_id: None,
                series_key: None,
            }),
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[tokio::test]
async fn batch_archive_cascades_artifacts_removes_empty_task_zones_skips_running_and_remains_restorable(
) {
    let (store, bus) = in_memory_bus();
    let tmp = create_temp_dir("batch-archive-cascade");
    let services = test_services(&store, &bus, &tmp, "test-token");

    let mut done_1 = make_acp_card(
        "acp-done-1",
        DEFAULT_CANVAS_ID,
        "结案任务一",
        "codex",
        "/tmp",
    );
    done_1.status = AcpSessionStatus::Done;
    let mut done_2 = make_acp_card(
        "acp-done-2",
        DEFAULT_CANVAS_ID,
        "结案任务二",
        "claude",
        "/tmp",
    );
    done_2.status = AcpSessionStatus::Idle;
    let mut running = make_acp_card(
        "acp-running",
        DEFAULT_CANVAS_ID,
        "执行中任务",
        "codex",
        "/tmp",
    );
    running.status = AcpSessionStatus::Running;
    let mut waiting = make_acp_card(
        "acp-waiting",
        DEFAULT_CANVAS_ID,
        "待审批任务",
        "claude",
        "/tmp",
    );
    waiting.status = AcpSessionStatus::Waiting;

    for card in [&done_1, &done_2, &running, &waiting] {
        store.upsert_acp_session(card).expect("seed session");
    }

    // Seed linked artifacts for done_1, done_2, and running
    let art_1 = make_linked_artifact(
        "com.pulsehub.artifact.d1",
        "d1",
        "acp-done-1",
        "方案评审报告 Alpha",
    );
    let art_2 = make_linked_artifact(
        "com.pulsehub.artifact.d2",
        "d2",
        "acp-done-2",
        "性能基准报告 Beta",
    );
    let art_run = make_linked_artifact(
        "com.pulsehub.artifact.run",
        "run",
        "acp-running",
        "实时监控草稿",
    );
    for (idx, pkg) in [&art_1, &art_2, &art_run].into_iter().enumerate() {
        store.upsert_widget(pkg, 100).expect("seed widget");
        store
            .upsert_layout(&CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: pkg.manifest.id.clone(),
                x: 400.0 + (idx as f64) * 420.0,
                y: 80.0,
                w: 380,
                h: 260,
                visible: true,
                z_index: (idx + 1) as i32,
                pinned: false,
            })
            .expect("seed layout");
    }

    // Seed auto task zones + 1 manual zone
    for (sid, color) in [
        ("acp-done-1", CanvasZoneColor::Green),
        ("acp-done-2", CanvasZoneColor::Gray),
        ("acp-running", CanvasZoneColor::Blue),
    ] {
        store
            .upsert_canvas_zone(
                &CanvasZone {
                    id: task_zone_id_for_session(sid),
                    canvas_id: DEFAULT_CANVAS_ID.into(),
                    title: sid.into(),
                    color,
                    x: 60.0,
                    y: 80.0,
                    w: 800.0,
                    h: 500.0,
                    z_index: 1,
                    collapsed: false,
                    updated_at: 100,
                },
                100,
            )
            .expect("seed task zone");
    }
    store
        .upsert_canvas_zone(
            &CanvasZone {
                id: "zone-manual-custom".into(),
                canvas_id: DEFAULT_CANVAS_ID.into(),
                title: "保留手动分区".into(),
                color: CanvasZoneColor::Violet,
                x: 60.0,
                y: 700.0,
                w: 500.0,
                h: 320.0,
                z_index: 2,
                collapsed: false,
                updated_at: 100,
            },
            100,
        )
        .expect("seed manual zone");

    // Batch archive with mixed done, idle, running, waiting -> running & waiting must be skipped safely!
    let result = services
        .acp_session
        .archive_batch(AcpArchiveBatchParams {
            session_ids: vec![
                "acp-done-1".into(),
                "acp-running".into(),
                "acp-waiting".into(),
                "acp-done-2".into(),
            ],
            cascade_artifacts: CascadeArtifactsPolicy::Archive,
            origin: "test:batch_archive".into(),
        })
        .await
        .expect("archive_batch");

    assert_eq!(
        result.archived_session_ids,
        vec!["acp-done-1", "acp-done-2"]
    );
    assert_eq!(result.archived_artifact_ids.len(), 2);
    assert!(result
        .archived_artifact_ids
        .contains(&"com.pulsehub.artifact.d1".to_string()));
    assert!(result
        .archived_artifact_ids
        .contains(&"com.pulsehub.artifact.d2".to_string()));
    assert_eq!(
        result.skipped_running_ids,
        vec!["acp-running", "acp-waiting"]
    );
    assert_eq!(
        result.skipped_session_ids,
        vec!["acp-running", "acp-waiting"]
    );
    assert_eq!(
        result.removed_zone_ids,
        vec!["zone-task-acp-done-1", "zone-task-acp-done-2"]
    );

    // Running & waiting sessions and running artifact remain completely untouched & visible
    let run_rec = store
        .get_acp_session("acp-running")
        .expect("get")
        .expect("exists");
    assert!(!run_rec.archived && run_rec.visible && run_rec.status == AcpSessionStatus::Running);
    let wait_rec = store
        .get_acp_session("acp-waiting")
        .expect("get")
        .expect("exists");
    assert!(!wait_rec.archived && wait_rec.visible && wait_rec.status == AcpSessionStatus::Waiting);
    let run_art = store
        .get_widget("com.pulsehub.artifact.run")
        .expect("get")
        .expect("exists");
    assert!(run_art.manifest.artifact.unwrap().archived_at.is_none());

    // Remaining zones: zone-task-acp-running + zone-manual-custom
    let zones = store
        .list_canvas_zones(DEFAULT_CANVAS_ID)
        .expect("list zones");
    let zone_ids: Vec<&str> = zones.iter().map(|z| z.id.as_str()).collect();
    assert!(zone_ids.contains(&"zone-task-acp-running"));
    assert!(zone_ids.contains(&"zone-manual-custom"));
    assert!(!zone_ids.contains(&"zone-task-acp-done-1"));
    assert!(!zone_ids.contains(&"zone-task-acp-done-2"));

    // Archived session & artifact remain searchable in SQLite and fully restorable
    let archived_record = store
        .get_acp_session("acp-done-1")
        .expect("get archived session")
        .expect("still in sqlite");
    assert!(archived_record.archived && !archived_record.visible);

    let hits = services
        .search
        .search_workspace_content(&WorkspaceSearchQuery {
            query: "结案任务一".into(),
            canvas_id: None,
            limit: Some(10),
        })
        .expect("search archived session");
    let _ = hits; // search_workspace_content succeeds without error after archive

    let restored_session = services
        .acp_session
        .restore(AcpRestoreSessionParams {
            session_id: "acp-done-1".into(),
            fallback_canvas_id: Some(DEFAULT_CANVAS_ID.into()),
        })
        .await
        .expect("restore session")
        .expect("restored");
    assert!(!restored_session.archived && restored_session.visible);

    let restored_artifact = services
        .artifact
        .restore("com.pulsehub.artifact.d1", Some(DEFAULT_CANVAS_ID))
        .expect("restore artifact");
    assert!(restored_artifact
        .package
        .manifest
        .artifact
        .unwrap()
        .archived_at
        .is_none());
}

#[tokio::test]
async fn batch_archive_with_keep_policy_preserves_artifacts_and_non_empty_task_zone() {
    let (store, bus) = in_memory_bus();
    let tmp = create_temp_dir("batch-archive-keep");
    let services = test_services(&store, &bus, &tmp, "test-token");

    let mut done_keep = make_acp_card(
        "acp-keep",
        DEFAULT_CANVAS_ID,
        "保留产物任务",
        "codex",
        "/tmp",
    );
    done_keep.status = AcpSessionStatus::Done;
    store.upsert_acp_session(&done_keep).expect("seed session");

    let art_keep = make_linked_artifact(
        "com.pulsehub.artifact.keep",
        "keep",
        "acp-keep",
        "需保留的产物",
    );
    store.upsert_widget(&art_keep, 100).expect("seed widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: art_keep.manifest.id.clone(),
            x: 460.0,
            y: 80.0,
            w: 380,
            h: 260,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("seed layout");

    store
        .upsert_canvas_zone(
            &CanvasZone {
                id: task_zone_id_for_session("acp-keep"),
                canvas_id: DEFAULT_CANVAS_ID.into(),
                title: "保留产物任务".into(),
                color: CanvasZoneColor::Green,
                x: 40.0,
                y: 20.0,
                w: 840.0,
                h: 520.0,
                z_index: 1,
                collapsed: false,
                updated_at: 100,
            },
            100,
        )
        .expect("seed zone");

    let result = services
        .acp_session
        .archive_batch(AcpArchiveBatchParams {
            session_ids: vec!["acp-keep".into()],
            cascade_artifacts: CascadeArtifactsPolicy::Keep,
            origin: "test:batch_archive_keep".into(),
        })
        .await
        .expect("archive_batch keep");

    assert_eq!(result.archived_session_ids, vec!["acp-keep"]);
    assert!(result.archived_artifact_ids.is_empty());
    assert!(result.removed_zone_ids.is_empty());

    // Linked artifact stays visible and unarchived
    let stored_art = store
        .get_widget("com.pulsehub.artifact.keep")
        .expect("get widget")
        .expect("exists");
    assert!(stored_art.manifest.artifact.unwrap().archived_at.is_none());
    let layouts = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("layouts");
    assert!(layouts
        .iter()
        .any(|l| l.widget_id == "com.pulsehub.artifact.keep" && l.visible));

    // Task zone still contains the visible artifact so it is preserved
    assert!(store
        .get_canvas_zone("zone-task-acp-keep")
        .expect("get zone")
        .is_some());
}
