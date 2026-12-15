use core_bus::{EncryptedSqliteSecretResolver, EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::{
    AppPaths, InstallOptions, Origin, Placement, SecretService, SettingsService,
    SharedResolverService, WidgetService,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::DesktopSettings;
use hub_contracts::events::HUB_NOTIFICATION_RULES_UPDATED_TOPIC;
use hub_contracts::notifications::{
    ConditionMatchMode, NotificationActions, NotificationRule, NotificationSettings,
};
use hub_store::StateStore;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use uuid::Uuid;
use widget_pkg::{
    HttpContentType, RendererKind, ResolverExtractSource, ResolverExtractSpec, ResolverStepKind,
    ResolverStepSpec, SharedResolverSpec, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize,
};

fn make_temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pulse-hub-app-svc-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_widget(id: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: "Service Test Widget".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["svc.test".into()],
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

#[test]
fn secret_service_manages_keys_without_plaintext_readback() {
    let root = make_temp_root("secrets");
    let store = StateStore::open_in_memory().expect("open store");
    let master_key = [7u8; 32];
    let secrets = Arc::new(EncryptedSqliteSecretResolver::new(
        store.clone(),
        master_key,
    ));
    let proxy = NetworkProxy::new(secrets.clone()).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let service = SecretService::new(bus, secrets);

    service
        .set_secret("GITHUB_TOKEN", "ghp_super_secret_1234")
        .expect("set secret");
    assert_eq!(
        service.list_keys().expect("list keys"),
        vec!["GITHUB_TOKEN".to_string()]
    );
    assert!(service
        .delete_secret("GITHUB_TOKEN")
        .expect("delete secret"));
    assert!(service.list_keys().expect("list keys empty").is_empty());

    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn settings_service_handles_desktop_fallback_and_rule_events() {
    let store = StateStore::open_in_memory().expect("open store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let settings_svc = SettingsService::new(store.clone(), bus.clone());

    store
        .create_canvas("temp-canvas", "Temp Canvas")
        .expect("create temp canvas");
    let temp_desktop = DesktopSettings {
        active_canvas_id: "temp-canvas".into(),
        ..Default::default()
    };
    settings_svc
        .save_desktop_settings(&temp_desktop)
        .expect("save desktop settings");
    store
        .delete_canvas("temp-canvas")
        .expect("delete temp canvas");
    let sanitized = settings_svc.load_or_default_desktop_settings();
    assert_eq!(sanitized.active_canvas_id, DEFAULT_CANVAS_ID);

    let notif_settings = NotificationSettings {
        notifications_muted: true,
        ..Default::default()
    };
    let saved_notif = settings_svc
        .update_notification_settings(&notif_settings)
        .expect("update notification settings");
    assert!(saved_notif.notifications_muted);

    let mut rx = bus.subscribe();
    let rule = NotificationRule {
        id: "rule-svc-1".into(),
        name: "Build Alert".into(),
        enabled: true,
        topic: "ci.build".into(),
        match_mode: ConditionMatchMode::All,
        conditions: vec![],
        for_sec: 0,
        cooldown_sec: 60,
        dedup_key_template: None,
        dedup_ttl_sec: 0,
        actions: NotificationActions::default(),
        source_widget_id: None,
        created_at: 0,
        updated_at: 0,
    };

    let outcome = settings_svc
        .upsert_notification_rule_with_event(&rule, Origin::McpRuleUpsert)
        .expect("upsert rule");
    assert!(outcome.created);
    assert_eq!(outcome.rule.id, "rule-svc-1");

    let evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("event timeout")
        .expect("event recv");
    assert_eq!(evt.topic, HUB_NOTIFICATION_RULES_UPDATED_TOPIC);
    assert_eq!(evt.source, "mcp:rule_upsert");
    assert_eq!(evt.payload["action"], "upsert");

    assert!(settings_svc
        .delete_notification_rule_with_event("rule-svc-1", Origin::McpRuleDelete)
        .expect("delete rule"));
}

#[tokio::test]
async fn widget_service_and_shared_resolver_service_cover_state_ai_readable_export_and_crud() {
    let root = make_temp_root("widget-shared");
    let paths = AppPaths::from_data_dir(&root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export dir");

    let store = StateStore::open_in_memory().expect("open store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let widget_svc = WidgetService::new(store, bus.clone(), paths.clone());
    let shared_svc = SharedResolverService::new(bus.clone(), paths);

    let pkg = make_widget("com.pulsehub.svc-card");
    widget_svc
        .install(
            pkg,
            InstallOptions {
                placement: Some(Placement::NextSlot {
                    canvas_id: DEFAULT_CANVAS_ID.into(),
                }),
                origin: Origin::UiInstall,
            },
        )
        .expect("install");

    widget_svc
        .save_state("com.pulsehub.svc-card", &json!({ "count": 42 }))
        .expect("save state");
    let updated_ai = widget_svc
        .set_ai_readable("com.pulsehub.svc-card", false, Origin::UiContextSharing)
        .expect("set ai readable");
    assert!(!updated_ai);

    let bundles = widget_svc
        .list_with_state(Some(DEFAULT_CANVAS_ID))
        .expect("list with state");
    assert_eq!(bundles.len(), 1);
    assert!(!bundles[0].allow_ai_read);
    assert_eq!(
        bundles[0].state.as_ref().map(|s| &s.state),
        Some(&json!({ "count": 42 }))
    );

    let exported = widget_svc
        .export_package("com.pulsehub.svc-card")
        .expect("export package");
    assert!(exported.is_file());

    let spec = SharedResolverSpec {
        id: "shared-demo".into(),
        name: "Demo".into(),
        description: None,
        steps: vec![ResolverStepSpec {
            id: "step1".into(),
            step_type: ResolverStepKind::Http,
            url: "http://127.0.0.1:9999/token".into(),
            method: "POST".into(),
            content_type: Some(HttpContentType::Json),
            headers: HashMap::new(),
            body: None,
            extract: vec![ResolverExtractSpec {
                name: "token".into(),
                from: ResolverExtractSource::Json,
                path: Some("token".into()),
                cookie_name: None,
                sensitive: true,
            }],
            ..ResolverStepSpec::default()
        }],
        cache_ttl_sec: Some(300),
        ttl_from: None,
        refresh_skew_sec: Some(0),
        failure_threshold: Some(3),
        allowed_target_hosts: vec!["127.0.0.1:9999".into()],
        permissions: WidgetPermissions {
            network: vec!["127.0.0.1:9999".into()],
            commands: vec![],
            resolvers: vec![],
        },
        created_at: 0,
        updated_at: 0,
    };
    let saved = shared_svc.save(spec).expect("save shared resolver");
    assert_eq!(saved.spec.id, "shared-demo");
    assert_eq!(shared_svc.list().expect("list").len(), 1);
    assert!(shared_svc.delete("shared-demo").expect("delete"));

    let _ = std::fs::remove_dir_all(root);
}
