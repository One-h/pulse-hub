use agent_workspace::{
    build_mcp_router, AcpAgentConfig, AcpSessionPool, AcpSessionService, AcpSessionSpec,
    AnalyticsService, ArtifactService, DeliverService, GraphService, HitlCoordinator,
    JsonRpcRequest, JsonRpcResponse, McpConfig, McpServer, QuickCaptureService, RichService,
    SandboxVerifier, SearchService, Services, WidgetAiActionService,
};
use async_trait::async_trait;
use core_bus::{
    bind_local_listener, build_bus_router, BusServerState, EncryptedSqliteSecretResolver, EventBus,
    MemorySecretResolver, NetworkProxy,
};
use hub_app::{
    AppPaths, CanvasService, SecretService, SettingsService, SharedResolverService, WidgetService,
};
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::bus::WidgetVerifyResult;
use hub_contracts::ipc::AcpTimelineItemRecord;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::task::JoinHandle;
use tokio::time::Duration;
use widget_pkg::{
    RendererKind, SandboxVerifyRequest, WidgetManifest, WidgetPackage, WidgetPermissions,
    WidgetSize,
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
pub fn in_memory_store() -> StateStore {
    StateStore::open_in_memory().expect("store")
}

#[allow(dead_code)]
pub fn in_memory_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

#[allow(dead_code)]
pub fn file_bus(db_path: &Path) -> (StateStore, EventBus) {
    let store = StateStore::open_file(db_path).expect("open sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

#[allow(dead_code)]
pub fn create_temp_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

#[allow(dead_code)]
pub fn default_test_app_paths(export_dir: &Path) -> AppPaths {
    let base_parent = if export_dir.file_name().and_then(|s| s.to_str()) == Some("exports") {
        export_dir.parent().map(Path::to_path_buf)
    } else {
        None
    };
    AppPaths {
        widgets_dir: match &base_parent {
            Some(parent) => parent.join("widgets"),
            None => export_dir.join("pulse-hub-widgets"),
        },
        artifacts_dir: match &base_parent {
            Some(parent) => parent.join("artifacts"),
            None => export_dir.join("pulse-hub-artifacts"),
        },
        export_dir: export_dir.to_path_buf(),
        acp_attachments_dir: match &base_parent {
            Some(parent) => parent.join("acp-attachments"),
            None => export_dir.join("pulse-hub-acp-attachments"),
        },
    }
}

#[allow(dead_code)]
pub struct TestServicesOptions {
    pub paths: AppPaths,
    pub mcp_url: String,
    pub bearer_token: String,
    pub acp_pool: Option<Arc<AcpSessionPool>>,
    pub widget_service: Option<Arc<WidgetService>>,
    pub artifact_service: Option<Arc<ArtifactService>>,
    pub acp_session_service: Option<Arc<AcpSessionService>>,
}

impl TestServicesOptions {
    #[allow(dead_code)]
    pub fn for_export_dir(export_dir: &Path, bearer_token: impl Into<String>) -> Self {
        Self {
            paths: default_test_app_paths(export_dir),
            mcp_url: String::new(),
            bearer_token: bearer_token.into(),
            acp_pool: None,
            widget_service: None,
            artifact_service: None,
            acp_session_service: None,
        }
    }
}

#[allow(dead_code)]
pub fn test_services_with_options(
    store: &StateStore,
    bus: &EventBus,
    opts: TestServicesOptions,
) -> Services {
    let paths = opts.paths;
    let acp_pool = opts.acp_session_service.as_ref().map_or_else(
        || {
            opts.acp_pool.unwrap_or_else(|| {
                Arc::new(AcpSessionPool::new(
                    store.clone(),
                    bus.clone(),
                    opts.mcp_url.clone(),
                    opts.bearer_token.clone(),
                ))
            })
        },
        |svc| svc.acp_pool().clone(),
    );
    let hitl = Arc::new(
        HitlCoordinator::new(store.clone(), bus.event_sender()).with_event_bus(bus.clone()),
    );
    let artifact = opts.artifact_service.unwrap_or_else(|| {
        Arc::new(ArtifactService::new(
            store.clone(),
            bus.clone(),
            paths.clone(),
        ))
    });
    let widget = opts.widget_service.unwrap_or_else(|| {
        Arc::new(
            WidgetService::new(store.clone(), bus.clone(), paths.clone())
                .with_lifecycle_hook(artifact.clone()),
        )
    });
    let canvas = Arc::new(
        CanvasService::new(store.clone(), bus.clone(), paths.clone())
            .with_deletion_hook(acp_pool.clone()),
    );
    let secret = Arc::new(SecretService::new(
        bus.clone(),
        Arc::new(EncryptedSqliteSecretResolver::new(store.clone(), [0u8; 32])),
    ));
    let settings = Arc::new(SettingsService::new(store.clone(), bus.clone()));
    let shared_resolver = Arc::new(SharedResolverService::new(bus.clone(), paths.clone()));
    let graph = Arc::new(GraphService::new(
        store.clone(),
        bus.clone(),
        acp_pool.clone(),
    ));
    let rich = Arc::new(RichService::new(store.clone(), bus.clone(), widget.clone()));
    let deliver = Arc::new(
        DeliverService::new(
            store.clone(),
            widget.clone(),
            canvas.clone(),
            settings.clone(),
            graph.clone(),
            acp_pool.clone(),
        )
        .with_artifacts_dir(paths.artifacts_dir.clone()),
    );
    let search = Arc::new(SearchService::new(store.clone(), bus.clone()));
    let analytics = Arc::new(AnalyticsService::new(store.clone()));
    let widget_ai_action = Arc::new(WidgetAiActionService::new(
        store.clone(),
        bus.clone(),
        Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        opts.mcp_url,
        opts.bearer_token,
    ));
    let acp_session = opts.acp_session_service.unwrap_or_else(|| {
        let mut svc = AcpSessionService::new(store.clone(), bus.clone(), acp_pool.clone())
            .with_artifact_service(artifact.clone());
        if let Some(dir) = acp_pool.acp_attachments_dir() {
            svc = svc.with_acp_attachments_dir(dir);
        }
        Arc::new(svc)
    });
    let quick_capture = Arc::new(QuickCaptureService::new(
        canvas.clone(),
        settings.clone(),
        acp_session.clone(),
        deliver.clone(),
        paths.acp_attachments_dir.clone(),
    ));

    Services {
        widget,
        canvas,
        secret,
        settings,
        shared_resolver,
        artifact,
        deliver,
        graph,
        rich,
        search,
        analytics,
        widget_ai_action,
        acp_session,
        quick_capture,
        hitl,
        acp_pool,
    }
}

#[allow(dead_code)]
pub fn test_services(
    store: &StateStore,
    bus: &EventBus,
    export_dir: &Path,
    bearer_token: &str,
) -> Services {
    test_services_with_options(
        store,
        bus,
        TestServicesOptions::for_export_dir(export_dir, bearer_token),
    )
}

#[allow(dead_code)]
pub fn test_mcp_server_from_bus(
    store: &StateStore,
    bus: &EventBus,
    export_dir: PathBuf,
    bearer_token: impl Into<String>,
) -> McpServer {
    let token = bearer_token.into();
    let services = test_services(store, bus, &export_dir, &token);
    McpServer::new(services, bus.clone(), McpConfig::new(export_dir, token))
}

#[allow(dead_code)]
pub fn test_mcp_server_with_pool(
    store: &StateStore,
    bus: &EventBus,
    export_dir: PathBuf,
    bearer_token: impl Into<String>,
    pool: Arc<AcpSessionPool>,
) -> McpServer {
    let token = bearer_token.into();
    let mut opts = TestServicesOptions::for_export_dir(&export_dir, &token);
    opts.acp_pool = Some(pool);
    let services = test_services_with_options(store, bus, opts);
    McpServer::new(services, bus.clone(), McpConfig::new(export_dir, token))
}

#[allow(dead_code)]
pub struct TestHarness {
    pub store: StateStore,
    pub bus: EventBus,
    pub services: Services,
    pub mcp: McpServer,
    pub paths: AppPaths,
}

impl TestHarness {
    #[allow(dead_code)]
    pub fn with_export_dir(export_dir: PathBuf, bearer_token: impl Into<String>) -> Self {
        let token = bearer_token.into();
        let (store, bus) = in_memory_bus();
        let paths = default_test_app_paths(&export_dir);
        let services = test_services(&store, &bus, &export_dir, &token);
        let mcp = McpServer::new(
            services.clone(),
            bus.clone(),
            McpConfig::new(export_dir, token),
        );
        Self {
            store,
            bus,
            services,
            mcp,
            paths,
        }
    }
}

#[allow(dead_code)]
pub async fn spawn_mcp_http_server(
    store: StateStore,
    bus: EventBus,
    export_dir: PathBuf,
    token: String,
) -> (SocketAddr, JoinHandle<()>) {
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let app = build_mcp_router(test_mcp_server_from_bus(&store, &bus, export_dir, token));
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (addr, handle)
}

#[allow(dead_code)]
pub async fn spawn_bus_and_mcp_http_server(
    store: StateStore,
    bus: EventBus,
    export_dir: PathBuf,
    token: String,
) -> (SocketAddr, JoinHandle<()>) {
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let mcp = test_mcp_server_from_bus(&store, &bus, export_dir, token.clone());
    let app = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: token,
    })
    .merge(build_mcp_router(mcp));
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (addr, handle)
}

#[allow(dead_code)]
pub async fn call_mcp_tool(
    mcp: &McpServer,
    id: u64,
    name: &str,
    arguments: Value,
) -> JsonRpcResponse {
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

#[allow(dead_code)]
pub fn structured_content(resp: &JsonRpcResponse) -> &Value {
    &resp.result.as_ref().expect("rpc result")["structuredContent"]
}

#[allow(dead_code)]
pub fn spawned_session_id(resp: &JsonRpcResponse) -> String {
    structured_content(resp)["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string()
}

#[allow(dead_code)]
pub fn pool_with_node_mock(
    store: StateStore,
    bus: EventBus,
    token: &str,
    engine: &str,
    script: &str,
) -> Arc<AcpSessionPool> {
    let pool = Arc::new(AcpSessionPool::new(store, bus, String::new(), token.into()));
    pool.set_engine_command_override(engine, "node", vec!["-e".into(), script.into()]);
    pool
}

#[allow(dead_code)]
pub fn assistant_texts(items: &[AcpTimelineItemRecord]) -> Vec<String> {
    items
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItemRecord::Assistant { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

#[allow(dead_code)]
pub fn node_agent_config(script: &str, cwd: impl Into<String>) -> AcpAgentConfig {
    AcpAgentConfig {
        command: "node".into(),
        args: vec!["-e".into(), script.into()],
        cwd: cwd.into(),
    }
}

#[allow(dead_code)]
pub fn make_node_session_spec(
    session_id: &str,
    engine: &str,
    title: &str,
    cwd: &str,
    script: &str,
) -> AcpSessionSpec {
    AcpSessionSpec {
        session_id: session_id.into(),
        engine: engine.into(),
        title: title.into(),
        command: Some("node".into()),
        args: vec!["-e".into(), script.into()],
        cwd: cwd.into(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    }
}

#[allow(dead_code)]
pub fn make_acp_card(
    session_id: &str,
    canvas_id: &str,
    title: &str,
    engine: &str,
    cwd: &str,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: canvas_id.into(),
        title: title.into(),
        engine: engine.into(),
        command: Some("node".into()),
        args: Vec::new(),
        cwd: cwd.into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: false,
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
        archived_at: None,
        archived: false,
        x: 40.0,
        y: 40.0,
        w: 440,
        h: 520,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        created_at: 1000,
        updated_at: 1000,
    }
}

#[allow(dead_code)]
pub async fn wait_until<F, Fut>(
    timeout_dur: Duration,
    poll_interval: Duration,
    desc: &str,
    mut cond: F,
) where
    F: FnMut() -> Fut,
    Fut: Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + timeout_dur;
    loop {
        if cond().await {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for: {desc}"
        );
        tokio::time::sleep(poll_interval).await;
    }
}

#[allow(dead_code)]
pub async fn wait_for_assistant_reply_containing(
    pool: &AcpSessionPool,
    session_id: &str,
    needle: &str,
    timeout_dur: Duration,
    accept_idle: bool,
) -> String {
    let deadline = tokio::time::Instant::now() + timeout_dur;
    loop {
        let snap = pool
            .get_session_timeline(session_id)
            .await
            .expect("timeline");
        let ready = if accept_idle {
            matches!(snap.status, AcpSessionStatus::Done | AcpSessionStatus::Idle)
        } else {
            snap.status == AcpSessionStatus::Done
        };
        if ready {
            let assistants: Vec<String> = snap
                .items
                .iter()
                .filter_map(|item| match item {
                    AcpTimelineItemRecord::Assistant { text, .. } => Some(text.clone()),
                    _ => None,
                })
                .collect();
            if let Some(found) = assistants.into_iter().rfind(|t| t.contains(needle)) {
                return found;
            }
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for assistant reply containing '{needle}' in session '{session_id}'"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[allow(dead_code)]
pub async fn run_js_sandbox_in_node_worker(req: &Value) -> WidgetVerifyResult {
    let payload_json = serde_json::to_string(req).expect("serialize req");
    let runner_js = r#"
const { Worker } = require('node:worker_threads');
const req = JSON.parse(process.argv[1]);

function execInWorker(kind, code, payload, timeoutMs) {
  return new Promise((resolve) => {
    const workerCode = `
      const { parentPort, workerData } = require('node:worker_threads');
      const { performance } = require('node:perf_hooks');
      for (const g of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches']) {
        try {
          Object.defineProperty(globalThis, g, { value: undefined, writable: false, configurable: false });
        } catch {}
      }
      Object.freeze(Object.prototype);
      Object.freeze(Array.prototype);
      parentPort.postMessage({ type: 'started' });

      function formatErr(phase, err) {
        const msg = err && err.message ? err.message : String(err);
        const name = err && err.name ? err.name : 'Error';
        const header = msg.startsWith(name) ? msg : name + ': ' + msg;
        const st = err && err.stack ? String(err.stack).trim() : '';
        if (!st) return '[' + phase + '] ' + header;
        return '[' + phase + '] ' + (st.includes(msg) ? st : header + '\\n' + st);
      }

      try {
        if (workerData.kind === 'logic') {
          const transformed = workerData.code
            .replace(/\\bexport\\s+default\\s+function\\s+(onEvent|toContext)\\b/g, 'function $1')
            .replace(/\\bexport\\s+function\\s+(onEvent|toContext)\\b/g, 'function $1')
            .replace(/\\bexport\\s+(?:const|let|var)\\s+(onEvent|toContext)\\s*=/g, 'var $1 =');
          const factory = new Function(
            'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
            '"use strict";\\n' + transformed + '\\nreturn typeof onEvent === "function" ? onEvent : null;'
          );
          const fn = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
          if (!fn) throw new Error('logic.js must export function onEvent(event, state, config)');
          const t0 = performance.now();
          const nextState = fn(workerData.payload.event, workerData.payload.state, workerData.payload.config);
          const durationMs = performance.now() - t0;
          parentPort.postMessage({ ok: true, nextState, durationMs });
        } else {
          const transformed = workerData.code
            .replace(/\\bexport\\s+default\\s+function\\s+(setup|render)\\b/g, 'function $1')
            .replace(/\\bexport\\s+function\\s+(setup|render)\\b/g, 'function $1')
            .replace(/\\bexport\\s+(?:const|let|var)\\s+(setup|render)\\s*=/g, 'var $1 =');
          const factory = new Function(
            'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'self', 'globalThis',
            '"use strict";\\n' + transformed + '\\nreturn { setup: typeof setup === "function" ? setup : undefined, render: typeof render === "function" ? render : null };'
          );
          const compiled = factory(undefined, undefined, undefined, undefined, undefined, undefined, undefined);
          if (!compiled.render) throw new Error('view.js must export function render(ctx, state, dt, meta)');
          const noop = () => {};
          const ctx = {
            clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop,
            moveTo: noop, lineTo: noop, arc: noop, fill: noop, stroke: noop, fillText: noop,
            save: noop, restore: noop, scale: noop, translate: noop,
            fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: 'round', globalAlpha: 1, font: ''
          };
          const meta = { width: 340, height: 200, dpr: 1, theme: 'obsidian', tokens: {} };
          if (compiled.setup) compiled.setup(ctx, workerData.payload.state, meta);
          const t0 = performance.now();
          const needsNextFrame = Boolean(compiled.render(ctx, workerData.payload.state, 16.6, meta));
          const durationMs = performance.now() - t0;
          parentPort.postMessage({ ok: true, needsNextFrame, durationMs });
        }
      } catch (err) {
        parentPort.postMessage({
          ok: false,
          error: formatErr(workerData.kind === 'logic' ? 'logic.js' : 'view.js', err)
        });
      }
    `;
    const worker = new Worker(workerCode, { eval: true, workerData: { kind, code, payload } });
    let settled = false;
    let execTimer = null;
    const clearTimers = () => {
      clearTimeout(startupTimer);
      if (execTimer !== null) {
        clearTimeout(execTimer);
        execTimer = null;
      }
    };
    const startupTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimers();
      void worker.terminate();
      resolve({ ok: false, durationMs: 2000, error: '[' + kind + '.js] worker failed to start within 2000ms' });
    }, 2000);
    worker.on('message', (msg) => {
      if (settled) return;
      if (msg && msg.type === 'started') {
        clearTimeout(startupTimer);
        if (execTimer === null) {
          execTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            clearTimers();
            void worker.terminate();
            resolve({ ok: false, durationMs: timeoutMs, error: '[' + kind + '.js] execution exceeded ' + timeoutMs + 'ms timeout' });
          }, timeoutMs);
        }
        return;
      }
      settled = true;
      clearTimers();
      void worker.terminate();
      resolve(msg);
    });
    worker.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      void worker.terminate();
      resolve({ ok: false, durationMs: 0, error: '[' + kind + '.js] ' + (err.stack || err.message) });
    });
  });
}

(async () => {
  const pkg = req.package;
  let state = req.sampleState || {};
  let logicDurationMs;
  if (pkg.logicJs && pkg.logicJs.trim()) {
    const logicRes = await execInWorker('logic', pkg.logicJs, {
      event: req.sampleEvent,
      state,
      config: req.sampleConfig || {}
    }, 50);
    logicDurationMs = logicRes.durationMs || 0;
    if (!logicRes.ok) {
      process.stdout.write(JSON.stringify({
        passed: false,
        valid: false,
        id: pkg.manifest.id,
        frameDurationMs: 0,
        withinFrameBudget: true,
        runtimeError: logicRes.error,
        staticPassed: true,
        sandboxExecuted: true,
        logicDurationMs
      }));
      return;
    }
    state = logicRes.nextState || state;
  }

  const viewRes = await execInWorker('view', pkg.viewJs, { state }, 500);
  const frameDurationMs = viewRes.durationMs || 0;
  if (!viewRes.ok) {
    process.stdout.write(JSON.stringify({
      passed: false,
      valid: false,
      id: pkg.manifest.id,
      frameDurationMs,
      withinFrameBudget: frameDurationMs <= 8,
      runtimeError: viewRes.error,
      staticPassed: true,
      sandboxExecuted: true,
      logicDurationMs
    }));
    return;
  }

  process.stdout.write(JSON.stringify({
    passed: true,
    valid: true,
    id: pkg.manifest.id,
    frameDurationMs,
    withinFrameBudget: frameDurationMs <= 8,
    staticPassed: true,
    sandboxExecuted: true,
    logicDurationMs,
    needsNextFrame: Boolean(viewRes.needsNextFrame)
  }));
})();
"#;

    let output = tokio::process::Command::new("node")
        .arg("-e")
        .arg(runner_js)
        .arg(payload_json)
        .output()
        .await
        .expect("run node worker sandbox");
    assert!(
        output.status.success(),
        "node sandbox harness failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("parse sandbox result")
}

#[allow(dead_code)]
pub fn test_mcp_server_with_store() -> (StateStore, McpServer, EventBus) {
    let (store, bus) = in_memory_bus();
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
    let services = test_services(&store, &bus, &export_dir, "mcp-tok");
    let mcp = McpServer::new(
        services,
        bus.clone(),
        McpConfig::new(export_dir, "mcp-tok").with_verifier(verifier),
    );
    (store, mcp, bus)
}

#[allow(dead_code)]
pub fn test_mcp_server() -> (McpServer, EventBus) {
    let (_store, mcp, bus) = test_mcp_server_with_store();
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
            resolvers: vec![],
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
