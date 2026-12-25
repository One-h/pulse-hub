use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::{AppPaths, CanvasService, Origin, SaveLayoutsInput, SettingsService};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::notifications::{ConditionMatchMode, NotificationActions, NotificationRule};
use hub_store::StateStore;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;
use widget_pkg::{
    DataSourceSpec, IntervalSpec, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize,
};

fn make_temp_paths(label: &str) -> (PathBuf, AppPaths) {
    let root = std::env::temp_dir().join(format!("pulse-hub-perf-sync-{label}-{}", Uuid::new_v4()));
    let paths = AppPaths::from_data_dir(&root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    std::fs::create_dir_all(&paths.artifacts_dir).expect("artifacts dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export dir");
    std::fs::create_dir_all(&paths.acp_attachments_dir).expect("acp dir");
    (root, paths)
}

fn make_mem_widget(id: &str, topic: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 300, h: 180 },
            topics: vec![topic.into()],
            sources: vec![DataSourceSpec {
                id: "mem".into(),
                source_type: "system_metrics".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(30),
                topic: topic.into(),
                metrics: vec!["memory".into()],
                priority: Some("high".into()),
                ..DataSourceSpec::default()
            }],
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

fn make_layout(canvas_id: &str, widget_id: &str, visible: bool) -> CanvasLayoutItem {
    CanvasLayoutItem {
        canvas_id: canvas_id.into(),
        widget_id: widget_id.into(),
        x: 0.0,
        y: 0.0,
        w: 300,
        h: 180,
        visible,
        z_index: 1,
        pinned: false,
    }
}

fn make_rule(id: &str, topic: &str, enabled: bool) -> NotificationRule {
    NotificationRule {
        id: id.into(),
        name: id.into(),
        enabled,
        topic: topic.into(),
        match_mode: ConditionMatchMode::All,
        conditions: vec![],
        for_sec: 0,
        cooldown_sec: 0,
        dedup_key_template: None,
        dedup_ttl_sec: 0,
        actions: NotificationActions::default(),
        source_widget_id: None,
        created_at: 0,
        updated_at: 0,
    }
}

#[tokio::test]
async fn canvas_and_settings_services_hot_sync_widget_scheduling() {
    let (root, paths) = make_temp_paths("hot-sync");
    let store = StateStore::open_in_memory().expect("open store");
    store.create_canvas("ops", "Ops").expect("create ops");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let canvas = CanvasService::new(store.clone(), bus.clone(), paths);
    let settings = SettingsService::new(store.clone(), bus.clone());

    let pkg = make_mem_widget("com.test.hot-sync", "sys.hot");
    store.upsert_widget(&pkg, 1000).expect("upsert widget");

    // 1. Saving hidden layout keeps widget stopped.
    canvas
        .save_layout(make_layout(DEFAULT_CANVAS_ID, &pkg.manifest.id, false))
        .expect("save hidden");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);

    // 2. Flipping visible false -> true starts polling immediately.
    canvas
        .save_layout(make_layout(DEFAULT_CANVAS_ID, &pkg.manifest.id, true))
        .expect("save visible");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);

    // 3. Adding visible layout on `ops` and hiding on `default` keeps widget running.
    canvas
        .save_layouts(SaveLayoutsInput {
            items: vec![
                make_layout(DEFAULT_CANVAS_ID, &pkg.manifest.id, false),
                make_layout("ops", &pkg.manifest.id, true),
            ],
            origin: Origin::McpCanvasLayout,
        })
        .expect("save_layouts swap");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);

    // 4. Hiding on `ops` too stops polling when no enabled rule exists.
    canvas
        .save_layouts(SaveLayoutsInput {
            items: vec![make_layout("ops", &pkg.manifest.id, false)],
            origin: Origin::McpCanvasLayout,
        })
        .expect("hide ops");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);

    // 5. Creating an enabled rule wakes the hidden card; disabling/deleting stops it again.
    settings
        .save_notification_rule(&make_rule("rule-hot", "sys.*", true))
        .expect("save rule");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);

    settings
        .set_notification_rule_enabled("rule-hot", false)
        .expect("disable rule");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);

    settings
        .set_notification_rule_enabled("rule-hot", true)
        .expect("re-enable rule");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);

    settings
        .delete_notification_rule("rule-hot")
        .expect("delete rule");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);

    // 6. Renaming rule topic stops old topic widget and wakes new topic widget.
    let pkg2 = make_mem_widget("com.test.hot-sync-2", "other.hot");
    store.upsert_widget(&pkg2, 1000).expect("upsert widget 2");
    canvas
        .save_layout(make_layout(DEFAULT_CANVAS_ID, &pkg2.manifest.id, false))
        .expect("hide widget 2");
    settings
        .save_notification_rule(&make_rule("rule-rename", "sys.hot", true))
        .expect("create rule on sys.hot");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);
    assert_eq!(bus.active_source_task_count(&pkg2.manifest.id), 0);

    settings
        .save_notification_rule(&make_rule("rule-rename", "other.hot", true))
        .expect("rename rule to other.hot");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);
    assert_eq!(bus.active_source_task_count(&pkg2.manifest.id), 1);

    settings
        .delete_notification_rule_with_event("rule-rename", Origin::McpRuleDelete)
        .expect("delete rule with event");
    assert_eq!(bus.active_source_task_count(&pkg2.manifest.id), 0);

    // 7. Removing widget from last visible canvas stops polling.
    canvas
        .save_layout(make_layout(DEFAULT_CANVAS_ID, &pkg.manifest.id, true))
        .expect("show widget 1");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 1);
    canvas
        .remove_widget(
            DEFAULT_CANVAS_ID,
            &pkg.manifest.id,
            Origin::UiCanvasRemoveWidget,
        )
        .expect("remove from default");
    assert_eq!(bus.active_source_task_count(&pkg.manifest.id), 0);

    let _ = std::fs::remove_dir_all(&root);
}
