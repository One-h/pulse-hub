use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::canvas_geometry::compute_acp_card_rendered_box_from_size;
use hub_app::{
    compute_artifact_card_rendered_box, compute_cluster_layout_for_canvas, compute_rendered_box,
    task_zone_id_for_session, AppPaths, AutoLayoutInput, AutoLayoutStrategy, CanvasService, Origin,
};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::{
    CanvasLayoutItem, CanvasZone, CanvasZoneColor, RenderedBox, DEFAULT_CANVAS_ID,
};
use hub_store::StateStore;
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_widget(id: &str, w: u32, h: u32) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w, h },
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
    }
}

fn make_artifact_widget(
    widget_id: &str,
    artifact_id: &str,
    source_session_id: Option<&str>,
    version: u32,
    source_mtime_ms: Option<i64>,
    archived_at: Option<i64>,
) -> WidgetPackage {
    let mut pkg = make_widget(widget_id, 380, 260);
    pkg.manifest.artifact = Some(WidgetArtifactMeta {
        kind: WidgetArtifactKind::Rich,
        source_session_id: source_session_id.map(ToString::to_string),
        artifact_id: artifact_id.into(),
        version,
        source_url: None,
        source_path: None,
        source_mtime_ms,
        source_hash: None,
        source_managed: None,
        live_proposal: None,
        live_status: ArtifactLiveStatus::Static,
        archived_at,
        archived_from_canvas_id: None,
        schedule_id: None,
        series_key: None,
    });
    pkg
}

fn make_session(
    session_id: &str,
    title: &str,
    status: AcpSessionStatus,
    updated_at: i64,
    x: f64,
    y: f64,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: title.into(),
        engine: "codex".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x,
        y,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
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
        permission_mode: AcpPermissionMode::default(),
        auto_deliver_artifacts: true,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 100,
        updated_at,
    }
}

fn assert_zero_overlaps(boxes: &[RenderedBox]) {
    for i in 0..boxes.len() {
        for j in (i + 1)..boxes.len() {
            let a = &boxes[i];
            let b = &boxes[j];
            let ox = a.x < b.x + b.width && b.x < a.x + a.width;
            let oy = a.y < b.y + b.height && b.y < a.y + a.height;
            assert!(!(ox && oy), "overlap detected between {a:?} and {b:?}");
        }
    }
}

