use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

#[allow(dead_code)]
pub fn mark_widget_visible(store: &StateStore, widget_id: &str) {
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: widget_id.into(),
            x: 0.0,
            y: 0.0,
            w: 280,
            h: 160,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("mark widget visible");
}

#[allow(dead_code)]
pub fn in_memory_store() -> StateStore {
    StateStore::open_in_memory().expect("in-memory sqlite")
}

#[allow(dead_code)]
pub fn in_memory_bus() -> (StateStore, EventBus) {
    in_memory_bus_with_secrets(&[])
}

#[allow(dead_code)]
pub fn in_memory_bus_with_secrets(entries: &[(&str, &str)]) -> (StateStore, EventBus) {
    let store = in_memory_store();
    let secrets = Arc::new(MemorySecretResolver::default());
    for &(key, value) in entries {
        secrets.set(key, value);
    }
    let proxy = NetworkProxy::new(secrets).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

#[allow(dead_code)]
pub fn sample_widget_manifest(id: &str, name: &str) -> WidgetManifest {
    WidgetManifest {
        schema_version: "1.0".into(),
        id: id.into(),
        name: name.into(),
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
    }
}

#[allow(dead_code)]
pub fn sample_widget(id: &str, name: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: sample_widget_manifest(id, name),
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[allow(dead_code)]
pub fn sample_html_widget(id: &str, name: &str, html: &str) -> WidgetPackage {
    let mut pkg = sample_widget(id, name);
    pkg.manifest.renderer = RendererKind::HtmlSandbox;
    pkg.view_js = String::new();
    pkg.view_html = Some(html.into());
    pkg
}
