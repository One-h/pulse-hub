use async_trait::async_trait;
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::{
    AppPaths, AutoLayoutInput, AutoLayoutStrategy, CanvasDeletionHook, CanvasService,
    CreateCanvasInput, InstallOptions, Origin, Placement, RenameCanvasInput, SaveLayoutsInput,
    WidgetService,
};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::{
    CanvasLayoutItem, CanvasViewport, CanvasZone, CanvasZoneColor, DEFAULT_CANVAS_ID,
};
use hub_contracts::desktop::DesktopSettings;
use hub_store::{CanvasDeleteOutcome, StateStore};
use serde_json::json;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::time::{timeout, Duration};
use uuid::Uuid;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pulse-hub-canvas-svc-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_services(root: &std::path::Path) -> (CanvasService, WidgetService, EventBus, AppPaths) {
    let paths = AppPaths::from_data_dir(root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    std::fs::create_dir_all(&paths.artifacts_dir).expect("artifacts dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export dir");
    std::fs::create_dir_all(&paths.acp_attachments_dir).expect("acp attachments dir");
    let store = StateStore::open_in_memory().expect("open store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let canvas_service = CanvasService::new(store.clone(), bus.clone(), paths.clone());
    let widget_svc = WidgetService::new(store, bus.clone(), paths.clone());
    (canvas_service, widget_svc, bus, paths)
}

fn make_regular_widget(id: &str, pinned: bool) -> WidgetPackage {
    WidgetPackage {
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
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: pinned,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

fn make_artifact_widget(artifact_id: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: format!("com.pulsehub.artifact.{artifact_id}"),
            name: "Artifact Card".into(),
            version: "0.1.0".into(),
            author: "acp:canvas_deliver".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 420, h: 320 },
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
                source_session_id: None,
                artifact_id: artifact_id.into(),
                version: 1,
                source_url: None,
                source_path: None,
                source_mtime_ms: None,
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

fn make_acp_session(
    session_id: &str,
    canvas_id: &str,
    x: f64,
    y: f64,
    visible: bool,
    pinned: bool,
    archived: bool,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: canvas_id.into(),
        title: session_id.into(),
        engine: "codex".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived,
        x,
        y,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible,
        z_index: 1,
        pinned,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::default(),
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: if archived { Some(100) } else { None },
        created_at: 100,
        updated_at: 100,
    }
}

#[derive(Default)]
struct RecordingDeletionHook {
    calls: Mutex<Vec<(String, CanvasDeleteOutcome)>>,
}

#[async_trait]
impl CanvasDeletionHook for RecordingDeletionHook {
    async fn on_canvas_deleted(&self, canvas_id: &str, outcome: &CanvasDeleteOutcome) {
        if let Ok(mut guard) = self.calls.lock() {
            guard.push((canvas_id.to_string(), outcome.clone()));
        }
    }
}

#[tokio::test]
async fn canvas_crud_and_deletion_hook_handle_sessions_artifacts_and_settings() {
    let root = make_temp_root("crud-delete-hook");
    let (base_canvas, widget_svc, bus, _paths) = make_services(&root);
    let hook = Arc::new(RecordingDeletionHook::default());
    let canvas_svc = base_canvas.with_deletion_hook(hook.clone());
    let mut rx = bus.subscribe();

    // Default canvas exists on initial boot
    let initial = canvas_svc.list().expect("list canvases");
    assert_eq!(initial.len(), 1);
    assert_eq!(initial[0].id, DEFAULT_CANVAS_ID);

    // Create canvas with explicit ID
    let created = canvas_svc
        .create(CreateCanvasInput {
            id: Some("ops".into()),
            name: "运维看板".into(),
            origin: Origin::UiCanvasCreate,
        })
        .expect("create ops");
    assert_eq!(created.id, "ops");
    assert_eq!(created.name, "运维看板");
    let evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("create event timeout")
        .expect("create event");
    assert_eq!(evt.topic, "hub.canvas.updated");
    assert_eq!(evt.source, "ui:canvas.create");
    assert_eq!(evt.payload["canvas"]["id"], "ops");

    // Rename canvas
    let renamed = canvas_svc
        .rename(RenameCanvasInput {
            id: "ops".into(),
            name: "核心运维".into(),
            origin: Origin::UiCanvasRename,
        })
        .expect("rename ops");
    assert!(renamed);
    let evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("rename event timeout")
        .expect("rename event");
    assert_eq!(evt.topic, "hub.canvas.updated");
    assert_eq!(evt.source, "ui:canvas.rename");
    assert_eq!(evt.payload["canvasId"], "ops");
    assert_eq!(evt.payload["name"], "核心运维");

    // Point DesktopSettings active_canvas_id + edge slot at `ops`
    let mut settings = DesktopSettings {
        active_canvas_id: "ops".into(),
        ..Default::default()
    };
    settings.edge_summon.left.canvas_id = "ops".into();
    widget_svc
        .store()
        .save_desktop_settings(&settings, EventBus::now_ms())
        .expect("save settings");

    // Seed ACP sessions on `ops` (2 non-drawer + acp-drawer) and 1 on `default`
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-ops-1",
            "ops",
            100.0,
            100.0,
            true,
            false,
            false,
        ))
        .expect("seed acp-ops-1");
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-ops-2",
            "ops",
            200.0,
            100.0,
            true,
            false,
            true,
        ))
        .expect("seed acp-ops-2");
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-drawer",
            "ops",
            0.0,
            0.0,
            false,
            false,
            false,
        ))
        .expect("seed drawer");
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-default-keep",
            DEFAULT_CANVAS_ID,
            100.0,
            100.0,
            true,
            false,
            false,
        ))
        .expect("seed default session");

    // Seed an exclusive artifact widget on `ops`
    let art = make_artifact_widget("ops-summary");
    widget_svc
        .store()
        .upsert_widget(&art, 1_000)
        .expect("upsert artifact");
    canvas_svc
        .save_layout(CanvasLayoutItem {
            canvas_id: "ops".into(),
            widget_id: art.manifest.id.clone(),
            x: 80.0,
            y: 80.0,
            w: 420,
            h: 320,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout artifact");

    // Also install a regular widget via WidgetService::install(NextSlot) -> CanvasService::place_widget
    let regular = make_regular_widget("com.pulsehub.ops-widget", false);
    widget_svc
        .install(
            regular.clone(),
            InstallOptions {
                placement: Some(Placement::NextSlot {
                    canvas_id: "ops".into(),
                }),
                origin: Origin::UiInstall,
            },
        )
        .expect("install regular widget");
    let _ = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("install event");

    // Deleting default canvas must fail
    assert!(canvas_svc
        .delete(DEFAULT_CANVAS_ID, Origin::UiCanvasDelete)
        .await
        .is_err());

    // Deleting missing canvas is a no-op and does NOT invoke the deletion hook
    let missing_res = canvas_svc
        .delete("non-existent", Origin::UiCanvasDelete)
        .await
        .expect("delete missing");
    assert!(!missing_res.outcome.deleted);
    assert!(hook.calls.lock().expect("lock").is_empty());

    // Delete `ops` via CanvasService::delete
    let del_res = canvas_svc
        .delete("ops", Origin::UiCanvasDelete)
        .await
        .expect("delete ops");
    assert!(del_res.outcome.deleted);
    assert_eq!(del_res.active_canvas_id, DEFAULT_CANVAS_ID);
    let updated_settings = del_res.updated_settings.expect("settings reset");
    assert_eq!(updated_settings.active_canvas_id, DEFAULT_CANVAS_ID);
    assert_eq!(
        updated_settings.edge_summon.left.canvas_id,
        DEFAULT_CANVAS_ID
    );

    // Verify CanvasDeletionHook received exact outcome
    let calls = hook.calls.lock().expect("lock").clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "ops");
    assert_eq!(
        calls[0].1.deleted_session_ids,
        vec!["acp-ops-1".to_string(), "acp-ops-2".to_string()]
    );
    assert_eq!(
        calls[0].1.deleted_artifact_widget_ids,
        vec!["com.pulsehub.artifact.ops-summary".to_string()]
    );

    // Verify ACP session records follow original controls.rs / store semantics
    assert!(widget_svc
        .store()
        .get_acp_session("acp-ops-1")
        .expect("get ops-1")
        .is_none());
    assert!(widget_svc
        .store()
        .get_acp_session("acp-ops-2")
        .expect("get ops-2")
        .is_none());
    let drawer = widget_svc
        .store()
        .get_acp_session("acp-drawer")
        .expect("get drawer")
        .expect("drawer preserved");
    assert_eq!(drawer.canvas_id, DEFAULT_CANVAS_ID);
    assert!(widget_svc
        .store()
        .get_acp_session("acp-default-keep")
        .expect("get default")
        .is_some());

    // Exclusive artifact deleted, regular widget preserved
    assert!(widget_svc
        .store()
        .get_widget("com.pulsehub.artifact.ops-summary")
        .expect("get artifact")
        .is_none());
    assert!(widget_svc
        .store()
        .get_widget("com.pulsehub.ops-widget")
        .expect("get regular")
        .is_some());

    // Published events: hub.widget.deleted then hub.canvas.updated
    let evt_w = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("widget deleted evt")
        .expect("recv");
    assert_eq!(evt_w.topic, "hub.widget.deleted");
    assert_eq!(evt_w.source, "ui:canvas.delete");
    assert_eq!(
        evt_w.payload["widgetId"],
        "com.pulsehub.artifact.ops-summary"
    );

    let evt_c = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("canvas deleted evt")
        .expect("recv");
    assert_eq!(evt_c.topic, "hub.canvas.updated");
    assert_eq!(evt_c.source, "ui:canvas.delete");
    assert_eq!(evt_c.payload["canvasId"], "ops");
    assert_eq!(evt_c.payload["deleted"], true);

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn layouts_place_widget_remove_widget_and_auto_layout_work_end_to_end() {
    let root = make_temp_root("layouts-auto");
    let (canvas_svc, widget_svc, bus, _paths) = make_services(&root);
    let mut rx = bus.subscribe();

    let w1 = make_regular_widget("com.pulsehub.w1", false);
    let w2 = make_regular_widget("com.pulsehub.w2", true);
    widget_svc
        .store()
        .upsert_widget(&w1, 100)
        .expect("upsert w1");
    widget_svc
        .store()
        .upsert_widget(&w2, 100)
        .expect("upsert w2");

    // Validation rejects zero dimensions
    assert!(canvas_svc
        .save_layout(CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: "com.pulsehub.w1".into(),
            x: 10.0,
            y: 10.0,
            w: 0,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .is_err());

    // place_widget assigns next slot and is idempotent if already placed
    let placed_1 = canvas_svc
        .place_widget(DEFAULT_CANVAS_ID, &w1)
        .expect("place w1")
        .expect("first placement");
    assert_eq!(placed_1.x, 60.0);
    assert_eq!(placed_1.y, 80.0);
    assert!(canvas_svc
        .place_widget(DEFAULT_CANVAS_ID, &w1)
        .expect("idempotent")
        .is_none());

    let placed_2 = canvas_svc
        .place_widget("", &w2)
        .expect("place w2")
        .expect("pinned placement");
    assert_eq!(placed_2.canvas_id, DEFAULT_CANVAS_ID);
    assert!(placed_2.pinned);
    assert_eq!((placed_2.x, placed_2.y), (942.0, 72.0));

    // save_layouts batch publishes hub.layout.updated with McpCanvasLayout origin
    let batch = canvas_svc
        .save_layouts(SaveLayoutsInput {
            items: vec![CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "com.pulsehub.w1".into(),
                x: 200.0,
                y: 160.0,
                w: 320,
                h: 180,
                visible: true,
                z_index: 5,
                pinned: false,
            }],
            origin: Origin::McpCanvasLayout,
        })
        .expect("save_layouts");
    assert_eq!(batch.count, 1);
    assert_eq!(batch.rendered_boxes.len(), 1);
    let evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("save_layouts evt")
        .expect("recv");
    assert_eq!(evt.topic, "hub.layout.updated");
    assert_eq!(evt.source, "mcp:canvas_layout");

    // Seed an active ACP card + drawer + observer on default canvas, then run auto_layout
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-active",
            DEFAULT_CANVAS_ID,
            -900.0,
            -900.0,
            true,
            false,
            false,
        ))
        .expect("seed acp-active");
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-drawer",
            DEFAULT_CANVAS_ID,
            -500.0,
            -500.0,
            true,
            false,
            false,
        ))
        .expect("seed acp-drawer");
    widget_svc
        .store()
        .upsert_acp_session(&make_acp_session(
            "acp-observer-1",
            DEFAULT_CANVAS_ID,
            -500.0,
            -500.0,
            true,
            false,
            false,
        ))
        .expect("seed acp-observer");

    let auto_res = canvas_svc
        .auto_layout(AutoLayoutInput {
            canvas_id: None,
            strategy: AutoLayoutStrategy::Grid,
            columns: Some(2),
            gap: None,
            sync_zones: false,
            origin: Origin::UiAutoLayout,
        })
        .expect("auto_layout");
    // w2 is pinned so only w1 is re-laid out; only acp-active (not drawer/observer) is laid out
    assert_eq!(auto_res.widgets.len(), 1);
    assert_eq!(auto_res.widgets[0].widget_id, "com.pulsehub.w1");
    assert_eq!(auto_res.acp_sessions.len(), 1);
    assert_eq!(auto_res.acp_sessions[0].widget_id, "acp-active");
    assert_eq!(auto_res.rendered_boxes.len(), 2);

    let stored_acp = widget_svc
        .store()
        .get_acp_session("acp-active")
        .expect("get acp")
        .expect("exists");
    assert!(stored_acp.x >= 60.0 && stored_acp.y >= 80.0);

    let evt_layout = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("auto layout evt")
        .expect("recv");
    assert_eq!(evt_layout.topic, "hub.layout.updated");
    assert_eq!(evt_layout.source, "ui:auto_layout");

    let evt_acp = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("auto acp evt")
        .expect("recv");
    assert_eq!(evt_acp.topic, "hub.acp.updated");
    assert_eq!(evt_acp.source, "ui:auto_layout");
    assert_eq!(evt_acp.payload["action"], "auto_layout");

    // remove_widget removes from canvas and emits hub.layout.updated
    assert!(canvas_svc
        .remove_widget(
            DEFAULT_CANVAS_ID,
            "com.pulsehub.w1",
            Origin::UiCanvasRemoveWidget
        )
        .expect("remove widget"));
    assert!(!canvas_svc
        .remove_widget(
            DEFAULT_CANVAS_ID,
            "com.pulsehub.w1",
            Origin::UiCanvasRemoveWidget
        )
        .expect("idempotent remove"));
    let evt_rm = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("remove evt")
        .expect("recv");
    assert_eq!(evt_rm.topic, "hub.layout.updated");
    assert_eq!(evt_rm.source, "ui:canvas.remove_widget");
    assert_eq!(evt_rm.payload["removed"], true);

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn zones_and_viewports_round_trip_and_broadcast_events() {
    let root = make_temp_root("zones-viewports");
    let (canvas_svc, _widget_svc, bus, _paths) = make_services(&root);
    let mut rx = bus.subscribe();

    let zone = CanvasZone {
        id: "zone-a".into(),
        canvas_id: "".into(),
        title: "Backend".into(),
        color: CanvasZoneColor::Teal,
        x: 40.0,
        y: 60.0,
        w: 400.0,
        h: 300.0,
        z_index: 1,
        collapsed: false,
        updated_at: 0,
    };
    let saved_zone = canvas_svc
        .upsert_zone(&zone, Origin::UiCanvasZonesUpsert)
        .expect("upsert zone");
    assert_eq!(saved_zone.canvas_id, DEFAULT_CANVAS_ID);
    assert_eq!(canvas_svc.list_zones(None).expect("list zones").len(), 1);
    let evt_up = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("zone upsert evt")
        .expect("recv");
    assert_eq!(evt_up.topic, "hub.zones.updated");
    assert_eq!(evt_up.source, "ui:canvas_zones.upsert");

    assert!(canvas_svc
        .delete_zone("zone-a", Origin::UiCanvasZonesDelete)
        .expect("delete zone"));
    assert!(canvas_svc
        .list_zones(Some(DEFAULT_CANVAS_ID))
        .expect("empty zones")
        .is_empty());
    let evt_del = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("zone delete evt")
        .expect("recv");
    assert_eq!(evt_del.topic, "hub.zones.updated");
    assert_eq!(evt_del.source, "ui:canvas_zones.delete");
    assert_eq!(evt_del.payload["deletedId"], "zone-a");

    // Viewports
    let saved_vp = canvas_svc
        .save_viewport(
            DEFAULT_CANVAS_ID,
            CanvasViewport {
                offset_x: 120.0,
                offset_y: -40.0,
                scale: 1.25,
            },
        )
        .expect("save viewport");
    assert_eq!(saved_vp.scale, 1.25);
    let viewports = canvas_svc.list_viewports().expect("list viewports");
    assert_eq!(viewports.get(DEFAULT_CANVAS_ID), Some(&saved_vp));

    let _ = std::fs::remove_dir_all(&root);
}
