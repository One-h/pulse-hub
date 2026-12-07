use async_trait::async_trait;
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy, StateStore};
use core_protocol::{McpServer, SandboxVerifier};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use widget_pkg::{
    RendererKind, SandboxVerifyRequest, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize, WidgetVerifyResult,
};

#[allow(dead_code)]
pub struct StubVerifier {
    pub captured: Mutex<Vec<SandboxVerifyRequest>>,
    pub result: WidgetVerifyResult,
}

#[async_trait]
impl SandboxVerifier for StubVerifier {
    async fn verify(&self, req: SandboxVerifyRequest) -> WidgetVerifyResult {
        let id = req.package.manifest.id.clone();
        self.captured.lock().expect("lock").push(req);
        let mut out = self.result.clone();
        out.id = id;
        out
    }
}

#[allow(dead_code)]
pub fn test_mcp_server() -> (McpServer, EventBus) {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let export_dir = std::env::temp_dir().join("pulse-hub-test-exports");
    let verifier = Arc::new(StubVerifier {
        captured: Mutex::new(Vec::new()),
        result: WidgetVerifyResult {
            passed: true,
            valid: true,
            id: String::new(),
            frame_duration_ms: 0.42,
            within_frame_budget: true,
            runtime_error: None,
            warning: None,
            static_passed: true,
            sandbox_executed: true,
            logic_duration_ms: Some(0.18),
            needs_next_frame: Some(false),
        },
    });
    let mcp = McpServer::with_verifier(bus.clone(), export_dir, "mcp-tok".into(), verifier);
    (mcp, bus)
}

#[allow(dead_code)]
pub fn make_context_test_widget(
    id: &str,
    name: &str,
    renderer: RendererKind,
    topics: Vec<&str>,
    config_schema: Value,
    logic_js: Option<&str>,
    allow_ai_read: bool,
) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: name.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: topics.into_iter().map(ToString::to_string).collect(),
            sources: vec![],
            permissions: WidgetPermissions::default(),
            config_schema,
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read,
            default_pinned: false,
            artifact: None,
        },
        logic_js: logic_js.map(ToString::to_string),
        view_js: "export default function render() { return {}; }".into(),
        view_html: None,
    }
}
