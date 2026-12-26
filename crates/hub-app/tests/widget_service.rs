use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::{
    remove_managed_artifact_file_if_owned, remove_widget_from_disk, write_widget_to_disk, AppPaths,
    ArtifactSourceSync, InstallOptions, Origin, Placement, RichStepInput,
    UpsertArtifactWidgetInput, WidgetService,
};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::events::HubWidgetUpdatedPayload;
use hub_store::StateStore;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use uuid::Uuid;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pulse-hub-app-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_service(root: &std::path::Path) -> (WidgetService, EventBus, AppPaths) {
    let paths = AppPaths::from_data_dir(root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    std::fs::create_dir_all(&paths.artifacts_dir).expect("artifacts dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export dir");
    std::fs::create_dir_all(&paths.acp_attachments_dir).expect("acp attachments dir");
    let store = StateStore::open_in_memory().expect("open store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let service = WidgetService::new(store, bus.clone(), paths.clone());
    (service, bus, paths)
}

fn make_regular_widget(id: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: "Radar".into(),
            version: "0.1.0".into(),
            author: "test".into(),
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

fn make_artifact_widget(
    artifact_id: &str,
    kind: WidgetArtifactKind,
    source_path: Option<&str>,
    source_managed: Option<bool>,
) -> WidgetPackage {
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
                kind,
                source_session_id: None,
                artifact_id: artifact_id.into(),
                version: 1,
                source_url: None,
                source_path: source_path.map(ToString::to_string),
                source_mtime_ms: None,
                source_hash: None,
                source_managed,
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
async fn install_writes_disk_mirror_for_regular_widget_and_places_next_slot() {
    let root = make_temp_root("install");
    let (service, bus, paths) = make_service(&root);
    let mut rx = bus.subscribe();

    let pkg = make_regular_widget("com.pulsehub.radar");
    let installed = service
        .install(
            pkg,
            InstallOptions {
                placement: Some(Placement::NextSlot {
                    canvas_id: DEFAULT_CANVAS_ID.into(),
                }),
                origin: Origin::UiImport,
            },
        )
        .expect("install widget");

    assert_eq!(installed.manifest.id, "com.pulsehub.radar");
    assert!(service
        .store()
        .get_widget("com.pulsehub.radar")
        .expect("get widget")
        .is_some());
    assert!(paths
        .widgets_dir
        .join("com.pulsehub.radar/manifest.json")
        .is_file());
    assert!(paths
        .widgets_dir
        .join("com.pulsehub.radar/logic.js")
        .is_file());
    assert!(paths
        .widgets_dir
        .join("com.pulsehub.radar/view.js")
        .is_file());

    let layouts = service
        .store()
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("layouts");
    assert_eq!(layouts.len(), 1);
    assert_eq!(layouts[0].widget_id, "com.pulsehub.radar");

    let evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("event timeout")
        .expect("event");
    assert_eq!(evt.topic, "hub.widget.updated");
    assert_eq!(evt.source, "ui:import");
    assert_eq!(evt.payload["widgetId"], "com.pulsehub.radar");

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn install_and_upsert_skip_disk_mirror_for_artifact_widgets() {
    let root = make_temp_root("artifact-no-mirror");
    let (service, bus, paths) = make_service(&root);
    let mut rx = bus.subscribe();

    let art_pkg = make_artifact_widget("rich-brief", WidgetArtifactKind::Rich, None, None);
    let layout = CanvasLayoutItem {
        canvas_id: DEFAULT_CANVAS_ID.into(),
        widget_id: art_pkg.manifest.id.clone(),
        x: 100.0,
        y: 100.0,
        w: 420,
        h: 320,
        visible: true,
        z_index: 1,
        pinned: false,
    };
    let outcome = service
        .upsert_artifact_widget(UpsertArtifactWidgetInput {
            package: art_pkg.clone(),
            state: Some(json!({ "title": "Brief", "blocks": [] })),
            rich_step: Some(RichStepInput {
                artifact_id: "rich-brief".into(),
                note: Some("initial".into()),
                added_block_ids: vec![],
                added_shape_ids: vec![],
            }),
            layout: Some(layout),
            source_sync: ArtifactSourceSync::Stop {
                disable_feedback_rules: false,
            },
            now_ms: Some(12345),
            event_payload: HubWidgetUpdatedPayload {
                widget_id: Some(art_pkg.manifest.id.clone()),
                artifact_id: Some("rich-brief".into()),
                ..Default::default()
            },
            origin: Origin::McpCanvasDeliver,
        })
        .expect("upsert artifact");

    assert_eq!(outcome.now_ms, 12345);
    assert_eq!(outcome.rich_step_seq, Some(1));
    assert!(
        !paths.widgets_dir.join(&art_pkg.manifest.id).exists(),
        "artifact widgets must not create disk mirror directories"
    );

    let evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("event timeout")
        .expect("event");
    assert_eq!(evt.topic, "hub.widget.updated");
    assert_eq!(evt.source, "mcp:canvas_deliver");
    assert_eq!(evt.payload["stepSeq"], 1);

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn delete_cleans_mirror_and_owned_artifact_idempotently_without_touching_external_files() {
    let root = make_temp_root("delete-idempotent");
    let (service, _bus, paths) = make_service(&root);

    // 1. Regular widget with disk mirror -> delete cleans SQLite + disk mirror, and second delete is a clean no-op
    let regular = make_regular_widget("com.pulsehub.cleanup-regular");
    service
        .install(
            regular.clone(),
            InstallOptions {
                placement: None,
                origin: Origin::McpWidgetWrite,
            },
        )
        .expect("install regular");
    let mirror_dir = paths.widgets_dir.join(&regular.manifest.id);
    assert!(mirror_dir.is_dir());

    let deleted = service
        .delete(&regular.manifest.id, Origin::McpWidgetDelete)
        .expect("delete regular");
    assert!(deleted);
    assert!(!mirror_dir.exists());
    assert!(service
        .store()
        .get_widget(&regular.manifest.id)
        .expect("get")
        .is_none());

    let deleted_again = service
        .delete(&regular.manifest.id, Origin::McpWidgetDelete)
        .expect("idempotent second delete");
    assert!(!deleted_again);

    // 2. Managed artifact file inside artifacts_dir -> removed on delete
    let managed_dir = paths.artifacts_dir.join("default");
    std::fs::create_dir_all(&managed_dir).expect("managed dir");
    let managed_file = managed_dir.join("managed-report.md");
    std::fs::write(&managed_file, "# Managed").expect("write managed");

    let managed_pkg = make_artifact_widget(
        "managed-report",
        WidgetArtifactKind::Markdown,
        Some(managed_file.to_string_lossy().as_ref()),
        Some(true),
    );
    service
        .upsert_artifact_widget(UpsertArtifactWidgetInput {
            package: managed_pkg.clone(),
            state: Some(json!({ "blocks": [] })),
            rich_step: None,
            layout: None,
            source_sync: ArtifactSourceSync::Unchanged,
            now_ms: Some(1000),
            event_payload: HubWidgetUpdatedPayload {
                widget_id: Some(managed_pkg.manifest.id.clone()),
                ..Default::default()
            },
            origin: Origin::McpCanvasDeliver,
        })
        .expect("upsert managed");
    assert!(service
        .delete(&managed_pkg.manifest.id, Origin::UiDelete)
        .expect("delete managed"));
    assert!(!managed_file.exists());

    // 3. External artifact file outside artifacts_dir -> NEVER deleted
    let external_dir = root.join("user-docs");
    std::fs::create_dir_all(&external_dir).expect("external dir");
    let external_file = external_dir.join("keep.md");
    std::fs::write(&external_file, "# External").expect("write external");
    let external_pkg = make_artifact_widget(
        "external-report",
        WidgetArtifactKind::Markdown,
        Some(external_file.to_string_lossy().as_ref()),
        Some(false),
    );
    remove_managed_artifact_file_if_owned(&paths.artifacts_dir, &external_pkg);
    assert!(external_file.exists());

    // 4. Path-traversal widget_id guard on remove_widget_from_disk & write_widget_to_disk
    remove_widget_from_disk(&paths.widgets_dir, "..");
    assert!(paths.widgets_dir.is_dir());
    let mut bad_pkg = make_regular_widget("com.pulsehub.ok");
    bad_pkg.manifest.id = "../escape".into();
    assert!(write_widget_to_disk(&paths.widgets_dir, &bad_pkg).is_err());

    let _ = std::fs::remove_dir_all(&root);
}