#[test]
fn cluster_layout_groups_by_source_session_prioritizes_active_and_observers_with_zero_overlaps() {
    let mut s_done_recent = make_session(
        "acp-done-new",
        "已完成新任务",
        AcpSessionStatus::Done,
        5000,
        3200.0,
        1200.0,
    );
    let s_running = make_session(
        "acp-run",
        "运行中任务",
        AcpSessionStatus::Running,
        2000,
        -800.0,
        2400.0,
    );
    let s_waiting = make_session(
        "acp-wait",
        "待审批任务",
        AcpSessionStatus::Waiting,
        1500,
        4100.0,
        -400.0,
    );
    let s_idle_old = make_session(
        "acp-idle-old",
        "空闲旧任务",
        AcpSessionStatus::Idle,
        1000,
        900.0,
        3100.0,
    );
    let mut s_pinned = make_session(
        "acp-pinned",
        "置顶会话",
        AcpSessionStatus::Running,
        9000,
        40.0,
        40.0,
    );
    s_pinned.pinned = true;
    let mut s_hidden = make_session(
        "acp-hidden",
        "隐藏会话",
        AcpSessionStatus::Done,
        8000,
        500.0,
        500.0,
    );
    s_hidden.visible = false;
    s_done_recent.updated_at = 5000;

    let widgets = vec![
        // Linked to acp-run (including companion observer board + 2 regular artifacts)
        make_artifact_widget(
            "com.pulsehub.artifact.run-report",
            "run-report",
            Some("acp-run"),
            1,
            Some(1800),
            None,
        ),
        make_artifact_widget(
            "com.pulsehub.artifact.observer-acp-run",
            "observer-acp-run",
            Some("acp-run"),
            2,
            Some(1700),
            None,
        ),
        make_artifact_widget(
            "com.pulsehub.artifact.run-pr",
            "run-pr",
            Some("acp-run"),
            3,
            Some(2200),
            None,
        ),
        // Linked to acp-wait
        make_artifact_widget(
            "com.pulsehub.artifact.wait-plan",
            "wait-plan",
            Some("acp-wait"),
            1,
            Some(1600),
            None,
        ),
        // Linked to acp-done-new
        make_artifact_widget(
            "com.pulsehub.artifact.done-doc",
            "done-doc",
            Some("acp-done-new"),
            1,
            Some(4900),
            None,
        ),
        // Standalone live widget
        make_widget("com.pulsehub.monitor", 320, 200),
        // Orphan artifact (source session no longer active)
        make_artifact_widget(
            "com.pulsehub.artifact.orphan",
            "orphan",
            Some("acp-deleted"),
            1,
            Some(1000),
            None,
        ),
        // Pinned & hidden widgets that must NOT be moved
        make_widget("com.pulsehub.pinned", 300, 180),
        make_widget("com.pulsehub.hidden", 300, 180),
        // Archived artifact that must NOT be laid out
        make_artifact_widget(
            "com.pulsehub.artifact.archived",
            "archived",
            Some("acp-run"),
            1,
            Some(1000),
            Some(9999),
        ),
    ];

    let existing_layouts = vec![
        CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "com.pulsehub.pinned".into(),
            x: 24.0,
            y: 24.0,
            w: 300,
            h: 180,
            visible: true,
            z_index: 9,
            pinned: true,
        },
        CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "com.pulsehub.hidden".into(),
            x: 300.0,
            y: 300.0,
            w: 300,
            h: 180,
            visible: false,
            z_index: 1,
            pinned: false,
        },
    ];

    let sessions = vec![
        s_done_recent,
        s_running,
        s_waiting,
        s_idle_old,
        s_pinned,
        s_hidden,
    ];

    let outcome =
        compute_cluster_layout_for_canvas(&widgets, &existing_layouts, &sessions, None, None, true);

    // Pinned, hidden, and archived items are excluded from moved layouts
    assert!(outcome
        .acp_sessions
        .iter()
        .all(|s| s.widget_id != "acp-pinned" && s.widget_id != "acp-hidden"));
    assert!(outcome.widgets.iter().all(|w| {
        w.widget_id != "com.pulsehub.pinned"
            && w.widget_id != "com.pulsehub.hidden"
            && w.widget_id != "com.pulsehub.artifact.archived"
    }));

    let acp_by_id: HashMap<&str, &CanvasLayoutItem> = outcome
        .acp_sessions
        .iter()
        .map(|item| (item.widget_id.as_str(), item))
        .collect();
    let wid_by_id: HashMap<&str, &CanvasLayoutItem> = outcome
        .widgets
        .iter()
        .map(|item| (item.widget_id.as_str(), item))
        .collect();

    // Priority: running (updated 2200) -> waiting (1600) -> done (5000) -> idle (1000)
    assert!(acp_by_id["acp-run"].y < acp_by_id["acp-wait"].y);
    assert!(acp_by_id["acp-wait"].y < acp_by_id["acp-done-new"].y);
    assert!(acp_by_id["acp-done-new"].y < acp_by_id["acp-idle-old"].y);

    // Within acp-run cluster: session -> observer-* -> latest artifact (run-pr) -> older artifact (run-report)
    let run_session = acp_by_id["acp-run"];
    let run_obs = wid_by_id["com.pulsehub.artifact.observer-acp-run"];
    let run_pr = wid_by_id["com.pulsehub.artifact.run-pr"];
    let run_report = wid_by_id["com.pulsehub.artifact.run-report"];
    assert_eq!(run_obs.y, run_session.y);
    assert_eq!(run_pr.y, run_session.y);
    assert_eq!(run_report.y, run_session.y);
    assert!(run_session.x < run_obs.x);
    assert!(run_obs.x < run_pr.x);
    assert!(run_pr.x < run_report.x);

    // Standalone live monitor & orphan artifact sit in separate sections below all task clusters
    let monitor = wid_by_id["com.pulsehub.monitor"];
    let orphan = wid_by_id["com.pulsehub.artifact.orphan"];
    assert!(monitor.y > acp_by_id["acp-idle-old"].y);
    assert!(orphan.y > monitor.y);

    // Task zones generated ONLY for clusters with >= 1 artifact (3 clusters), with status colors
    assert_eq!(outcome.task_zones.len(), 3);
    let zone_by_id: HashMap<&str, _> = outcome
        .task_zones
        .iter()
        .map(|z| (z.id.as_str(), z))
        .collect();
    assert_eq!(zone_by_id["zone-task-acp-run"].color, CanvasZoneColor::Blue);
    assert_eq!(
        zone_by_id["zone-task-acp-wait"].color,
        CanvasZoneColor::Orange
    );
    assert_eq!(
        zone_by_id["zone-task-acp-done-new"].color,
        CanvasZoneColor::Green
    );
    assert!(!zone_by_id.contains_key("zone-task-acp-idle-old"));

    // Zero overlaps across ALL cards (including artifact source bar chrome)
    let widget_map: HashMap<&str, &WidgetPackage> = widgets
        .iter()
        .map(|pkg| (pkg.manifest.id.as_str(), pkg))
        .collect();
    let mut card_boxes: Vec<RenderedBox> = outcome
        .widgets
        .iter()
        .map(|item| {
            let pkg = widget_map.get(item.widget_id.as_str()).copied();
            if pkg.is_some_and(|p| p.manifest.artifact.is_some()) {
                compute_artifact_card_rendered_box(item, pkg)
            } else {
                compute_rendered_box(item, pkg)
            }
        })
        .collect();
    for item in &outcome.acp_sessions {
        card_boxes.push(compute_acp_card_rendered_box_from_size(
            item.x, item.y, item.w, item.h,
        ));
    }
    assert_zero_overlaps(&card_boxes);

    // Zero overlaps across task zones too
    let zone_boxes: Vec<RenderedBox> = outcome
        .task_zones
        .iter()
        .map(|z| RenderedBox {
            x: z.x,
            y: z.y,
            width: z.w,
            height: z.h,
        })
        .collect();
    assert_zero_overlaps(&zone_boxes);
}

#[test]
fn canvas_service_cluster_sync_zones_preserves_manual_zones_and_gathers_single_session_artifacts() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let svc = CanvasService::new(
        store.clone(),
        bus,
        AppPaths::from_data_dir(std::env::temp_dir()),
    );

    // Seed manual user zone that must NEVER be overwritten or deleted
    let manual_zone = CanvasZone {
        id: "zone-manual-keep".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "我的自定义分区".into(),
        color: CanvasZoneColor::Violet,
        x: 20.0,
        y: 20.0,
        w: 400.0,
        h: 300.0,
        z_index: 1,
        collapsed: false,
        updated_at: 100,
    };
    store
        .upsert_canvas_zone(&manual_zone, 100)
        .expect("seed manual zone");

    // Seed an existing collapsed task zone whose collapsed state must survive re-layout
    let existing_task_zone = CanvasZone {
        id: task_zone_id_for_session("acp-1"),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "旧标题".into(),
        color: CanvasZoneColor::Gray,
        x: 60.0,
        y: 80.0,
        w: 500.0,
        h: 400.0,
        z_index: 2,
        collapsed: true,
        updated_at: 100,
    };
    store
        .upsert_canvas_zone(&existing_task_zone, 100)
        .expect("seed existing task zone");

    // Seed stale auto task zone for a session that no longer exists
    let stale_task_zone = CanvasZone {
        id: task_zone_id_for_session("acp-gone"),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "已消失会话".into(),
        color: CanvasZoneColor::Green,
        x: 800.0,
        y: 800.0,
        w: 400.0,
        h: 300.0,
        z_index: 3,
        collapsed: false,
        updated_at: 100,
    };
    store
        .upsert_canvas_zone(&stale_task_zone, 100)
        .expect("seed stale zone");

    let s1 = make_session(
        "acp-1",
        "核心研发任务",
        AcpSessionStatus::Running,
        2000,
        1200.0,
        900.0,
    );
    store.upsert_acp_session(&s1).expect("seed s1");

    let art1 = make_artifact_widget(
        "com.pulsehub.artifact.a1",
        "a1",
        Some("acp-1"),
        1,
        Some(2000),
        None,
    );
    let art2 = make_artifact_widget(
        "com.pulsehub.artifact.a2",
        "a2",
        Some("acp-1"),
        2,
        Some(2100),
        None,
    );
    store.upsert_widget(&art1, 100).expect("seed art1");
    store.upsert_widget(&art2, 100).expect("seed art2");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: art1.manifest.id.clone(),
            x: 3400.0,
            y: 1800.0,
            w: 380,
            h: 260,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout art1");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: art2.manifest.id.clone(),
            x: -600.0,
            y: 1500.0,
            w: 380,
            h: 260,
            visible: true,
            z_index: 2,
            pinned: false,
        })
        .expect("layout art2");

    let res = svc
        .auto_layout(AutoLayoutInput {
            canvas_id: Some(DEFAULT_CANVAS_ID.into()),
            strategy: AutoLayoutStrategy::Cluster,
            columns: None,
            gap: None,
            sync_zones: true,
            origin: Origin::UiAutoLayout,
        })
        .expect("cluster auto_layout");

    assert_eq!(res.zones.len(), 2);
    assert!(res
        .zones
        .iter()
        .any(|z| z.id == "zone-manual-keep" && z.title == "我的自定义分区"));
    assert!(!res.zones.iter().any(|z| z.id == "zone-task-acp-gone"));

    let z1 = res
        .zones
        .iter()
        .find(|z| z.id == "zone-task-acp-1")
        .expect("zone-task-acp-1");
    assert_eq!(z1.title, "核心研发任务");
    assert_eq!(z1.color, CanvasZoneColor::Blue);
    assert!(
        z1.collapsed,
        "existing collapsed state must be preserved on sync"
    );

    // Scatter art2 far away, then call gather_session_artifacts
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: art2.manifest.id.clone(),
            x: 5200.0,
            y: 3400.0,
            w: 380,
            h: 260,
            visible: true,
            z_index: 2,
            pinned: false,
        })
        .expect("scatter art2");

    let gathered = svc
        .gather_session_artifacts(
            Some(DEFAULT_CANVAS_ID),
            "acp-1",
            Origin::UiGatherSessionArtifacts,
        )
        .expect("gather_session_artifacts");
    assert_eq!(gathered.widgets.len(), 2);
    let stored_s1 = store
        .get_acp_session("acp-1")
        .expect("get")
        .expect("exists");
    for w in &gathered.widgets {
        assert!(w.x > stored_s1.x + f64::from(stored_s1.w));
        assert!(w.x < stored_s1.x + 1400.0);
    }
}
