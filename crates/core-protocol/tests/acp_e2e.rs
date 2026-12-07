use core_bus::{
    bind_local_listener, build_bus_router, BusServerState, EventBus, MemorySecretResolver,
    NetworkProxy, StateStore,
};
use core_protocol::{
    build_mcp_router, detect_available_agents, run_acp_prompt_once, AcpAgentConfig, AcpClient,
    AcpEvent, AcpRunOutcome, AcpSessionPool, AcpSessionSpec, McpServer, ACP_DRAWER_SESSION_ID,
    AUTO_RESUME_DISPATCH_KIND, MAX_AUTO_RESUME_ATTEMPTS,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};
use widget_pkg::{
    AcpPermissionDecision, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus,
    AcpTimelineItem, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
    WidgetVerifyResult,
};

#[tokio::test]
async fn e2e_acp_subprocess_streams_updates_and_writes_widget_via_real_mcp_http() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let mut bus_rx = bus.subscribe();

    let token = "e2e-mcp-token".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let export_dir = std::env::temp_dir().join("pulse-hub-e2e-exports");
    let app = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: token.clone(),
    })
    .merge(build_mcp_router(McpServer::new(
        bus.clone(),
        export_dir,
        token.clone(),
    )));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // Real Node subprocess implementing ACP over stdio + calling our real HTTP MCP server
    let mock_agent_js = r#"
const readline = require('readline');
let mcpUrl = '';
let mcpAuth = '';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const msg = JSON.parse(line);
  try {
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    const srv = msg.params.mcpServers[0];
    mcpUrl = srv.url;
    mcpAuth = srv.headers[0].value;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-e2e-1' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    // 1. Stream agent chunk notification
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-e2e-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Creating widget via MCP...' } } }
    }) + '\n');
    // 2. Send reverse permission request (must be answered by AcpClient!)
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 99,
      method: 'session/request_permission',
      params: { toolCall: { title: 'pulse-hub/widget_write' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }] }
    }) + '\n');
    // 3. Call real local MCP HTTP server: initialize -> notifications/initialized -> widget_write
    const headers = { 'Content-Type': 'application/json', 'Authorization': mcpAuth };
    await fetch(mcpUrl, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    const notif = await fetch(mcpUrl, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) });
    if (notif.status !== 202) throw new Error('expected 202 for notification, got ' + notif.status);
    await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'widget_write',
          arguments: {
            package: {
              manifest: {
                schemaVersion: '1.0',
                id: 'com.e2e.agent-card',
                name: 'Agent Built Card',
                version: '0.1.0',
                author: 'agent:e2e',
                renderer: 'schema',
                defaultSize: { w: 280, h: 160 },
                topics: ['agent.demo'],
                sources: [],
                permissions: { network: [] },
                configSchema: {},
                actions: []
              },
              logicJs: 'export function onEvent(e, s) { return { ...s, v: e.payload }; }',
              viewJs: 'export function render() { return false; }'
            }
          }
        }
      })
    });
    // 4. Finish prompt turn
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
  } catch (err) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32000, message: err && err.stack ? err.stack : String(err) }
    }) + '\n');
  }
});
"#;

    let mut client = AcpClient::spawn(&AcpAgentConfig {
        command: "node".into(),
        args: vec!["-e".into(), mock_agent_js.into()],
        cwd: std::env::temp_dir().to_string_lossy().to_string(),
    })
    .await
    .expect("spawn mock acp agent");

    let mut evt_rx = client.subscribe();
    client.initialize().await.expect("acp initialize");
    let mcp_url = format!("http://{addr}/mcp");
    let sid = client
        .start_session(&std::env::temp_dir().to_string_lossy(), &mcp_url, &token)
        .await
        .expect("acp session/new");
    assert_eq!(sid, "sess-e2e-1");

    let resp = timeout(Duration::from_secs(5), client.prompt("Create a demo card"))
        .await
        .expect("prompt timeout")
        .expect("prompt ok");
    assert_eq!(resp["stopReason"], "end_turn");

    // Verify widget was actually created in SQLite via real MCP HTTP call
    let stored = bus
        .store()
        .get_widget("com.e2e.agent-card")
        .expect("db")
        .expect("widget created by agent");
    assert_eq!(stored.manifest.name, "Agent Built Card");

    // Verify hub.widget.updated broadcast fired
    let bus_evt = timeout(Duration::from_secs(2), bus_rx.recv())
        .await
        .expect("bus evt timeout")
        .expect("bus evt");
    assert_eq!(bus_evt.topic, "hub.widget.updated");

    // Verify AcpClient streamed TextChunk + PermissionApproved + TurnFinished
    let mut saw_chunk = false;
    let mut saw_perm = false;
    while let Ok(evt) = evt_rx.try_recv() {
        match evt {
            AcpEvent::TextChunk { text } if text.contains("Creating widget") => saw_chunk = true,
            AcpEvent::PermissionApproved { .. } => saw_perm = true,
            _ => {}
        }
    }
    assert!(saw_chunk, "expected streamed TextChunk");
    assert!(saw_perm, "expected PermissionApproved");

    client.shutdown().await.expect("shutdown");
}

async fn run_js_sandbox_in_node_worker(req: &Value) -> WidgetVerifyResult {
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

#[tokio::test]
async fn e2e_widget_verify_captures_malicious_and_runtime_errors_then_passes_fix() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let mut bus_rx = bus.subscribe();

    let initial_pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.pulse-radar".into(),
            name: "CPU Pulse Radar".into(),
            version: "0.1.0".into(),
            author: "pulse-hub".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 340, h: 200 },
            topics: vec!["system.pulse".into()],
            sources: vec![],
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
            "export function onEvent(e, s) { const h = Array.isArray(s.history) ? s.history.slice(-10) : []; h.push(e.payload?.value ?? 0); return { value: e.payload?.value ?? 0, history: h }; }".into(),
        ),
        view_js: "export function render(ctx, state) { ctx.clearRect(0, 0, 340, 200); return false; }".into(),
        view_html: None,
    };
    bus.store()
        .upsert_widget(&initial_pkg, EventBus::now_ms())
        .expect("seed target widget");
    bus.publish("system.pulse", json!({ "value": 64 }), "push:http");

    let token = "e2e-verify-token".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let export_dir = std::env::temp_dir().join("pulse-hub-e2e-verify-exports");
    let app = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: token.clone(),
    })
    .merge(build_mcp_router(McpServer::new(
        bus.clone(),
        export_dir,
        token.clone(),
    )));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // Connect a real WS frontend sandbox bridge backed by isolated Node Worker sandboxes
    let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token={token}"))
        .await
        .expect("connect ws bridge");
    for _ in 0..100 {
        if bus.verify_broker().connected_client_count() > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        bus.verify_broker().connected_client_count() > 0,
        "WS verify bridge failed to register client"
    );

    let ws_task = tokio::spawn(async move {
        while let Some(Ok(msg)) = ws_stream.next().await {
            if let WsMsg::Text(txt) = msg {
                if let Ok(env) = serde_json::from_str::<Value>(&txt) {
                    if env.get("type").and_then(Value::as_str) == Some("widget.verify.request") {
                        let req_id = env["requestId"].as_str().unwrap_or_default().to_string();
                        let result = run_js_sandbox_in_node_worker(&env).await;
                        let reply = json!({
                            "type": "widget.verify.result",
                            "requestId": req_id,
                            "result": result,
                        });
                        if ws_stream
                            .send(WsMsg::Text(reply.to_string().into()))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        }
    });

    // Real ACP Agent calling MCP widget_read -> widget_verify (failing scripts -> fixed script) -> widget_write
    let mock_agent_js = r#"
const readline = require('readline');
let mcpUrl = '';
let mcpAuth = '';
const rl = readline.createInterface({ input: process.stdin });

async function callMcp(id, name, args) {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': mcpAuth },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
  });
  const json = await res.json();
  if (json.error) throw new Error('MCP error: ' + JSON.stringify(json.error));
  return json.result.structuredContent;
}

rl.on('line', async (line) => {
  const msg = JSON.parse(line);
  try {
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    const srv = msg.params.mcpServers[0];
    mcpUrl = srv.url;
    mcpAuth = srv.headers[0].value;
    await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': mcpAuth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    });
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-verify-e2e' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const promptText = msg.params.prompt[0].text;
    if (!promptText.includes('com.pulsehub.pulse-radar')) {
      throw new Error('Targeted prompt missing widgetId');
    }

    const readRes = await callMcp(2, 'widget_read', { id: 'com.pulsehub.pulse-radar' });
    const basePkg = readRes.widget;

    // 1. Static malicious API (eval) -> rejected cleanly
    const evalRes = await callMcp(3, 'widget_verify', {
      package: { ...basePkg, logicJs: 'export function onEvent() { return eval("1+1"); }' }
    });
    if (evalRes.passed !== false || !evalRes.runtimeError.includes('eval()')) {
      throw new Error('Expected eval rejection, got: ' + JSON.stringify(evalRes));
    }

    // 2. Runtime error in logic.js -> returns [logic.js] ReferenceError + stack
    const logicErrRes = await callMcp(4, 'widget_verify', {
      package: { ...basePkg, logicJs: 'export function onEvent(e, s) { return missingHelper(e, s); }' }
    });
    if (
      logicErrRes.passed !== false ||
      !logicErrRes.runtimeError.includes('[logic.js]') ||
      !logicErrRes.runtimeError.includes('missingHelper') ||
      !logicErrRes.runtimeError.includes('onEvent')
    ) {
      throw new Error('Expected logic.js error stack, got: ' + JSON.stringify(logicErrRes));
    }

    // 3. Prototype pollution attempt in logic.js -> blocked and returns TypeError stack
    const protoRes = await callMcp(5, 'widget_verify', {
      package: { ...basePkg, logicJs: 'export function onEvent() { Object.prototype.polluted = true; return {}; }' }
    });
    if (protoRes.passed !== false || !protoRes.runtimeError.includes('TypeError')) {
      throw new Error('Expected prototype pollution failure, got: ' + JSON.stringify(protoRes));
    }

    // 4. Runtime error in view.js render() -> returns [view.js] TypeError + stack
    const viewErrRes = await callMcp(6, 'widget_verify', {
      package: { ...basePkg, viewJs: 'export function render(ctx, state) { const x = undefined; return x.boom(); }' }
    });
    if (
      viewErrRes.passed !== false ||
      !viewErrRes.runtimeError.includes('[view.js]') ||
      !viewErrRes.runtimeError.includes('TypeError') ||
      !viewErrRes.runtimeError.includes('render')
    ) {
      throw new Error('Expected view.js error stack, got: ' + JSON.stringify(viewErrRes));
    }

    // 5. Infinite loop in view.js -> preempted within 500ms timeout
    const loopRes = await callMcp(7, 'widget_verify', {
      package: { ...basePkg, viewJs: 'export function render() { while (true) {} }' }
    });
    if (loopRes.passed !== false || !loopRes.runtimeError.includes('timeout')) {
      throw new Error('Expected infinite loop timeout, got: ' + JSON.stringify(loopRes));
    }

    // 6. Fixed bar-chart package -> passes live 1-frame sandbox check with real frameDurationMs
    const fixedPkg = {
      ...basePkg,
      viewJs: 'export function render(ctx, state) { ctx.clearRect(0, 0, 340, 200); const hist = Array.isArray(state.history) ? state.history : [40]; hist.forEach((v, i) => ctx.fillRect(14 + i * 16, 150 - v, 10, v)); return false; }'
    };
    const okRes = await callMcp(8, 'widget_verify', { package: fixedPkg });
    if (
      okRes.passed !== true ||
      okRes.sandboxExecuted !== true ||
      typeof okRes.frameDurationMs !== 'number' ||
      okRes.withinFrameBudget !== true
    ) {
      throw new Error('Expected successful verify, got: ' + JSON.stringify(okRes));
    }

    // 7. Write verified package -> hot-updates wall
    await callMcp(9, 'widget_write', { package: fixedPkg });

    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-verify-e2e', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Verified frameDurationMs=' + okRes.frameDurationMs.toFixed(2) + 'ms' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
  } catch (err) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32000, message: err && err.stack ? err.stack : String(err) }
    }) + '\n');
  }
});
"#;

    let mut client = AcpClient::spawn(&AcpAgentConfig {
        command: "node".into(),
        args: vec!["-e".into(), mock_agent_js.into()],
        cwd: std::env::temp_dir().to_string_lossy().to_string(),
    })
    .await
    .expect("spawn mock acp agent");

    client.initialize().await.expect("acp init");
    let mcp_url = format!("http://{addr}/mcp");
    client
        .start_session(&std::env::temp_dir().to_string_lossy(), &mcp_url, &token)
        .await
        .expect("acp session");

    let resp = timeout(
        Duration::from_secs(10),
        client.prompt("[Target Widget: com.pulsehub.pulse-radar] 把波形改成柱状图"),
    )
    .await
    .expect("prompt timeout")
    .expect("prompt ok");
    assert_eq!(resp["stopReason"], "end_turn");

    // Verify widget in SQLite now contains the bar-chart view.js
    let updated = bus
        .store()
        .get_widget("com.pulsehub.pulse-radar")
        .expect("db")
        .expect("exists");
    assert!(updated.view_js.contains("fillRect"));

    // Verify hub.widget.updated fired (after the initial system.pulse publish)
    let mut saw_widget_updated = false;
    while let Ok(Ok(evt)) = timeout(Duration::from_millis(200), bus_rx.recv()).await {
        if evt.topic == "hub.widget.updated" {
            saw_widget_updated = true;
            break;
        }
    }
    assert!(saw_widget_updated, "expected hub.widget.updated broadcast");

    client.shutdown().await.expect("shutdown");
    ws_task.abort();
}

async fn run_real_agent_handshake_test(agent_id: &str) {
    let agents = detect_available_agents();
    let Some(agent) = agents.into_iter().find(|a| a.id == agent_id && a.installed) else {
        return; // Skip gracefully on CI where this local CLI isn't installed
    };

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let token = format!("real-{agent_id}-tok");
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let export_dir = std::env::temp_dir().join(format!("pulse-hub-{agent_id}-exports"));
    let app = build_mcp_router(McpServer::new(bus, export_dir, token.clone()));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let mut client = AcpClient::spawn(&AcpAgentConfig {
        command: agent.command,
        args: agent.args,
        cwd: std::env::temp_dir().to_string_lossy().to_string(),
    })
    .await
    .unwrap_or_else(|e| panic!("spawn real {agent_id} acp failed: {e}"));

    let init = timeout(Duration::from_secs(20), client.initialize())
        .await
        .unwrap_or_else(|_| panic!("{agent_id} initialize timeout"))
        .unwrap_or_else(|e| panic!("{agent_id} initialize failed: {e}"));
    assert_eq!(init["protocolVersion"], 1);

    let mcp_url = format!("http://{addr}/mcp");
    let sid = timeout(
        Duration::from_secs(25),
        client.start_session(&std::env::temp_dir().to_string_lossy(), &mcp_url, &token),
    )
    .await
    .unwrap_or_else(|_| panic!("{agent_id} session/new timeout"))
    .unwrap_or_else(|e| panic!("{agent_id} session/new failed: {e}"));
    assert!(!sid.is_empty(), "expected real {agent_id} sessionId");

    client
        .shutdown()
        .await
        .unwrap_or_else(|e| panic!("shutdown real {agent_id} failed: {e}"));
}

#[tokio::test]
async fn e2e_mcp_canvas_context_executes_builtin_to_context_over_ws_worker_bridge() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);

    let repo_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let builtins = [
        (
            "com.pulsehub.mini-kanban",
            json!({ "boardTitle": "Q4 Board" }),
        ),
        (
            "com.pulsehub.quick-scratchpad",
            json!({ "badgeLabel": "NOTES" }),
        ),
        (
            "com.pulsehub.action-deck",
            json!({ "deckTitle": "OPS DECK", "buttons": [{ "id": "b1", "title": "Recap", "kind": "ai", "actionId": "ai_quick_prompt" }] }),
        ),
        (
            "com.pulsehub.git-status",
            json!({ "title": "pulse-hub", "subtitle": "main · ↑0 ↓0", "badge": "1 dirty", "metrics": [{ "label": "Branch", "value": "feat/issue-84" }, { "label": "Changes", "value": "1 mod" }], "items": [{ "title": "src/mcp.rs", "detail": "modified" }] }),
        ),
        (
            "com.pulsehub.agent-radar",
            json!({ "badge": "1 running", "totalRunning": 1, "totalWaiting": 0, "activeEngines": 1, "installedEngines": 2, "engines": [{ "id": "codex", "name": "Codex CLI", "installed": true, "running": 1, "waiting": 0, "activeProcesses": 1, "status": "running", "source": "ps", "lastUpdated": 1700000000000i64 }], "waitingItems": [] }),
        ),
    ];

    for (idx, (id, sample_state)) in builtins.iter().enumerate() {
        let dir = repo_root.join("widgets").join(id);
        let manifest_str = std::fs::read_to_string(dir.join("manifest.json")).expect("manifest");
        let manifest: widget_pkg::WidgetManifest =
            serde_json::from_str(&manifest_str).expect("parse manifest");
        let logic_js = std::fs::read_to_string(dir.join("logic.js")).expect("logic.js");
        let view_js = std::fs::read_to_string(dir.join("view.js"))
            .unwrap_or_else(|_| "export default function render() { return {}; }".into());
        let view_html = std::fs::read_to_string(dir.join("view.html")).ok();
        let pkg = widget_pkg::WidgetPackage {
            manifest,
            logic_js: Some(logic_js),
            view_js,
            view_html,
        };
        bus.store()
            .upsert_widget(&pkg, 1_000 + idx as i64)
            .expect("seed builtin");
        bus.store()
            .save_widget_state(id, sample_state, 2_000 + idx as i64)
            .expect("seed state");
        bus.store()
            .upsert_layout(&widget_pkg::CanvasLayoutItem {
                canvas_id: "default".into(),
                widget_id: (*id).into(),
                x: 40.0 + (idx as f64) * 380.0,
                y: 80.0,
                w: 340,
                h: 220,
                visible: true,
                z_index: idx as i32,
                pinned: false,
            })
            .expect("seed layout");
    }

    let token = "e2e-ctx-token".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let app = build_bus_router(BusServerState {
        bus: bus.clone(),
        bearer_token: token.clone(),
    })
    .merge(build_mcp_router(McpServer::new(
        bus.clone(),
        std::env::temp_dir().join("pulse-hub-e2e-ctx-exports"),
        token.clone(),
    )));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // Connect a WS client simulating the frontend Logic Worker responding to widget.context.request.
    let (mut ws_stream, _) = connect_async(
        tokio_tungstenite::tungstenite::http::Request::builder()
            .uri(format!("ws://{addr}/api/v1/ws"))
            .header("Authorization", format!("Bearer {token}"))
            .header(
                "Sec-WebSocket-Key",
                tokio_tungstenite::tungstenite::handshake::client::generate_key(),
            )
            .header("Sec-WebSocket-Version", "13")
            .header("Host", addr.to_string())
            .header("Connection", "Upgrade")
            .header("Upgrade", "websocket")
            .body(())
            .expect("ws req"),
    )
    .await
    .expect("ws connect");

    let ws_task = tokio::spawn(async move {
        while let Some(Ok(WsMsg::Text(txt))) = ws_stream.next().await {
            let Ok(msg) = serde_json::from_str::<Value>(&txt) else {
                continue;
            };
            if msg.get("type").and_then(Value::as_str) != Some("widget.context.request") {
                continue;
            }
            let req_id = msg["requestId"].as_str().unwrap_or_default().to_string();
            let logic_js = msg["logicJs"].as_str().unwrap_or_default().to_string();
            let state = msg["state"].clone();
            let config = msg["config"].clone();
            let node_script = r#"
                const code = process.env.LOGIC_JS
                  .replace(/\bexport\s+default\s+function\s+(onEvent|toContext)\b/g, 'function $1')
                  .replace(/\bexport\s+function\s+(onEvent|toContext)\b/g, 'function $1')
                  .replace(/\bexport\s+(?:const|let|var)\s+(onEvent|toContext)\s*=/g, 'var $1 =');
                const fn = new Function(code + '\nreturn typeof toContext === "function" ? toContext : null;')();
                if (!fn) {
                  process.stdout.write(JSON.stringify({ ok: true, hasToContext: false, durationMs: 0.1 }));
                } else {
                  const res = fn(JSON.parse(process.env.STATE_JSON), JSON.parse(process.env.CFG_JSON));
                  process.stdout.write(JSON.stringify({ ok: true, hasToContext: true, context: res, durationMs: 0.2 }));
                }
            "#;
            let out = tokio::process::Command::new("node")
                .arg("-e")
                .arg(node_script)
                .env("LOGIC_JS", &logic_js)
                .env("STATE_JSON", state.to_string())
                .env("CFG_JSON", config.to_string())
                .output()
                .await
                .expect("run node toContext");
            assert!(
                out.status.success(),
                "node failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            let result: Value = serde_json::from_slice(&out.stdout).expect("parse node json");
            let reply = json!({
                "type": "widget.context.result",
                "requestId": req_id,
                "result": result,
            });
            if ws_stream
                .send(WsMsg::Text(reply.to_string().into()))
                .await
                .is_err()
            {
                break;
            }
        }
    });

    for _ in 0..40 {
        if bus.context_broker().connected_client_count() > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(bus.context_broker().connected_client_count(), 1);

    // Call MCP HTTP endpoint for canvas_context summary across all 5 built-in widgets.
    let summary_out = tokio::process::Command::new("node")
        .arg("-e")
        .arg(
            r#"
            (async () => {
              const res = await fetch(process.env.MCP_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + process.env.TOKEN },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'canvas_context', arguments: {} } }),
              });
              process.stdout.write(await res.text());
            })();
        "#,
        )
        .env("MCP_URL", format!("http://{addr}/mcp"))
        .env("TOKEN", &token)
        .output()
        .await
        .expect("call mcp http");
    assert!(summary_out.status.success());
    let rpc: Value = serde_json::from_slice(&summary_out.stdout).expect("rpc json");
    let sc = &rpc["result"]["structuredContent"];
    assert_eq!(sc["mode"], "summary");
    assert_eq!(sc["count"], 5);
    let widgets = sc["widgets"].as_array().expect("widgets");
    for (id, _) in &builtins {
        let entry = widgets
            .iter()
            .find(|w| w["widgetId"] == *id)
            .unwrap_or_else(|| panic!("missing builtin {id} in summary"));
        assert_eq!(
            entry["hasCustomContext"], true,
            "expected toContext on {id}"
        );
    }
    let git_entry = widgets
        .iter()
        .find(|w| w["widgetId"] == "com.pulsehub.git-status")
        .expect("git-status");
    assert_eq!(git_entry["context"]["branch"], "feat/issue-84");
    assert_eq!(git_entry["context"]["dirtyCount"], 1);
    let kanban_entry = widgets
        .iter()
        .find(|w| w["widgetId"] == "com.pulsehub.mini-kanban")
        .expect("mini-kanban");
    assert_eq!(kanban_entry["context"]["boardTitle"], "Q4 Board");
    assert_eq!(kanban_entry["context"]["counts"]["total"], 5);

    ws_task.abort();
}

#[tokio::test]
async fn e2e_real_agy_acp_handshake_and_mcp_injection() {
    run_real_agent_handshake_test("agy").await;
}

#[tokio::test]
async fn e2e_real_claude_acp_handshake_and_mcp_injection() {
    run_real_agent_handshake_test("claude").await;
}

#[tokio::test]
async fn e2e_real_codex_acp_handshake_and_mcp_injection() {
    run_real_agent_handshake_test("codex").await;
}

#[tokio::test]
async fn e2e_real_opencode_acp_handshake_and_mcp_injection() {
    run_real_agent_handshake_test("opencode").await;
}

#[tokio::test]
#[ignore = "requires local authenticated agy CLI"]
async fn e2e_real_agy_mcp_discovers_and_invokes_underscore_tools() {
    let agents = detect_available_agents();
    let Some(agent) = agents.into_iter().find(|a| a.id == "agy" && a.installed) else {
        return;
    };

    let store = StateStore::open_in_memory().expect("store");
    store
        .create_canvas("ops-probe", "Ops Probe Canvas")
        .expect("create canvas");
    store
        .upsert_acp_session(&AcpSessionCardRecord {
            session_id: "sess-agy-probe-1".into(),
            canvas_id: "ops-probe".into(),
            title: "AGY Probe Target".into(),
            engine: "codex".into(),
            command: None,
            args: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().to_string(),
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
            prompt_capabilities: None,
            timeline: Vec::new(),
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived_at: None,
            archived: false,
            x: 60.0,
            y: 80.0,
            w: 360,
            h: 280,
            visible: true,
            z_index: 1,
            pinned: false,
            status: AcpSessionStatus::Idle,
            last_error: None,
            created_at: 1000,
            updated_at: 1000,
        })
        .expect("upsert session");

    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let token = "real-agy-tool-tok".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let export_dir = std::env::temp_dir().join("pulse-hub-agy-tool-exports");
    let app = build_mcp_router(McpServer::new(bus, export_dir, token.clone()));
    let server_task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let mut client = AcpClient::spawn(&AcpAgentConfig {
        command: agent.command,
        args: agent.args,
        cwd: std::env::temp_dir().to_string_lossy().to_string(),
    })
    .await
    .expect("spawn agy acp");
    let mut evt_rx = client.subscribe();

    timeout(Duration::from_secs(20), client.initialize())
        .await
        .expect("agy initialize timeout")
        .expect("agy initialize");

    let mcp_url = format!("http://{addr}/mcp");
    let sid = timeout(
        Duration::from_secs(25),
        client.start_session(&std::env::temp_dir().to_string_lossy(), &mcp_url, &token),
    )
    .await
    .expect("agy session/new timeout")
    .expect("agy session/new");
    assert!(!sid.is_empty());

    let prompt_res = timeout(
        Duration::from_secs(60),
        client.prompt(
            "Call the pulse-hub MCP tools acp_list and canvas_list directly (do not use shell commands) and output the exact sessionId and custom canvas id you found.",
        ),
    )
    .await
    .expect("agy prompt timeout")
    .expect("agy prompt");
    assert!(prompt_res.get("stopReason").is_some());

    let mut streamed = String::new();
    let mut called_tools = Vec::new();
    while let Ok(evt) = evt_rx.try_recv() {
        match evt {
            AcpEvent::TextChunk { text } => streamed.push_str(&text),
            AcpEvent::ToolCall { title, .. } => called_tools.push(title),
            _ => {}
        }
    }
    assert!(
        streamed.contains("sess-agy-probe-1") && streamed.contains("ops-probe"),
        "expected agy reply to contain real MCP tool results (called_tools={called_tools:?}), got:\n{streamed}"
    );

    let _ = client.shutdown().await;
    server_task.abort();
}

#[tokio::test]
async fn e2e_acp_pool_runs_concurrent_multi_engine_sessions_with_permissions_and_bus_sync() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let mut bus_rx = bus.subscribe();

    let base_dir =
        std::env::temp_dir().join(format!("pulse-hub-acp-pool-multi-{}", uuid::Uuid::new_v4()));
    let dir_a = base_dir.join("repo-alpha");
    let dir_b = base_dir.join("repo-beta");
    std::fs::create_dir_all(&dir_a).expect("dir_a");
    std::fs::create_dir_all(&dir_b).expect("dir_b");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let permCounter = 0;
let pendingPerm = null;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const promptText = msg.params.prompt[0].text;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting ' + process.cwd() } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Read README.md', kind: 'read', status: 'completed' } }
    }) + '\n');
    permCounter += 1;
    const permId = 100 + permCounter;
    pendingPerm = { promptMsgId: msg.id, sessionId: msg.params.sessionId, promptText, step: 1 };
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: permId,
      method: 'session/request_permission',
      params: {
        toolCall: { toolCallId: 'tc-run-1', title: 'Run tests in ' + process.cwd(), kind: 'execute' },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Allow session', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
        ]
      }
    }) + '\n');
    return;
  }
  if (msg.id && pendingPerm && msg.result && msg.result.outcome) {
    const outcome = msg.result.outcome;
    if (pendingPerm.step === 1 && pendingPerm.promptText.includes('SESSION_ALLOW')) {
      pendingPerm.step = 2;
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 202,
        method: 'session/request_permission',
        params: {
          toolCall: { toolCallId: 'tc-run-2', title: 'Second command', kind: 'execute' },
          options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }]
        }
      }) + '\n');
      return;
    }
    const statusText = outcome.outcome === 'selected'
      ? 'Completed in ' + process.cwd() + ' (' + outcome.optionId + ').'
      : 'Permission rejected in ' + process.cwd() + '.';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: pendingPerm.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: statusText } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: pendingPerm.promptMsgId, result: { stopReason: 'end_turn' } }) + '\n');
    pendingPerm = null;
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));
    let mut evt_rx = pool.subscribe();

    pool.register_session(AcpSessionSpec {
        session_id: "card-claude-a".into(),
        engine: "claude".into(),
        title: "Claude · repo-alpha".into(),
        command: Some("node".into()),
        args: vec!["-e".into(), mock_agent_js.into()],
        cwd: dir_a.to_string_lossy().to_string(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    })
    .await;

    pool.register_session(AcpSessionSpec {
        session_id: "card-codex-b".into(),
        engine: "codex".into(),
        title: "Codex · repo-beta".into(),
        command: Some("node".into()),
        args: vec!["-e".into(), mock_agent_js.into()],
        cwd: dir_b.to_string_lossy().to_string(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    })
    .await;

    let p1_pool = pool.clone();
    let p1 = tokio::spawn(async move {
        p1_pool
            .prompt_session("card-claude-a", "Run task A")
            .await
            .expect("prompt A")
    });

    let p2_pool = pool.clone();
    let p2 = tokio::spawn(async move {
        p2_pool
            .prompt_session("card-codex-b", "Run SESSION_ALLOW task B")
            .await
            .expect("prompt B")
    });

    // Collect permission requests for both concurrent sessions and approve them independently
    let mut perm_a = None;
    let mut perm_b = None;
    let mut seen_a_text = String::new();
    let mut seen_b_text = String::new();
    let mut auto_approved_b_second = false;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            match (&ev.session_id[..], &ev.event) {
                ("card-claude-a", AcpEvent::PermissionRequest { request_id, .. }) => {
                    perm_a = Some(request_id.clone());
                    pool.respond_permission(
                        "card-claude-a",
                        request_id,
                        AcpPermissionDecision::AllowOnce,
                    )
                    .await
                    .expect("approve once A");
                }
                ("card-codex-b", AcpEvent::PermissionRequest { request_id, .. }) => {
                    perm_b = Some(request_id.clone());
                    pool.respond_permission(
                        "card-codex-b",
                        request_id,
                        AcpPermissionDecision::AllowSession,
                    )
                    .await
                    .expect("approve session B");
                }
                ("card-codex-b", AcpEvent::PermissionApproved { .. }) => {
                    auto_approved_b_second = true;
                }
                ("card-claude-a", AcpEvent::TextChunk { text }) => seen_a_text.push_str(text),
                ("card-codex-b", AcpEvent::TextChunk { text }) => seen_b_text.push_str(text),
                _ => {}
            }
        }
        if p1.is_finished()
            && p2.is_finished()
            && !seen_a_text.is_empty()
            && !seen_b_text.is_empty()
        {
            break;
        }
    }

    assert!(
        perm_a.is_some(),
        "expected permission prompt for card-claude-a"
    );
    assert!(
        perm_b.is_some(),
        "expected permission prompt for card-codex-b"
    );
    assert!(
        auto_approved_b_second,
        "expected AllowSession on card-codex-b to auto-approve second permission request"
    );

    let r1 = p1.await.expect("join p1");
    let r2 = p2.await.expect("join p2");
    assert_eq!(r1["stopReason"], "end_turn");
    assert_eq!(r2["stopReason"], "end_turn");

    assert!(
        seen_a_text.contains("repo-alpha"),
        "card-claude-a must run directly in dir_a, got: {seen_a_text}"
    );
    assert!(
        seen_b_text.contains("repo-beta"),
        "card-codex-b must run directly in dir_b, got: {seen_b_text}"
    );

    // Verify core-bus published agent.acp.status transitions for both sessions
    let mut bus_sessions_seen = std::collections::HashSet::new();
    while let Ok(evt) = bus_rx.try_recv() {
        if evt.topic == "agent.acp.status" {
            if let Some(sid) = evt.payload.get("sessionId").and_then(Value::as_str) {
                bus_sessions_seen.insert((
                    sid.to_string(),
                    evt.payload["status"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                ));
            }
        }
    }
    assert!(bus_sessions_seen.contains(&("card-claude-a".into(), "running".into())));
    assert!(bus_sessions_seen.contains(&("card-claude-a".into(), "waiting".into())));
    assert!(bus_sessions_seen.contains(&("card-claude-a".into(), "done".into())));
    assert!(bus_sessions_seen.contains(&("card-codex-b".into(), "done".into())));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&base_dir);
}

#[tokio::test]
async fn e2e_acp_pool_cancels_and_destroys_sessions_independently() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);

    let dir = std::env::temp_dir().join(format!("pulse-hub-acp-cancel-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("dir");

    let cancellable_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let activePrompt = null;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-' + process.pid } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const txt = msg.params.prompt[0].text;
    if (txt.includes('HOLD')) {
      activePrompt = setTimeout(() => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
        activePrompt = null;
      }, 15000);
      activePrompt._msgId = msg.id;
    } else {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fast done.' } } }
        }) + '\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      }, 120);
    }
  } else if (msg.method === 'session/cancel') {
    if (activePrompt) {
      const id = activePrompt._msgId;
      clearTimeout(activePrompt);
      activePrompt = null;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } }) + '\n');
    }
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    for (sid, engine) in [("sess-hold", "agy"), ("sess-fast", "opencode")] {
        pool.register_session(AcpSessionSpec {
            session_id: sid.into(),
            engine: engine.into(),
            title: sid.into(),
            command: Some("node".into()),
            args: vec!["-e".into(), cancellable_agent_js.into()],
            cwd: dir.to_string_lossy().to_string(),
            interactive_permissions: true,
            ..AcpSessionSpec::default()
        })
        .await;
    }

    let pool_hold = pool.clone();
    let hold_task =
        tokio::spawn(async move { pool_hold.prompt_session("sess-hold", "HOLD").await });
    let pool_fast = pool.clone();
    let fast_task =
        tokio::spawn(async move { pool_fast.prompt_session("sess-fast", "FAST").await });

    // Wait briefly until sess-hold has entered Running
    for _ in 0..40 {
        if let Some(st) = pool.session_status("sess-hold").await {
            if st.status == AcpSessionStatus::Running {
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    assert!(pool.cancel_session("sess-hold").await.expect("cancel"));

    let hold_res = timeout(Duration::from_secs(3), hold_task)
        .await
        .expect("cancel timeout")
        .expect("join hold")
        .expect("hold ok");
    assert_eq!(hold_res["stopReason"], "cancelled");

    let fast_res = timeout(Duration::from_secs(3), fast_task)
        .await
        .expect("fast timeout")
        .expect("join fast")
        .expect("fast ok");
    assert_eq!(fast_res["stopReason"], "end_turn");

    assert_eq!(
        pool.session_status("sess-hold")
            .await
            .expect("st hold")
            .status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        pool.session_status("sess-fast")
            .await
            .expect("st fast")
            .status,
        AcpSessionStatus::Done
    );

    // Destroy sess-hold without affecting sess-fast
    assert!(pool.destroy_session("sess-hold").await.expect("destroy"));
    assert!(pool.session_status("sess-hold").await.is_none());
    assert!(
        pool.session_status("sess-fast")
            .await
            .expect("still exists")
            .connected
    );

    // Idle reaper cleans completed subprocess back to 0 MB
    let reaped = pool.reap_idle_sessions(Duration::ZERO).await;
    assert_eq!(reaped, 1);
    assert!(
        !pool
            .session_status("sess-fast")
            .await
            .expect("exists")
            .connected
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_card_ai_action_acp_executes_in_cwd_streams_and_supports_cancel() {
    use serde_json::Map;
    use widget_pkg::{render_ai_prompt_template, resolve_action_cwd, ActionSpec};

    let tmp_root =
        std::env::temp_dir().join(format!("pulse-hub-card-ai-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_root);
    std::fs::create_dir_all(&tmp_root).expect("mkdir tmp_root");
    let tmp_root = std::fs::canonicalize(&tmp_root).expect("canonicalize tmp_root");
    std::fs::write(
        tmp_root.join("README.md"),
        "# Test Repo\nCard AI action working directory marker\n",
    )
    .expect("write marker file");

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let mut bus_rx = bus.subscribe();

    let token = "e2e-card-ai-tok".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let export_dir = tmp_root.join("exports");
    let app = build_mcp_router(McpServer::new(bus.clone(), export_dir, token.clone()));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let action: ActionSpec = serde_json::from_value(json!({
        "id": "summarize_changes",
        "label": "总结改动 / 起草 Commit",
        "kind": "ai_prompt",
        "promptTemplate": "Work in {{cwd}}\n{{toContext}}",
        "cwd": "{{config:repoPath}}",
        "resultTopic": "dev.git.summary",
        "resultTarget": "state.aiSummary"
    }))
    .expect("parse ai_prompt action");

    let manifest = WidgetManifest {
        schema_version: "1.0".into(),
        id: "com.pulsehub.e2e-git".into(),
        name: "Git Status".into(),
        version: "0.1.0".into(),
        author: "test".into(),
        renderer: RendererKind::Schema,
        default_size: WidgetSize { w: 320, h: 210 },
        topics: vec!["dev.git".into(), "dev.git.summary".into()],
        sources: vec![],
        permissions: WidgetPermissions::default(),
        config_schema: json!({
            "type": "object",
            "properties": {
                "repoPath": { "type": "string", "default": "." }
            }
        }),
        actions: vec![action.clone()],
        notification_presets: vec![],
        i18n: None,
        allow_ai_read: true,
        default_pinned: false,
        artifact: None,
    };
    let pkg = WidgetPackage {
        manifest: manifest.clone(),
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    store.upsert_widget(&pkg, 1000).expect("upsert widget");

    let mut cfg_map = Map::new();
    cfg_map.insert(
        "repoPath".into(),
        Value::String(tmp_root.to_string_lossy().to_string()),
    );
    let cwd = resolve_action_cwd(&action, &manifest.config_schema, &cfg_map, None, ".")
        .expect("resolve cwd");
    assert_eq!(cwd, tmp_root.to_string_lossy());

    let prompt = render_ai_prompt_template(
        action.prompt_template.as_deref().unwrap(),
        &manifest,
        &json!({ "title": "e2e-git", "items": [{ "title": "README.md", "detail": "modified" }] }),
        &manifest.config_schema,
        &cfg_map,
        &cwd,
        None,
    )
    .expect("render template");

    let mock_agent_js = r#"
const fs = require('fs');
const path = require('path');
const readline = require('readline');
let sessionCwd = '';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    sessionCwd = msg.params.cwd;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-card-ai' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const promptText = msg.params.prompt[0].text;
    const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
    const slowMode = promptText.includes('SLOW_CANCEL');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting cwd...' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'tool_call', title: 'git diff', status: 'completed' } }
    }) + '\n');
    if (slowMode) {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      }, 15000);
      return;
    }
    const markerOk = readme.includes('working directory marker') && sessionCwd === process.cwd();
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Summary ok=' + markerOk + '\n' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '```commit\nfeat(ui): support card ai actions\n```' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let mcp_url = format!("http://{addr}/mcp");
    let (evt_tx, mut evt_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    let outcome = timeout(
        Duration::from_secs(5),
        run_acp_prompt_once(
            &AcpAgentConfig {
                command: "node".into(),
                args: vec!["-e".into(), mock_agent_js.into()],
                cwd: cwd.clone(),
            },
            &mcp_url,
            &token,
            &prompt,
            cancel_rx,
            evt_tx,
        ),
    )
    .await
    .expect("run timeout")
    .expect("run ok");

    let AcpRunOutcome::Completed(output) = outcome else {
        panic!("expected completed outcome");
    };
    assert!(output.text.contains("Summary ok=true"));
    assert!(output.text.contains("feat(ui): support card ai actions"));

    let mut saw_thought = false;
    let mut saw_tool = false;
    while let Ok(ev) = evt_rx.try_recv() {
        match ev {
            AcpEvent::ThoughtChunk { .. } => saw_thought = true,
            AcpEvent::ToolCall { title, .. } if title == "git diff" => saw_tool = true,
            _ => {}
        }
    }
    assert!(saw_thought && saw_tool);

    let backfill = bus
        .apply_widget_ai_action_result(
            &manifest.id,
            &action,
            &cwd,
            &output.text,
            output.structured.as_ref(),
            None,
            false,
            false,
        )
        .expect("backfill");
    assert_eq!(backfill.backfilled_state.unwrap()["aiSummary"], output.text);
    let pub_evt = timeout(Duration::from_secs(2), bus_rx.recv())
        .await
        .expect("bus recv")
        .expect("evt");
    assert_eq!(pub_evt.topic, "dev.git.summary");

    // Verify immediate cancellation aborts slow ACP run cleanly
    let (evt_tx2, _evt_rx2) = tokio::sync::mpsc::unbounded_channel();
    let (cancel_tx2, cancel_rx2) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        let _ = cancel_tx2.send(());
    });
    let cancel_outcome = timeout(
        Duration::from_secs(3),
        run_acp_prompt_once(
            &AcpAgentConfig {
                command: "node".into(),
                args: vec!["-e".into(), mock_agent_js.into()],
                cwd,
            },
            &mcp_url,
            &token,
            "SLOW_CANCEL",
            cancel_rx2,
            evt_tx2,
        ),
    )
    .await
    .expect("cancel timeout")
    .expect("cancel ok");
    assert_eq!(cancel_outcome, AcpRunOutcome::Cancelled);

    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_mcp_acp_spawn_enforces_concurrency_limit_and_parallel_race_guardrail() {
    use core_protocol::JsonRpcRequest;
    use widget_pkg::DesktopSettings;

    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-mcp-limit-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time")
            .as_nanos()
    ));
    std::fs::create_dir_all(&tmp_root).expect("mkdir");
    let cwd = tmp_root.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'mock-sess' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
    }, 3000);
  }
});
"#;

    let store = StateStore::open_in_memory().expect("store");
    let settings = DesktopSettings {
        max_concurrent_acp_sessions: 2,
        ..DesktopSettings::default()
    };
    store
        .save_desktop_settings(&settings, 100)
        .expect("save settings");

    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let token = "e2e-limit-token".to_string();
    let pool = Arc::new(AcpSessionPool::new(
        bus.clone(),
        String::new(),
        token.clone(),
    ));
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), mock_agent_js.into()]);
    let mcp =
        McpServer::new(bus.clone(), tmp_root.join("exports"), token).with_acp_pool(pool.clone());

    let spawn_args = |title: &str| {
        json!({
            "name": "acp_spawn",
            "arguments": {
                "title": title,
                "engine": "claude",
                "cwd": cwd,
                "initialPrompt": "HOLD"
            }
        })
    };

    let r1 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: spawn_args("Session 1"),
        })
        .await;
    assert!(r1.error.is_none(), "spawn 1 error: {:?}", r1.error);
    let sid1 = r1.result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    let r2 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: spawn_args("Session 2"),
        })
        .await;
    assert!(r2.error.is_none(), "spawn 2 error: {:?}", r2.error);
    let sid2 = r2.result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    assert_eq!(pool.active_running_session_count().await, 2);

    // 3rd spawn must be rejected cleanly with CONCURRENCY_LIMIT_REACHED
    let r3 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: spawn_args("Session 3"),
        })
        .await;
    let err3 = r3.error.expect("expected CONCURRENCY_LIMIT_REACHED");
    assert!(err3.message.contains("CONCURRENCY_LIMIT_REACHED"));
    assert_eq!(
        err3.data,
        Some(json!({ "code": "CONCURRENCY_LIMIT_REACHED" }))
    );

    // Cancel one running session -> frees slot so another spawn succeeds
    let c1 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({ "name": "acp_cancel", "arguments": { "sessionId": sid1 } }),
        })
        .await;
    assert!(c1.error.is_none(), "cancel 1 failed: {:?}", c1.error);
    assert_eq!(pool.active_running_session_count().await, 1);

    let r4 = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/call".into(),
            params: spawn_args("Session 4"),
        })
        .await;
    assert!(
        r4.error.is_none(),
        "spawn 4 failed after cancel: {:?}",
        r4.error
    );
    let sid4 = r4.result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    for sid in [&sid2, &sid4] {
        let _ = pool.destroy_session(sid).await;
    }

    // Parallel TOCTOU race check: with limit = 1, two concurrent acp_spawn calls must yield 1 ok + 1 CONCURRENCY_LIMIT_REACHED
    let store2 = StateStore::open_in_memory().expect("store2");
    let settings2 = DesktopSettings {
        max_concurrent_acp_sessions: 1,
        ..DesktopSettings::default()
    };
    store2
        .save_desktop_settings(&settings2, 100)
        .expect("save settings2");
    let proxy2 = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy2");
    let bus2 = EventBus::new(store2, proxy2);
    let pool2 = Arc::new(AcpSessionPool::new(
        bus2.clone(),
        String::new(),
        "race-tok".into(),
    ));
    pool2.set_engine_command_override("claude", "node", vec!["-e".into(), mock_agent_js.into()]);
    let mcp2 = McpServer::new(bus2, tmp_root.join("exports2"), "race-tok".into())
        .with_acp_pool(pool2.clone());

    let (p1, p2) = tokio::join!(
        mcp2.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(101)),
            method: "tools/call".into(),
            params: spawn_args("Race 1"),
        }),
        mcp2.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(102)),
            method: "tools/call".into(),
            params: spawn_args("Race 2"),
        })
    );
    let responses = [p1, p2];
    let successes: Vec<&core_protocol::JsonRpcResponse> =
        responses.iter().filter(|r| r.error.is_none()).collect();
    let rejections: Vec<&core_protocol::JsonRpcResponse> =
        responses.iter().filter(|r| r.error.is_some()).collect();
    assert_eq!(
        successes.len(),
        1,
        "expected strictly 1 parallel spawn success"
    );
    assert_eq!(
        rejections.len(),
        1,
        "expected strictly 1 parallel spawn rejection"
    );
    assert_eq!(
        rejections[0].error.as_ref().unwrap().data,
        Some(json!({ "code": "CONCURRENCY_LIMIT_REACHED" }))
    );

    let winner_sid = successes[0].result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();
    let _ = pool2.destroy_session(&winner_sid).await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_mcp_acp_send_queues_with_source_and_cancel_preserves_history() {
    use core_protocol::JsonRpcRequest;
    use widget_pkg::DesktopSettings;

    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-mcp-send-cancel-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time")
            .as_nanos()
    ));
    std::fs::create_dir_all(&tmp_root).expect("mkdir");
    let cwd = tmp_root.to_string_lossy().to_string();
    let cancel_marker = tmp_root.join("cancelled.txt");

    let mock_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const cancelFile = {};
const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', (line) => {{
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1 }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'mock-ctrl-sess' }} }}) + '\n');
  }} else if (msg.method === 'session/cancel') {{
    fs.writeFileSync(cancelFile, 'cancelled\n', 'utf8');
  }} else if (msg.method === 'session/prompt') {{
    const text = msg.params.prompt[0].text;
    const emit = (reply) => {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{ sessionId: 'mock-ctrl-sess', update: {{ sessionUpdate: 'agent_message_chunk', content: {{ type: 'text', text: reply }} }} }}
      }}) + '\n');
      process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
    }};
    if (text.includes('SHORT_HOLD')) {{
      setTimeout(() => emit('reply-short'), 250);
    }} else if (text.includes('LONG_HOLD')) {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{ sessionId: 'mock-ctrl-sess', update: {{ sessionUpdate: 'agent_thought_chunk', content: {{ type: 'text', text: 'LONG_STARTED' }} }} }}
      }}) + '\n');
      setTimeout(() => emit('reply-long'), 15000);
    }} else {{
      emit('reply-' + text);
    }}
  }}
}});
"#,
        serde_json::to_string(&cancel_marker.to_string_lossy().to_string()).expect("json")
    );

    let store = StateStore::open_in_memory().expect("store");
    store
        .save_desktop_settings(&DesktopSettings::default(), 100)
        .expect("save");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store, proxy);
    let token = "e2e-send-cancel-tok".to_string();
    let pool = Arc::new(AcpSessionPool::new(
        bus.clone(),
        String::new(),
        token.clone(),
    ));
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), mock_agent_js]);
    let mcp =
        McpServer::new(bus.clone(), tmp_root.join("exports"), token).with_acp_pool(pool.clone());

    // 1. Spawn Coordinator card (idle parent)
    let parent_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Coordinator",
                    "engine": "claude",
                    "cwd": cwd
                }
            }),
        })
        .await;
    assert!(parent_resp.error.is_none());
    let parent_id = parent_resp.result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    // 2. Spawn Worker card with parentSessionId + SHORT_HOLD initialPrompt
    let child_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "Worker",
                    "engine": "claude",
                    "cwd": cwd,
                    "parentSessionId": parent_id,
                    "initialPrompt": "SHORT_HOLD step-1"
                }
            }),
        })
        .await;
    assert!(
        child_resp.error.is_none(),
        "child spawn error: {:?}",
        child_resp.error
    );
    let child_id = child_resp.result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    // 3. Immediately queue a follow-up command via acp_send while running
    let queued_send = timeout(
        Duration::from_millis(500),
        mcp.handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_send",
                "arguments": {
                    "sessionId": child_id,
                    "prompt": "FAST step-2",
                    "source": { "sessionId": parent_id }
                }
            }),
        }),
    )
    .await
    .expect("acp_send should be non-blocking");
    assert!(queued_send.error.is_none());
    let send_out = &queued_send.result.as_ref().unwrap()["structuredContent"];
    assert_eq!(send_out["ok"], true);
    assert_eq!(send_out["sessionId"], child_id);
    assert_eq!(send_out["queued"], true);

    // 4. Wait until both step-1 and queued step-2 complete naturally in FIFO order
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let snap = pool
            .get_session_timeline(&child_id)
            .await
            .expect("timeline");
        if snap.status == AcpSessionStatus::Done && snap.queued_prompts.is_empty() {
            let texts: Vec<String> = snap
                .items
                .iter()
                .filter_map(|item| match item {
                    core_protocol::AcpTimelineItemRecord::Assistant { text, .. } => {
                        Some(text.clone())
                    }
                    _ => None,
                })
                .collect();
            if texts.iter().any(|t| t.contains("reply-FAST step-2")) {
                break;
            }
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for queued step-2 completion"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    let snap_after_queue = pool.get_session_timeline(&child_id).await.expect("snap");
    let user_sources: Vec<(String, Option<String>, Option<String>)> = snap_after_queue
        .items
        .iter()
        .filter_map(|item| match item {
            core_protocol::AcpTimelineItemRecord::User { text, source, .. } => Some((
                text.clone(),
                source.as_ref().map(|s| s.kind.clone()),
                source.as_ref().and_then(|s| s.label.clone()),
            )),
            _ => None,
        })
        .collect();
    assert_eq!(
        user_sources,
        vec![
            (
                "SHORT_HOLD step-1".into(),
                Some("acp_spawn".into()),
                Some("Coordinator".into())
            ),
            (
                "FAST step-2".into(),
                Some("acp_send".into()),
                Some("Coordinator".into())
            ),
        ]
    );

    // 5. Trigger a slow turn + queued step-4, wait until started, then cancel via acp_cancel
    let long_send = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_send",
                "arguments": {
                    "sessionId": child_id,
                    "prompt": "LONG_HOLD step-3",
                    "source": "scheduler"
                }
            }),
        })
        .await;
    assert!(long_send.error.is_none());
    assert_eq!(
        long_send.result.as_ref().unwrap()["structuredContent"]["queued"],
        false
    );

    let step4_queued = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_send",
                "arguments": {
                    "sessionId": child_id,
                    "prompt": "PENDING step-4"
                }
            }),
        })
        .await;
    assert_eq!(
        step4_queued.result.as_ref().unwrap()["structuredContent"]["queued"],
        true
    );

    let start_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        let snap = pool
            .get_session_timeline(&child_id)
            .await
            .expect("timeline");
        let started = snap.items.iter().any(|item| {
            matches!(item, core_protocol::AcpTimelineItemRecord::Thought { text, .. } if text.contains("LONG_STARTED"))
        });
        if started {
            break;
        }
        assert!(
            tokio::time::Instant::now() < start_deadline,
            "LONG_HOLD did not start"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let cancel_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(6)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_cancel",
                "arguments": { "sessionId": child_id }
            }),
        })
        .await;
    assert!(
        cancel_resp.error.is_none(),
        "acp_cancel error: {:?}",
        cancel_resp.error
    );
    let cancel_out = &cancel_resp.result.as_ref().unwrap()["structuredContent"];
    assert_eq!(cancel_out["ok"], true);
    assert_eq!(cancel_out["cancelled"], true);
    assert_eq!(cancel_out["status"], "idle");

    assert!(
        cancel_marker.exists(),
        "expected session/cancel delivered to mock agent"
    );
    assert_eq!(pool.active_running_session_count().await, 0);

    // History and pending queue are preserved intact after cancel
    let snap_final = pool
        .get_session_timeline(&child_id)
        .await
        .expect("final timeline");
    let assistant_replies: Vec<String> = snap_final
        .items
        .iter()
        .filter_map(|item| match item {
            core_protocol::AcpTimelineItemRecord::Assistant { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect();
    assert!(assistant_replies.iter().any(|t| t.contains("reply-short")));
    assert!(assistant_replies
        .iter()
        .any(|t| t.contains("reply-FAST step-2")));
    assert_eq!(snap_final.queued_prompts.len(), 1);
    assert_eq!(snap_final.queued_prompts[0].text, "PENDING step-4");

    let persisted_rows = bus
        .store()
        .list_acp_timeline_entries(&child_id)
        .expect("list persisted messages");
    assert!(
        persisted_rows.len() >= 4,
        "expected persisted message history"
    );

    let _ = pool.destroy_session(&child_id).await;
    let _ = pool.destroy_session(&parent_id).await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_pool_switches_models_gracefully_and_enforces_permission_modes() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    let dir = std::env::temp_dir().join("pulse-hub-e2e-model-perm");
    std::fs::create_dir_all(&dir).expect("mkdir");

    let now = EventBus::now_ms();
    store
        .upsert_acp_session(&AcpSessionCardRecord {
            session_id: "sess-rich".into(),
            engine: "claude".into(),
            title: "Claude · rich".into(),
            command: Some("node".into()),
            args: vec![],
            cwd: dir.to_string_lossy().to_string(),
            canvas_id: "default".into(),
            x: 100.0,
            y: 120.0,
            w: 440,
            h: 520,
            z_index: 1,
            pinned: false,
            visible: true,
            status: AcpSessionStatus::Idle,
            last_error: None,
            model: None,
            system_prompt: None,
            parent_session_id: None,
            model_id: None,
            available_models: vec![],
            model_switch_supported: true,
            thought_level: None,
            available_thought_levels: vec![],
            thought_level_switch_supported: false,
            permission_mode: AcpPermissionMode::Ask,
            remote_session_id: None,
            prompt_capabilities: None,
            timeline: vec![],
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived: false,
            archived_at: None,
            created_at: now,
            updated_at: now,
        })
        .expect("insert rich");

    store
        .upsert_acp_session(&AcpSessionCardRecord {
            session_id: "sess-nomodel".into(),
            engine: "agy".into(),
            title: "Agy · fixed".into(),
            command: Some("node".into()),
            args: vec![],
            cwd: dir.to_string_lossy().to_string(),
            canvas_id: "default".into(),
            x: 580.0,
            y: 120.0,
            w: 440,
            h: 520,
            z_index: 2,
            pinned: false,
            visible: true,
            status: AcpSessionStatus::Idle,
            last_error: None,
            model: Some("agy-default".into()),
            system_prompt: None,
            parent_session_id: None,
            model_id: Some("agy-default".into()),
            available_models: vec![],
            model_switch_supported: true,
            thought_level: None,
            available_thought_levels: vec![],
            thought_level_switch_supported: false,
            permission_mode: AcpPermissionMode::Ask,
            remote_session_id: None,
            prompt_capabilities: None,
            timeline: vec![],
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived: false,
            archived_at: None,
            created_at: now,
            updated_at: now,
        })
        .expect("insert fixed");

    let rich_agent_js = r#"
const readline = require('readline');
let modelId = 'claude-sonnet-4-5';
let modeId = 'default';
let pendingPerm = null;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    if (pendingPerm && msg.id === pendingPerm.rpcId) {
      const cb = pendingPerm.resolve;
      pendingPerm = null;
      cb(msg.result);
    }
    return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'remote-rich-1',
        models: {
          currentModelId: modelId,
          availableModels: [
            { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
            { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' }
          ]
        },
        modes: {
          currentModeId: modeId,
          availableModes: [
            { id: 'default', name: 'Ask' },
            { id: 'acceptEdits', name: 'Auto edits' },
            { id: 'plan', name: 'Plan' }
          ]
        }
      }
    }) + '\n');
  } else if (method === 'session/set_model') {
    modelId = params.modelId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
  } else if (method === 'session/set_mode') {
    modeId = params.modeId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text;
    const isMutating = promptText.includes('MUTATE');
    const rpcId = isMutating ? 501 : 502;
    const req = isMutating
      ? { toolCall: { title: 'Edit main.rs', kind: 'edit' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }] }
      : { toolCall: { title: 'Read main.rs', kind: 'read' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }] };
    new Promise((resolve) => {
      pendingPerm = { rpcId, resolve };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'session/request_permission', params: req }) + '\n');
    }).then((permRes) => {
      const outcome = permRes && permRes.outcome && permRes.outcome.optionId ? permRes.outcome.optionId : (permRes && permRes.outcome ? permRes.outcome.outcome : 'none');
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'remote-rich-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `model=${modelId};mode=${modeId};perm=${outcome}` } } }
      }) + '\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
    });
  }
});
"#;

    let unsupported_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-fixed-1' } }) + '\n');
  } else if (method === 'session/set_model' || method === 'session/set_mode') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }) + '\n');
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    let rich_info = pool
        .connect_session(AcpSessionSpec {
            session_id: "sess-rich".into(),
            engine: "claude".into(),
            title: "Claude · rich".into(),
            command: Some("node".into()),
            args: vec!["-e".into(), rich_agent_js.into()],
            cwd: dir.to_string_lossy().to_string(),
            interactive_permissions: true,
            ..AcpSessionSpec::default()
        })
        .await
        .expect("connect rich");
    assert_eq!(rich_info.model_id.as_deref(), Some("claude-sonnet-4-5"));
    assert_eq!(rich_info.available_models.len(), 2);
    assert_eq!(rich_info.model_switch_supported, Some(true));

    let set_res = pool
        .set_session_model("sess-rich", "claude-opus-4-1")
        .await
        .expect("set model");
    assert!(set_res.supported);
    assert!(set_res.applied_live);
    assert_eq!(set_res.current_model_id.as_deref(), Some("claude-opus-4-1"));

    // Read-only mode: engine receives session/set_mode("plan"), Read is allowed, Edit is rejected
    pool.set_session_permission_mode("sess-rich", AcpPermissionMode::ReadOnly)
        .await
        .expect("set readonly");
    pool.prompt_session("sess-rich", "MUTATE file")
        .await
        .expect("prompt mutate readonly");
    let rec_after_mut = store
        .get_acp_session("sess-rich")
        .expect("get")
        .expect("some");
    assert!(rec_after_mut.timeline.iter().any(|t| matches!(
        t,
        AcpTimelineItem::Assistant { text, .. }
            if text.contains("model=claude-opus-4-1;mode=plan;perm=reject_once")
    )));

    pool.prompt_session("sess-rich", "READ file")
        .await
        .expect("prompt read readonly");
    let rec_after_read = store
        .get_acp_session("sess-rich")
        .expect("get")
        .expect("some");
    assert!(rec_after_read.timeline.iter().any(|t| matches!(
        t,
        AcpTimelineItem::Assistant { text, .. }
            if text.contains("model=claude-opus-4-1;mode=plan;perm=allow_once")
    )));

    // Auto-session mode: engine receives session/set_mode("acceptEdits") and auto-allows edits
    pool.set_session_permission_mode("sess-rich", AcpPermissionMode::AutoSession)
        .await
        .expect("set auto");
    pool.prompt_session("sess-rich", "MUTATE auto")
        .await
        .expect("prompt auto");
    let rec_after_auto = store
        .get_acp_session("sess-rich")
        .expect("get")
        .expect("some");
    assert!(rec_after_auto.timeline.iter().any(|t| matches!(
        t,
        AcpTimelineItem::Assistant { text, .. }
            if text.contains("model=claude-opus-4-1;mode=acceptEdits;perm=allow_once")
    )));

    // Graceful degradation when engine returns -32601 on session/set_model
    pool.connect_session(AcpSessionSpec {
        session_id: "sess-nomodel".into(),
        engine: "agy".into(),
        title: "Agy · fixed".into(),
        command: Some("node".into()),
        args: vec!["-e".into(), unsupported_agent_js.into()],
        cwd: dir.to_string_lossy().to_string(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    })
    .await
    .expect("connect nomodel");

    let nomodel_res = pool
        .set_session_model("sess-nomodel", "other-model")
        .await
        .expect("graceful set model");
    assert!(!nomodel_res.supported);
    assert!(!nomodel_res.applied_live);
    let st = pool.session_status("sess-nomodel").await.expect("status");
    assert_ne!(st.status, AcpSessionStatus::Error);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_acp_pool_archive_and_restore_via_load_and_context_fallback() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    let dir = std::env::temp_dir().join("pulse-hub-e2e-archive-restore");
    std::fs::create_dir_all(&dir).expect("mkdir");

    let load_capable_js = r#"
const readline = require('readline');
let resumedViaLoad = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-load-777' } }) + '\n');
  } else if (method === 'session/load') {
    resumedViaLoad = params.sessionId === 'remote-load-777';
    // Real ACP load replays old chunks; client must suppress duplicates!
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REPLAYED_OLD_CHUNK' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: params.sessionId } }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'remote-load-777', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `loaded=${resumedViaLoad}|prompt=${promptText}` } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let ctx_only_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-fresh-888' } }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'remote-fresh-888', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `received=${promptText}` } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    store
        .create_canvas("canvas-work", "Work")
        .expect("create canvas");
    let now = EventBus::now_ms();
    for (sid, x, script) in [
        ("sess-load", 90.0, load_capable_js),
        ("sess-ctx", 560.0, ctx_only_js),
    ] {
        store
            .upsert_acp_session(&AcpSessionCardRecord {
                session_id: sid.into(),
                engine: "codex".into(),
                title: format!("Codex · {sid}"),
                command: Some("node".into()),
                args: vec!["-e".into(), script.into()],
                cwd: dir.to_string_lossy().to_string(),
                canvas_id: "canvas-work".into(),
                x,
                y: 220.0,
                w: 440,
                h: 520,
                z_index: 3,
                pinned: false,
                visible: true,
                status: AcpSessionStatus::Idle,
                last_error: None,
                model: None,
                system_prompt: None,
                parent_session_id: None,
                model_id: None,
                available_models: vec![],
                model_switch_supported: true,
                thought_level: None,
                available_thought_levels: vec![],
                thought_level_switch_supported: false,
                permission_mode: AcpPermissionMode::Ask,
                prompt_capabilities: None,
                remote_session_id: None,
                timeline: vec![],
                total_timeline_count: None,
                has_more_history: None,
                oldest_timeline_seq: None,
                archived: false,
                archived_at: None,
                created_at: now,
                updated_at: now,
            })
            .expect("insert");
    }

    let pool = Arc::new(AcpSessionPool::new(
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    pool.register_session(AcpSessionSpec {
        session_id: "sess-load".into(),
        engine: "codex".into(),
        title: "Codex · sess-load".into(),
        command: Some("node".into()),
        args: vec!["-e".into(), load_capable_js.into()],
        cwd: dir.to_string_lossy().to_string(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    })
    .await;

    pool.register_session(AcpSessionSpec {
        session_id: "sess-ctx".into(),
        engine: "codex".into(),
        title: "Codex · sess-ctx".into(),
        command: Some("node".into()),
        args: vec!["-e".into(), ctx_only_js.into()],
        cwd: dir.to_string_lossy().to_string(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    })
    .await;

    pool.prompt_session("sess-load", "Turn 1 on load")
        .await
        .expect("turn 1 load");
    pool.prompt_session("sess-ctx", "Remember secret=42")
        .await
        .expect("turn 1 ctx");

    // Archive both
    let arch_load = pool
        .archive_session("sess-load", None)
        .await
        .expect("arch load")
        .expect("some arch load");
    let arch_ctx = pool
        .archive_session("sess-ctx", None)
        .await
        .expect("arch ctx")
        .expect("some arch ctx");
    assert!(!arch_load.visible);
    assert!(arch_load.archived_at.is_some());
    assert_eq!(arch_load.canvas_id, "canvas-work");
    assert_eq!(arch_load.x, 90.0);
    assert_eq!(
        arch_load.remote_session_id.as_deref(),
        Some("remote-load-777")
    );
    assert!(!arch_ctx.visible);
    assert!(arch_ctx.archived_at.is_some());

    // Restore both
    let rest_load = pool
        .restore_session("sess-load", None)
        .await
        .expect("rest load")
        .expect("some rest load");
    let rest_ctx = pool
        .restore_session("sess-ctx", None)
        .await
        .expect("rest ctx")
        .expect("some rest ctx");
    assert!(rest_load.visible);
    assert!(rest_load.archived_at.is_none());
    assert_eq!(rest_load.canvas_id, "canvas-work");
    assert_eq!(rest_load.x, 90.0);
    assert!(rest_ctx.visible);

    // Follow-up prompts after restore
    pool.prompt_session("sess-load", "Turn 2 after restore")
        .await
        .expect("turn 2 load");
    let rec_load = store
        .get_acp_session("sess-load")
        .expect("get")
        .expect("some");
    let full_load_text: String = rec_load
        .timeline
        .iter()
        .filter_map(|t| match t {
            AcpTimelineItem::User { text, .. } | AcpTimelineItem::Assistant { text, .. } => {
                Some(text.as_str())
            }
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(full_load_text.contains("loaded=true|prompt=Turn 2 after restore"));
    assert!(!full_load_text.contains("REPLAYED_OLD_CHUNK"));

    pool.prompt_session("sess-ctx", "What was the secret?")
        .await
        .expect("turn 2 ctx");
    let rec_ctx = store
        .get_acp_session("sess-ctx")
        .expect("get")
        .expect("some");
    let full_ctx_text: String = rec_ctx
        .timeline
        .iter()
        .filter_map(|t| match t {
            AcpTimelineItem::User { text, .. } | AcpTimelineItem::Assistant { text, .. } => {
                Some(text.as_str())
            }
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(full_ctx_text.contains("[Resumed session context from earlier messages]"));
    assert!(full_ctx_text.contains("Remember secret=42"));
    assert!(full_ctx_text.contains("What was the secret?"));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_cross_canvas_acp_pool_populates_mcp_acp_list_and_acp_read() {
    use widget_pkg::{AcpSessionCardRecord, DesktopSettings, DEFAULT_CANVAS_ID};

    let store = StateStore::open_in_memory().expect("store");
    store
        .create_canvas("canvas-b", "Backend")
        .expect("create canvas-b");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "canvas-b".into(),
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("settings");

    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);

    let token = "e2e-acp-mcp-tok".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind");
    let mcp = McpServer::new(
        bus.clone(),
        std::env::temp_dir().join("pulse-hub-e2e-acp-mcp-exports"),
        token.clone(),
    );
    let app = build_mcp_router(mcp);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-cross-canvas-acp-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&tmp_root);
    let dir_a = tmp_root.join("alpha");
    let dir_b = tmp_root.join("beta");
    let dir_c = tmp_root.join("gamma");
    std::fs::create_dir_all(&dir_a).expect("dir_a");
    std::fs::create_dir_all(&dir_b).expect("dir_b");
    std::fs::create_dir_all(&dir_c).expect("dir_c");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let mcpUrl = '';
let mcpAuth = '';
let sessionId = 'remote-default';

async function callMcp(name, args) {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': mcpAuth },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now() + Math.floor(Math.random() * 1000),
      method: 'tools/call',
      params: { name, arguments: args }
    })
  });
  return res.json();
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    const cwd = (msg.params && msg.params.cwd) || '';
    const servers = (msg.params && msg.params.mcpServers) || [];
    mcpUrl = servers[0]?.url || '';
    mcpAuth = servers[0]?.headers?.[0]?.value || '';
    const isAlpha = cwd.endsWith('alpha');
    const isBeta = cwd.endsWith('beta');
    sessionId = isAlpha ? 'remote-claude-alpha' : isBeta ? 'remote-codex-beta' : 'remote-agy-gamma';
    const model = isAlpha ? 'claude-sonnet-4' : isBeta ? 'gpt-5-codex' : 'gemini-2.5-pro';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId, model }
    }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const promptText = msg.params?.prompt?.[0]?.text || '';
    if (promptText.includes('PEER_AWARE_AUDIT')) {
      const listRpc = await callMcp('acp_list', { excludeSessionId: 'card-agy-c' });
      const listData = listRpc.result.structuredContent;
      const firstId = listData.sessions[0].sessionId;
      const readCompactRpc = await callMcp('acp_read', { sessionId: firstId, includeToolCalls: false });
      const readFullRpc = await callMcp('acp_read', { sessionId: firstId, includeToolCalls: true });
      const summary = JSON.stringify({
        activeCanvasId: listData.activeCanvasId,
        orderedIds: listData.sessions.map(s => ({ id: s.sessionId, cur: s.isCurrentCanvas, model: s.model, prompt: s.lastUserPrompt })),
        compactHasInput: readCompactRpc.result.structuredContent.messages.some(m => m.input !== undefined),
        fullHasInput: readFullRpc.result.structuredContent.messages.some(m => m.input && m.input.file === 'src/auth.rs'),
      });
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } }
      }) + '\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      return;
    }

    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-inspect-1',
          title: 'Read auth module',
          kind: 'read',
          status: 'running',
          rawInput: { file: 'src/auth.rs' },
          locations: [{ path: 'src/auth.rs' }]
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-inspect-1',
          status: 'completed',
          rawOutput: { lines: 42 }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reviewed ' + sessionId } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let cards = [
        (
            "card-claude-a",
            "canvas-b",
            "Claude · Backend",
            "claude",
            &dir_a,
        ),
        (
            "card-codex-b",
            DEFAULT_CANVAS_ID,
            "Codex · Default",
            "codex",
            &dir_b,
        ),
        ("card-agy-c", "canvas-b", "AGY · Coordinator", "agy", &dir_c),
    ];
    for (sid, cid, title, engine, dir) in cards {
        store
            .upsert_acp_session(&AcpSessionCardRecord {
                session_id: sid.into(),
                canvas_id: cid.into(),
                title: title.into(),
                engine: engine.into(),
                command: Some("node".into()),
                args: vec!["-e".into(), mock_agent_js.into()],
                cwd: dir.to_string_lossy().to_string(),
                remote_session_id: None,
                model: None,
                system_prompt: None,
                parent_session_id: None,
                model_id: None,
                available_models: vec![],
                model_switch_supported: true,
                thought_level: None,
                available_thought_levels: vec![],
                thought_level_switch_supported: false,
                permission_mode: AcpPermissionMode::Ask,
                prompt_capabilities: None,
                timeline: vec![],
                total_timeline_count: None,
                has_more_history: None,
                oldest_timeline_seq: None,
                archived_at: None,
                archived: false,
                x: 0.0,
                y: 0.0,
                w: 400,
                h: 320,
                visible: true,
                z_index: 1,
                pinned: false,
                status: AcpSessionStatus::Idle,
                last_error: None,
                created_at: 1000,
                updated_at: 1000,
            })
            .expect("upsert card");
    }

    let mcp_url = format!("http://{addr}/mcp");
    let pool = Arc::new(AcpSessionPool::new(bus.clone(), mcp_url, token));
    pool.hydrate_from_store().await;

    // Prompt card-claude-a first (canvas-b), then wait a moment and prompt card-codex-b (default, newer updatedAt)
    pool.prompt_session_with_display(
        "card-claude-a",
        "[Pulse Hub ACP Session]\nactiveCanvasId: canvas-b\nUser request:\nAudit auth.rs",
        Some("Audit auth.rs"),
    )
    .await
    .expect("prompt claude");
    tokio::time::sleep(Duration::from_millis(25)).await;
    pool.prompt_session("card-codex-b", "Inspect default canvas")
        .await
        .expect("prompt codex");

    // Subscribe to pool events so we read the exact JSON reply streamed by card-agy-c
    let mut rx = pool.subscribe();
    let pool_clone = Arc::clone(&pool);
    let agy_handle = tokio::spawn(async move {
        pool_clone
            .prompt_session("card-agy-c", "Run PEER_AWARE_AUDIT across engines")
            .await
    });

    let mut agy_reply = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline {
        match timeout(Duration::from_secs(2), rx.recv()).await {
            Ok(Ok(ev)) if ev.session_id == "card-agy-c" => match ev.event {
                AcpEvent::TextChunk { text } => agy_reply.push_str(&text),
                AcpEvent::TurnFinished { .. } => break,
                _ => {}
            },
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }
    agy_handle
        .await
        .expect("join")
        .expect("agy prompt succeeded");

    let parsed: Value = serde_json::from_str(&agy_reply).expect("valid JSON summary from AGY");
    assert_eq!(parsed["activeCanvasId"], "canvas-b");
    let ordered = parsed["orderedIds"].as_array().expect("orderedIds");
    assert_eq!(ordered.len(), 2);
    // card-claude-a is on active canvas-b -> pinned BEFORE card-codex-b even though codex ran later!
    assert_eq!(ordered[0]["id"], "card-claude-a");
    assert_eq!(ordered[0]["cur"], true);
    assert_eq!(ordered[0]["model"], "claude-sonnet-4");
    assert_eq!(ordered[0]["prompt"], "Audit auth.rs");
    assert_eq!(ordered[1]["id"], "card-codex-b");
    assert_eq!(ordered[1]["cur"], false);
    assert_eq!(ordered[1]["model"], "gpt-5-codex");
    assert_eq!(parsed["compactHasInput"], false);
    assert_eq!(parsed["fullHasInput"], true);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_rule_event_routes_to_target_acp_session_with_dedup_pause_and_archived_guard() {
    use core_bus::{
        EventBus, MemorySecretResolver, NetworkProxy, StateStore, HUB_NOTIFICATION_ROUTED_TOPIC,
    };
    use core_protocol::{AcpEvent, AcpSessionPool, AcpSessionSpec};
    use serde_json::json;
    use std::sync::Arc;
    use tokio::time::{timeout, Duration};
    use widget_pkg::{
        AcpPermissionMode, AcpRouteStatus, AcpSessionCardRecord, AcpSessionStatus,
        ConditionMatchMode, ConditionOperator, NotificationActions, NotificationCondition,
        NotificationRule, NotificationSettings, RouteToAcpSessionAction, DEFAULT_CANVAS_ID,
    };

    let tmp_root =
        std::env::temp_dir().join(format!("pulse-hub-rule-acp-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_root);
    std::fs::create_dir_all(&tmp_root).expect("tmp root");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: false } }
    }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { sessionId: 'mock-acp-95' }
    }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'mock-acp-95',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Handled: ' + text } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' }
    }) + '\n');
  }
});
"#;

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let pool = Arc::new(AcpSessionPool::new(
        bus.clone(),
        "http://127.0.0.1:0/mcp".into(),
        "tok".into(),
    ));
    bus.set_acp_route_deliverer(pool.clone());

    let cwd_str = tmp_root.to_string_lossy().to_string();
    let live_card = AcpSessionCardRecord {
        session_id: "sess-route-live".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Ops Responder".into(),
        engine: "claude".into(),
        command: Some("node".into()),
        args: vec!["-e".into(), mock_agent_js.into()],
        cwd: cwd_str.clone(),
        x: 120.0,
        y: 120.0,
        w: 440,
        h: 360,
        visible: true,
        z_index: 1,
        status: AcpSessionStatus::Idle,
        last_error: None,
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived: false,
        archived_at: None,
        pinned: false,
        created_at: 1000,
        updated_at: 1000,
    };
    store
        .upsert_acp_session(&live_card)
        .expect("save live card");
    pool.register_session(AcpSessionSpec {
        session_id: live_card.session_id.clone(),
        engine: live_card.engine.clone(),
        title: live_card.title.clone(),
        command: live_card.command.clone(),
        args: live_card.args.clone(),
        cwd: cwd_str.clone(),
        interactive_permissions: true,
        ..AcpSessionSpec::default()
    })
    .await;

    let archived_card = AcpSessionCardRecord {
        session_id: "sess-route-archived".into(),
        title: "Archived Card".into(),
        visible: false,
        archived: true,
        archived_at: Some(1500),
        ..live_card.clone()
    };
    store
        .upsert_acp_session(&archived_card)
        .expect("save archived card");

    let mut bus_rx = bus.subscribe();
    let mut acp_rx = pool.subscribe();
    let mut routing_rx = bus.notifications().subscribe_routing_updates();

    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Auto Triage".into(),
            enabled: true,
            topic: "ops.error".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "level".into(),
                op: ConditionOperator::Eq,
                value: Some(json!("critical")),
            }],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: Some("{{fingerprint}}".into()),
            dedup_ttl_sec: 300,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "sess-route-live".into(),
                    prompt_template: "Diagnose {{fingerprint}} in {{component}}".into(),
                }),
                ..Default::default()
            },
            source_widget_id: Some("com.example.sentry-like".into()),
            created_at: 0,
            updated_at: 0,
        })
        .expect("save live rule");

    bus.publish(
        "ops.error",
        json!({ "level": "critical", "fingerprint": "FP-101", "component": "payments" }),
        "widget:com.example.sentry-like",
    );

    let mut saw_user_prompt = false;
    let mut saw_handled_chunk = false;
    timeout(Duration::from_secs(5), async {
        while !saw_user_prompt || !saw_handled_chunk {
            if let Ok(ev) = acp_rx.recv().await {
                if ev.session_id != "sess-route-live" {
                    continue;
                }
                match ev.event {
                    AcpEvent::UserPrompt {
                        text, source_label, ..
                    } if text == "Diagnose FP-101 in payments"
                        && source_label.as_deref() == Some("Auto Triage") =>
                    {
                        saw_user_prompt = true;
                    }
                    AcpEvent::TextChunk { text }
                        if text.starts_with("Handled:")
                            && text.contains("Diagnose FP-101 in payments") =>
                    {
                        saw_handled_chunk = true;
                    }
                    _ => {}
                }
            }
        }
    })
    .await
    .expect("live ACP turn timeout");

    let routed_evt = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("routed bus event timeout");
    assert_eq!(
        routed_evt
            .payload
            .get("targetSessionId")
            .and_then(|v| v.as_str()),
        Some("sess-route-live")
    );

    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Route To Archived".into(),
            enabled: true,
            topic: "ops.archived".into(),
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "sess-route-archived".into(),
                    prompt_template: "Never arrives".into(),
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save archived rule");

    bus.publish("ops.archived", json!({}), "push:http");
    let archived_fail = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(entry) = routing_rx.recv().await {
                if entry.target_session_id == "sess-route-archived"
                    && entry.status == AcpRouteStatus::Failed
                {
                    return entry;
                }
            }
        }
    })
    .await
    .expect("archived failure entry");
    assert!(archived_fail
        .error_message
        .as_deref()
        .unwrap_or_default()
        .contains("archived"));

    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: true,
            ..NotificationSettings::default()
        })
        .expect("pause routing");
    let before_count = bus
        .notifications()
        .list_acp_routing_history(50)
        .expect("history before")
        .len();
    bus.publish(
        "ops.error",
        json!({ "level": "critical", "fingerprint": "FP-999", "component": "auth" }),
        "push:http",
    );
    tokio::time::sleep(Duration::from_millis(120)).await;
    let after_count = bus
        .notifications()
        .list_acp_routing_history(50)
        .expect("history after")
        .len();
    assert_eq!(after_count, before_count);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_spawn_system_prompt_persists_injects_first_turn_and_reapplies_on_reset_and_reopen()
{
    use core_protocol::JsonRpcRequest;
    use widget_pkg::DesktopSettings;

    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-sys-prompt-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time")
            .as_nanos()
    ));
    std::fs::create_dir_all(&tmp_root).expect("mkdir");
    let cwd = tmp_root.to_string_lossy().to_string();
    let db_path = tmp_root.join("state.sqlite");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: false } }
    }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId: 'remote-sys-' + process.pid }
    }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'WIRE>>' + text + '<<WIRE' }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let wait_for_reply_containing = |pool: &AcpSessionPool, sid: String, needle: &'static str| {
        let pool = pool.clone();
        async move {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            loop {
                let snap = pool.get_session_timeline(&sid).await.expect("timeline");
                if snap.status == AcpSessionStatus::Done {
                    let assistants: Vec<String> = snap
                        .items
                        .iter()
                        .filter_map(|item| match item {
                            core_protocol::AcpTimelineItemRecord::Assistant { text, .. } => {
                                Some(text.clone())
                            }
                            _ => None,
                        })
                        .collect();
                    if let Some(found) = assistants.into_iter().rfind(|t| t.contains(needle)) {
                        return found;
                    }
                }
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "timed out waiting for assistant reply containing '{needle}'"
                );
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
    };

    let store = StateStore::open_file(&db_path).expect("open sqlite");
    store
        .create_canvas("canvas-ops", "Ops Patrol")
        .expect("create canvas");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "canvas-ops".into(),
                ..DesktopSettings::default()
            },
            100,
        )
        .expect("settings");

    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let pool = Arc::new(AcpSessionPool::new(
        bus.clone(),
        String::new(),
        "tok-sys".into(),
    ));
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), mock_agent_js.into()]);
    let mcp = McpServer::new(bus.clone(), tmp_root.join("exports"), "tok-sys".into())
        .with_acp_pool(pool.clone());

    // 1. acp_spawn with systemPrompt + initialPrompt injects <=3-line default context + systemPrompt on Turn 1
    let spawn_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "canvasId": "canvas-ops",
                    "title": "CI Watcher",
                    "engine": "claude",
                    "cwd": cwd,
                    "systemPrompt": "Role: Release Guard.\nAlways verify CI logs before approving.",
                    "initialPrompt": "Check CI status"
                }
            }),
        })
        .await;
    assert!(
        spawn_resp.error.is_none(),
        "spawn err: {:?}",
        spawn_resp.error
    );
    let sid = spawn_resp.result.as_ref().unwrap()["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    let turn1_wire = wait_for_reply_containing(&pool, sid.clone(), "Check CI status").await;
    assert!(turn1_wire.contains("[Pulse Hub Context]"));
    assert!(turn1_wire.contains(&format!(
        "canvasId: canvas-ops | activeCanvasId: canvas-ops | sessionId: {sid}"
    )));
    for tool in [
        "acp_list",
        "acp_read",
        "acp_spawn",
        "acp_send",
        "canvas_context",
        "ui_ask",
    ] {
        assert!(
            turn1_wire.contains(tool),
            "missing MCP tool {tool} in Turn 1 wire"
        );
    }
    assert!(turn1_wire.contains(
        "[System Prompt]\nRole: Release Guard.\nAlways verify CI logs before approving."
    ));
    assert!(turn1_wire.contains("User request: Check CI status"));
    let ctx_block = turn1_wire
        .split("WIRE>>")
        .nth(1)
        .unwrap()
        .split("\n\n[System Prompt]")
        .next()
        .unwrap();
    assert!(
        ctx_block.lines().count() <= 3,
        "default context block must be <= 3 lines, got:\n{ctx_block}"
    );

    // acp_read strips injected system & context prefixes cleanly
    let read_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({ "name": "acp_read", "arguments": { "sessionId": sid } }),
        })
        .await;
    let read_msgs = read_resp.result.as_ref().unwrap()["structuredContent"]["messages"]
        .as_array()
        .unwrap();
    assert_eq!(read_msgs[0]["kind"], "user");
    assert_eq!(read_msgs[0]["text"], "Check CI status");

    // 2. Turn 2 on live process sends user prompt without repeating systemPrompt or context header
    mcp.handle_rpc(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(3)),
        method: "tools/call".into(),
        params: json!({
            "name": "acp_send",
            "arguments": { "sessionId": sid, "prompt": "Follow up build" }
        }),
    })
    .await;
    let turn2_wire = wait_for_reply_containing(&pool, sid.clone(), "Follow up build").await;
    assert_eq!(turn2_wire, "WIRE>>Follow up build<<WIRE");

    // 3. Reset session clears timeline while preserving persisted systemPrompt; next prompt re-injects both
    pool.reset_session(&sid).await.expect("reset session");
    let saved_after_reset = store
        .get_acp_session(&sid)
        .expect("get after reset")
        .expect("exists");
    assert_eq!(
        saved_after_reset.system_prompt.as_deref(),
        Some("Role: Release Guard.\nAlways verify CI logs before approving.")
    );
    assert!(saved_after_reset.timeline.is_empty());

    mcp.handle_rpc(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(4)),
        method: "tools/call".into(),
        params: json!({
            "name": "acp_send",
            "arguments": { "sessionId": sid, "prompt": "Fresh round task" }
        }),
    })
    .await;
    let reset_turn_wire = wait_for_reply_containing(&pool, sid.clone(), "Fresh round task").await;
    assert!(reset_turn_wire.contains("[Pulse Hub Context]"));
    assert!(reset_turn_wire.contains(
        "[System Prompt]\nRole: Release Guard.\nAlways verify CI logs before approving."
    ));
    assert!(reset_turn_wire.contains("User request: Fresh round task"));

    // 4. Archive + reopen via fresh SQLite StateStore & hydrated pool preserves systemPrompt and re-injects on reopen
    pool.archive_session(&sid, None).await.expect("archive");
    pool.shutdown_all().await;
    drop(pool);
    drop(mcp);
    drop(bus);
    drop(store);

    let reopened_store = StateStore::open_file(&db_path).expect("reopen sqlite");
    let reopened_proxy =
        NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let reopened_bus = EventBus::new(reopened_store.clone(), reopened_proxy);
    let reopened_pool = Arc::new(AcpSessionPool::new(
        reopened_bus.clone(),
        String::new(),
        "tok-sys".into(),
    ));
    reopened_pool.set_engine_command_override(
        "claude",
        "node",
        vec!["-e".into(), mock_agent_js.into()],
    );
    reopened_pool.hydrate_from_store().await;
    let restored = reopened_pool
        .restore_session(&sid, None)
        .await
        .expect("restore")
        .expect("restored card");
    assert_eq!(
        restored.system_prompt.as_deref(),
        Some("Role: Release Guard.\nAlways verify CI logs before approving.")
    );

    reopened_pool
        .send_prompt(&sid, "After reopen turn", None)
        .await
        .expect("send after reopen");
    let reopen_wire =
        wait_for_reply_containing(&reopened_pool, sid.clone(), "After reopen turn").await;
    assert!(reopen_wire.contains("[Pulse Hub Context]"));
    assert!(reopen_wire.contains(
        "[System Prompt]\nRole: Release Guard.\nAlways verify CI logs before approving."
    ));
    assert!(reopen_wire.contains("[Resumed session context from earlier messages]"));
    assert!(reopen_wire.contains("Fresh round task"));
    assert!(reopen_wire.contains("After reopen turn"));

    // 5. Manually created card (no systemPrompt) with pre-wrapped frontend first-turn prompt avoids double-injection and keeps timeline clean
    reopened_pool
        .register_session_in_canvas(
            AcpSessionSpec {
                session_id: "manual-card-1".into(),
                canvas_id: "canvas-ops".into(),
                engine: "claude".into(),
                title: "Manual Card".into(),
                command: Some("node".into()),
                args: vec!["-e".into(), mock_agent_js.into()],
                cwd: cwd.clone(),
                interactive_permissions: true,
                ..AcpSessionSpec::default()
            },
            Some("canvas-ops"),
        )
        .await;
    let fe_wrapped = "[Pulse Hub Context]\ncanvasId: canvas-ops | activeCanvasId: canvas-ops | sessionId: manual-card-1\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\nUser request: Inspect manually";
    reopened_pool
        .send_prompt_with_display("manual-card-1", fe_wrapped, Some("Inspect manually"), None)
        .await
        .expect("manual turn 1");
    let manual_wire =
        wait_for_reply_containing(&reopened_pool, "manual-card-1".into(), "Inspect manually").await;
    assert_eq!(manual_wire.matches("[Pulse Hub Context]").count(), 1);
    assert!(!manual_wire.contains("[System Prompt]"));
    assert!(manual_wire.contains("User request: Inspect manually"));
    let manual_snap = reopened_pool
        .get_session_timeline("manual-card-1")
        .await
        .expect("manual snap");
    assert!(matches!(
        &manual_snap.items[0],
        core_protocol::AcpTimelineItemRecord::User { text, .. } if text == "Inspect manually"
    ));

    reopened_pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_drawer_connect_applies_and_switches_permission_modes_including_back_to_ask() {
    use core_bus::{EventBus, MemorySecretResolver, NetworkProxy, StateStore};
    use core_protocol::{AcpSessionPool, AcpSessionSpec, AcpSpawnParams, ACP_DRAWER_SESSION_ID};
    use std::sync::Arc;
    use widget_pkg::{AcpPermissionMode, DefaultAcpPermissionMode, DesktopSettings};

    let tmp_root =
        std::env::temp_dir().join(format!("pulse-hub-test-drawer-perm-{}", EventBus::now_ms()));
    std::fs::create_dir_all(&tmp_root).expect("mkdir");
    let cwd = tmp_root.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let currentMode = 'ask';
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, capabilities: { loadSession: false } } });
  } else if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'remote-drawer-1',
        modes: {
          currentModeId: 'ask',
          availableModes: [
            { modeId: 'ask', name: 'Ask' },
            { modeId: 'acceptEdits', name: 'Auto' },
            { modeId: 'plan', name: 'Plan' }
          ]
        }
      }
    });
  } else if (msg.method === 'session/set_mode') {
    currentMode = msg.params?.modeId || 'ask';
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'remote-drawer-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'drawer_mode=' + currentMode } }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
"#;

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let pool = Arc::new(AcpSessionPool::new(
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    // 1. Connect drawer in AutoSession
    let info_auto = pool
        .connect_session_in_canvas(
            AcpSessionSpec {
                session_id: ACP_DRAWER_SESSION_ID.into(),
                canvas_id: "default".into(),
                engine: "claude".into(),
                title: "ACP Drawer".into(),
                command: Some("node".into()),
                args: vec!["-e".into(), mock_agent_js.into()],
                cwd: cwd.clone(),
                interactive_permissions: false,
                permission_mode: AcpPermissionMode::AutoSession,
                ..AcpSessionSpec::default()
            },
            Some("default"),
        )
        .await
        .expect("connect auto");
    assert_eq!(info_auto.permission_mode, AcpPermissionMode::AutoSession);

    // Live switch to Plan (ReadOnly)
    pool.set_session_permission_mode(ACP_DRAWER_SESSION_ID, AcpPermissionMode::ReadOnly)
        .await
        .expect("switch to readonly");
    let live_plan = bus
        .acp_state()
        .get_live_session(ACP_DRAWER_SESSION_ID)
        .expect("live drawer");
    assert_eq!(live_plan.permission_mode, AcpPermissionMode::ReadOnly);

    // 2. Disconnect & reconnect drawer back in Ask (must NOT stay stuck in AutoSession/ReadOnly)
    pool.disconnect_session(ACP_DRAWER_SESSION_ID)
        .await
        .expect("disconnect");
    let info_ask = pool
        .connect_session_in_canvas(
            AcpSessionSpec {
                session_id: ACP_DRAWER_SESSION_ID.into(),
                canvas_id: "default".into(),
                engine: "claude".into(),
                title: "ACP Drawer".into(),
                command: Some("node".into()),
                args: vec!["-e".into(), mock_agent_js.into()],
                cwd: cwd.clone(),
                interactive_permissions: true,
                permission_mode: AcpPermissionMode::Ask,
                ..AcpSessionSpec::default()
            },
            Some("default"),
        )
        .await
        .expect("reconnect ask");
    assert_eq!(info_ask.permission_mode, AcpPermissionMode::Ask);
    assert_eq!(
        bus.acp_state()
            .get_live_session(ACP_DRAWER_SESSION_ID)
            .expect("live after ask")
            .permission_mode,
        AcpPermissionMode::Ask
    );

    // 3. Direct AcpSessionPool::spawn_session_card with permission_mode: None inherits DesktopSettings.defaultAcpPermissionMode
    store
        .save_desktop_settings(
            &DesktopSettings {
                default_acp_permission_mode: DefaultAcpPermissionMode::Plan,
                ..DesktopSettings::default()
            },
            EventBus::now_ms(),
        )
        .expect("save settings");
    let spawned = pool
        .spawn_session_card(AcpSpawnParams {
            canvas_id: "default".into(),
            title: "Pool Inherited Plan".into(),
            engine: "claude".into(),
            cwd: cwd.clone(),
            initial_prompt: None,
            system_prompt: None,
            permission_mode: None,
            model: None,
            parent_session_id: None,
            parent_label: None,
        })
        .await
        .expect("spawn inherited");
    assert_eq!(
        store
            .get_acp_session(&spawned.session_id)
            .expect("get")
            .expect("some")
            .permission_mode,
        AcpPermissionMode::ReadOnly
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_auto_resume_filters_candidates_and_resumes_via_load_and_context_fallback() {
    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-auto-resume-1-{}",
        uuid::Uuid::new_v4()
    ));
    let cwd = tmp_root.join("repo");
    std::fs::create_dir_all(&cwd).expect("create repo cwd");
    let db_path = tmp_root.join("state.db");
    let cwd_str = cwd.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const supportsLoad = process.env.MOCK_SUPPORTS_LOAD === '1';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
let activeSession = 'fresh-rem';
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: supportsLoad },
        authMethods: []
      }
    });
  } else if (msg.method === 'session/load') {
    activeSession = msg.params?.sessionId || 'loaded-rem';
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: activeSession,
        modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] }
      }
    });
  } else if (msg.method === 'session/new') {
    activeSession = 'new-fallback-rem';
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: activeSession,
        modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] }
      }
    });
  } else if (msg.method === 'session/prompt') {
    const parts = msg.params?.prompt || [];
    const text = parts.map((p) => p.text || '').join('');
    const reply = (supportsLoad ? 'LOADED:' + activeSession : 'FALLBACK:' + activeSession) + '::' + text;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSession,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

    // Seed pre-restart SQLite state across all statuses and boundaries.
    {
        let store = StateStore::open_file(&db_path).expect("open store");
        store
            .save_desktop_settings(
                &widget_pkg::DesktopSettings {
                    active_canvas_id: "default".into(),
                    auto_resume_acp_sessions_on_restart: true,
                    max_concurrent_acp_sessions: 4,
                    ..widget_pkg::DesktopSettings::default()
                },
                100,
            )
            .expect("save settings");

        let make_rec =
            |id: &str,
             visible: bool,
             archived: bool,
             status: AcpSessionStatus,
             remote: Option<&str>,
             last_err: Option<&str>,
             timeline: Vec<AcpTimelineItem>| AcpSessionCardRecord {
                session_id: id.into(),
                canvas_id: "default".into(),
                title: format!("Card {id}"),
                engine: "codex".into(),
                cwd: cwd_str.clone(),
                command: Some("node".into()),
                args: vec![
                    "-e".into(),
                    format!(
                        "process.env.MOCK_SUPPORTS_LOAD='{}';\n{mock_agent_js}",
                        if remote.is_some() { "1" } else { "0" }
                    ),
                ],
                model: None,
                model_id: None,
                available_models: vec![],
                model_switch_supported: false,
                thought_level: None,
                available_thought_levels: vec![],
                thought_level_switch_supported: false,
                remote_session_id: remote.map(ToString::to_string),
                permission_mode: AcpPermissionMode::Ask,
                prompt_capabilities: None,
                status,
                last_error: last_err.map(ToString::to_string),
                x: 40.0,
                y: 40.0,
                w: 440,
                h: 520,
                pinned: false,
                visible,
                archived,
                total_timeline_count: None,
                has_more_history: None,
                oldest_timeline_seq: None,
                archived_at: archived.then_some(500),
                z_index: 1,
                parent_session_id: None,
                system_prompt: None,
                timeline,
                created_at: 100,
                updated_at: 500,
            };

        store
            .upsert_acp_session(&make_rec(
                "run-load",
                true,
                false,
                AcpSessionStatus::Running,
                Some("remote-prev-1"),
                None,
                vec![AcpTimelineItem::User {
                    id: "u1".into(),
                    text: "Implement feature Alpha".into(),
                    attachments: Vec::new(),
                    ts: 101,
                }],
            ))
            .expect("seed run-load");

        store
            .upsert_acp_session(&make_rec(
                "run-fallback",
                true,
                false,
                AcpSessionStatus::Running,
                None,
                None,
                vec![
                    AcpTimelineItem::User {
                        id: "u2".into(),
                        text: "Refactor authentication flow".into(),
                        attachments: Vec::new(),
                        ts: 201,
                    },
                    AcpTimelineItem::Assistant {
                        id: "a2".into(),
                        text: "Split middleware into guard.ts".into(),
                        ts: 202,
                    },
                ],
            ))
            .expect("seed run-fallback");

        store
            .upsert_acp_session(&make_rec(
                "wait-perm",
                true,
                false,
                AcpSessionStatus::Waiting,
                Some("rem-wait"),
                None,
                vec![],
            ))
            .expect("seed wait-perm");
        store
            .upsert_acp_session(&make_rec(
                "done-1",
                true,
                false,
                AcpSessionStatus::Done,
                None,
                None,
                vec![],
            ))
            .expect("seed done-1");
        store
            .upsert_acp_session(&make_rec(
                "idle-1",
                true,
                false,
                AcpSessionStatus::Idle,
                None,
                None,
                vec![],
            ))
            .expect("seed idle-1");
        store
            .upsert_acp_session(&make_rec(
                "err-1",
                true,
                false,
                AcpSessionStatus::Error,
                None,
                Some("previous failure"),
                vec![],
            ))
            .expect("seed err-1");
        store
            .upsert_acp_session(&make_rec(
                "hidden-run",
                false,
                false,
                AcpSessionStatus::Running,
                None,
                None,
                vec![],
            ))
            .expect("seed hidden-run");
        store
            .upsert_acp_session(&make_rec(
                "archived-run",
                false,
                true,
                AcpSessionStatus::Running,
                None,
                None,
                vec![],
            ))
            .expect("seed archived-run");
        store
            .upsert_acp_session(&make_rec(
                ACP_DRAWER_SESSION_ID,
                true,
                false,
                AcpSessionStatus::Running,
                None,
                None,
                vec![],
            ))
            .expect("seed drawer");
    }

    // Reopen fresh store + bus + pool ("after restart").
    let store = StateStore::open_file(&db_path).expect("reopen store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let mut bus_rx = bus.subscribe();
    let pool = AcpSessionPool::new(
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    );

    pool.hydrate_from_store().await;

    let candidates = pool.pending_auto_resume_candidates().await;
    let candidate_ids: Vec<&str> = candidates.iter().map(|c| c.session_id.as_str()).collect();
    assert_eq!(candidates.len(), 2, "unexpected candidates: {candidates:?}");
    assert!(candidate_ids.contains(&"run-load"));
    assert!(candidate_ids.contains(&"run-fallback"));

    // Waiting and drawer were reset to Idle, Error stayed Error.
    assert_eq!(
        store.get_acp_session("wait-perm").unwrap().unwrap().status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store
            .get_acp_session(ACP_DRAWER_SESSION_ID)
            .unwrap()
            .unwrap()
            .status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store.get_acp_session("err-1").unwrap().unwrap().status,
        AcpSessionStatus::Error
    );

    let resumed = pool.resume_interrupted_sessions().await;
    assert_eq!(resumed, 2);

    // Notice drained once.
    let notice = pool.take_auto_resume_notice().expect("notice expected");
    assert_eq!(notice.count, 2);
    assert!(notice.session_ids.contains(&"run-load".to_string()));
    assert!(notice.session_ids.contains(&"run-fallback".to_string()));
    assert!(pool.take_auto_resume_notice().is_none());

    // Wait for both sessions to finish Done.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    loop {
        let s1 = store.get_acp_session("run-load").unwrap().unwrap().status;
        let s2 = store
            .get_acp_session("run-fallback")
            .unwrap()
            .unwrap()
            .status;
        if s1 == AcpSessionStatus::Done && s2 == AcpSessionStatus::Done {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for auto-resumed sessions: run-load={s1:?}, run-fallback={s2:?}"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    // Verify loadSession was used without injecting redundant prior history for run-load.
    let load_snap = pool
        .get_session_timeline("run-load")
        .await
        .expect("run-load snap");
    let load_user = load_snap
        .items
        .iter()
        .rev()
        .find(|item| matches!(item, core_protocol::AcpTimelineItemRecord::User { .. }))
        .expect("resumed user prompt");
    match load_user {
        core_protocol::AcpTimelineItemRecord::User { source, .. } => {
            assert_eq!(
                source.as_ref().map(|s| s.kind.as_str()),
                Some(AUTO_RESUME_DISPATCH_KIND)
            );
        }
        _ => unreachable!(),
    }
    let load_reply = load_snap
        .items
        .iter()
        .rev()
        .find_map(|item| match item {
            core_protocol::AcpTimelineItemRecord::Assistant { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .expect("run-load reply");
    assert!(
        load_reply.starts_with("LOADED:remote-prev-1::"),
        "expected session/load reply, got: {load_reply}"
    );
    assert!(
        !load_reply.contains("[Resumed session context"),
        "session/load path should not re-inject text history: {load_reply}"
    );

    // Verify fallback used build_restored_context_prompt + restart instruction for run-fallback.
    let fb_snap = pool
        .get_session_timeline("run-fallback")
        .await
        .expect("run-fallback snap");
    let fb_reply = fb_snap
        .items
        .iter()
        .rev()
        .find_map(|item| match item {
            core_protocol::AcpTimelineItemRecord::Assistant { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .expect("run-fallback reply");
    assert!(fb_reply.starts_with("FALLBACK:new-fallback-rem::"));
    assert!(fb_reply.contains("[Resumed session context from earlier messages]"));
    assert!(fb_reply.contains("Refactor authentication flow"));
    assert!(fb_reply.contains("Split middleware into guard.ts"));

    // Verify bus emitted hub.acp.auto_resumed.
    let mut saw_auto_resumed_event = false;
    while let Ok(evt) = bus_rx.try_recv() {
        if evt.topic == "hub.acp.auto_resumed" {
            saw_auto_resumed_event = true;
            assert_eq!(evt.payload.get("count").and_then(Value::as_u64), Some(2));
        }
    }
    assert!(
        saw_auto_resumed_event,
        "missing hub.acp.auto_resumed bus event"
    );

    // Verify excluded sessions stayed untouched in their non-running states.
    assert_eq!(
        store.get_acp_session("wait-perm").unwrap().unwrap().status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store.get_acp_session("idle-1").unwrap().unwrap().status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store.get_acp_session("err-1").unwrap().unwrap().status,
        AcpSessionStatus::Error
    );

    // Normal turn completion reset auto_resume_attempts back to 0.
    assert_eq!(
        store
            .get_acp_session_auto_resume_attempts("run-load")
            .unwrap(),
        0
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_auto_resume_respects_toggle_concurrency_priority_error_isolation_and_loop_guard() {
    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-auto-resume-2-{}",
        uuid::Uuid::new_v4()
    ));
    let cwd = tmp_root.join("repo");
    std::fs::create_dir_all(&cwd).expect("create repo cwd");
    let log_file = tmp_root.join("exec.log");
    let db_path = tmp_root.join("state.db");
    let cwd_str = cwd.to_string_lossy().to_string();
    let log_str = log_file.to_string_lossy().to_string();

    let timed_agent_js = r#"
const fs = require('fs');
const readline = require('readline');
const sid = process.env.MOCK_SESSION_LABEL || 'unknown';
const logPath = process.env.MOCK_LOG_FILE;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'rem-' + sid, modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] } } });
  } else if (msg.method === 'session/prompt') {
    if (logPath) fs.appendFileSync(logPath, 'START:' + sid + '\n');
    setTimeout(() => {
      if (logPath) fs.appendFileSync(logPath, 'END:' + sid + '\n');
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'rem-' + sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done-' + sid } } }
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }, 120);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

    let make_card = |id: &str, canvas_id: &str, card_cwd: &str, updated_at: i64| {
        AcpSessionCardRecord {
        session_id: id.into(),
        canvas_id: canvas_id.into(),
        title: format!("Card {id}"),
        engine: "claude".into(),
        cwd: card_cwd.into(),
        command: Some("node".into()),
        args: vec![
            "-e".into(),
            format!(
                "process.env.MOCK_SESSION_LABEL={}; process.env.MOCK_LOG_FILE={};\n{timed_agent_js}",
                serde_json::to_string(id).unwrap(),
                serde_json::to_string(&log_str).unwrap()
            ),
        ],
        model: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: false,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        remote_session_id: None,
        permission_mode: AcpPermissionMode::Ask,
        prompt_capabilities: None,
        status: AcpSessionStatus::Running,
        last_error: None,
        x: 40.0,
        y: 40.0,
        w: 440,
        h: 520,
        pinned: false,
        visible: true,
        archived: false,
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        z_index: 1,
        parent_session_id: None,
        system_prompt: None,
        timeline: vec![],
        created_at: 100,
        updated_at,
    }
    };

    // Part A: Disabled switch skips auto-resume without burning auto_resume_attempts.
    {
        let store = StateStore::open_file(&db_path).expect("open store");
        let _ = store.create_canvas("canvas-active", "Active Canvas");
        let _ = store.create_canvas("canvas-other", "Other Canvas");
        store
            .save_desktop_settings(
                &widget_pkg::DesktopSettings {
                    active_canvas_id: "canvas-active".into(),
                    auto_resume_acp_sessions_on_restart: false,
                    max_concurrent_acp_sessions: 1,
                    ..widget_pkg::DesktopSettings::default()
                },
                100,
            )
            .expect("save settings disabled");
        store
            .upsert_acp_session(&make_card("card-off", "canvas-active", &cwd_str, 9999))
            .expect("seed disabled");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let pool = AcpSessionPool::new(bus, "http://127.0.0.1:4820/mcp".into(), "tok".into());
        pool.hydrate_from_store().await;
        assert_eq!(pool.resume_interrupted_sessions().await, 0);
        assert!(pool.take_auto_resume_notice().is_none());
        assert_eq!(
            store.get_acp_session("card-off").unwrap().unwrap().status,
            AcpSessionStatus::Idle
        );
        assert_eq!(
            store
                .get_acp_session_auto_resume_attempts("card-off")
                .unwrap(),
            0
        );
        pool.shutdown_all().await;
    }

    // Part B: Re-seed with switch ON, limit=1, active canvas priority, updated_at desc, error isolation.
    {
        let store = StateStore::open_file(&db_path).expect("reopen store");
        store
            .save_desktop_settings(
                &widget_pkg::DesktopSettings {
                    active_canvas_id: "canvas-active".into(),
                    auto_resume_acp_sessions_on_restart: true,
                    max_concurrent_acp_sessions: 1,
                    ..widget_pkg::DesktopSettings::default()
                },
                200,
            )
            .expect("save settings enabled");
        store
            .upsert_acp_session(&make_card("card-off", "canvas-active", &cwd_str, 100))
            .expect("update card-off Done");
        let _ = store.update_acp_session_status("card-off", AcpSessionStatus::Done, None, 100);

        store
            .upsert_acp_session(&make_card("card-other-new", "canvas-other", &cwd_str, 9000))
            .expect("seed card-other-new");
        store
            .upsert_acp_session(&make_card(
                "card-active-old",
                "canvas-active",
                &cwd_str,
                1000,
            ))
            .expect("seed card-active-old");
        store
            .upsert_acp_session(&make_card(
                "card-active-fail",
                "canvas-active",
                "/nonexistent/issue-126-invalid-dir",
                5000,
            ))
            .expect("seed card-active-fail");

        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let pool = AcpSessionPool::new(bus, "http://127.0.0.1:4820/mcp".into(), "tok".into());
        pool.hydrate_from_store().await;

        let resumed = pool.resume_interrupted_sessions().await;
        assert_eq!(resumed, 3);

        let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
        loop {
            let s_fail = store
                .get_acp_session("card-active-fail")
                .unwrap()
                .unwrap()
                .status;
            let s_old = store
                .get_acp_session("card-active-old")
                .unwrap()
                .unwrap()
                .status;
            let s_other = store
                .get_acp_session("card-other-new")
                .unwrap()
                .unwrap()
                .status;
            if s_fail == AcpSessionStatus::Error
                && s_old == AcpSessionStatus::Done
                && s_other == AcpSessionStatus::Done
            {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out: fail={s_fail:?}, old={s_old:?}, other={s_other:?}"
            );
            tokio::time::sleep(Duration::from_millis(30)).await;
        }

        let fail_row = store.get_acp_session("card-active-fail").unwrap().unwrap();
        assert!(fail_row.last_error.is_some());
        assert_eq!(
            store
                .get_acp_session_auto_resume_attempts("card-active-fail")
                .unwrap(),
            MAX_AUTO_RESUME_ATTEMPTS
        );

        let log_raw = std::fs::read_to_string(&log_file).expect("read log");
        let events: Vec<&str> = log_raw.lines().collect();
        assert_eq!(
            events,
            vec![
                "START:card-active-old",
                "END:card-active-old",
                "START:card-other-new",
                "END:card-other-new"
            ],
            "expected serialized active-canvas-first execution, got: {events:?}"
        );

        pool.shutdown_all().await;
    }

    // Part C: Persistent crash-loop protection blocks a second auto-resume if card crashes mid-turn.
    {
        let store = StateStore::open_file(&db_path).expect("reopen store part C");
        store
            .upsert_acp_session(&make_card(
                "card-crash-loop",
                "canvas-active",
                &cwd_str,
                8000,
            ))
            .expect("seed loop card");
        assert!(store
            .try_claim_acp_session_auto_resume("card-crash-loop", MAX_AUTO_RESUME_ATTEMPTS)
            .unwrap());

        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let pool = AcpSessionPool::new(bus, "http://127.0.0.1:4820/mcp".into(), "tok".into());
        pool.hydrate_from_store().await;
        let resumed = pool.resume_interrupted_sessions().await;
        assert_eq!(resumed, 0, "crash-loop card must not auto-resume again");
        assert_eq!(
            store
                .get_acp_session("card-crash-loop")
                .unwrap()
                .unwrap()
                .status,
            AcpSessionStatus::Idle
        );
        pool.shutdown_all().await;
    }

    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_auto_resume_skips_sessions_with_manual_intervention() {
    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-auto-resume-manual-{}",
        uuid::Uuid::new_v4()
    ));
    let cwd = tmp_root.join("repo");
    std::fs::create_dir_all(&cwd).expect("create repo cwd");
    let db_path = tmp_root.join("state.db");
    let cwd_str = cwd.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const delayMs = Number(process.env.MOCK_DELAY_MS || '10');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'rem-manual', modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] } } });
  } else if (msg.method === 'session/prompt') {
    const parts = msg.params?.prompt || [];
    const text = parts.map((p) => p.text || '').join('');
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'rem-manual', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ECHO:' + text } } }
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }, delayMs);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

    let make_card = |id: &str, updated_at: i64, delay_ms: &str| AcpSessionCardRecord {
        session_id: id.into(),
        canvas_id: "default".into(),
        title: format!("Card {id}"),
        engine: "claude".into(),
        cwd: cwd_str.clone(),
        command: Some("node".into()),
        args: vec![
            "-e".into(),
            format!(
                "process.env.MOCK_DELAY_MS={};\n{mock_agent_js}",
                serde_json::to_string(delay_ms).unwrap()
            ),
        ],
        model: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: false,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        remote_session_id: None,
        permission_mode: AcpPermissionMode::Ask,
        prompt_capabilities: None,
        status: AcpSessionStatus::Running,
        last_error: None,
        x: 40.0,
        y: 40.0,
        w: 440,
        h: 520,
        pinned: false,
        visible: true,
        archived: false,
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        z_index: 1,
        parent_session_id: None,
        system_prompt: None,
        timeline: vec![],
        created_at: 100,
        updated_at,
    };

    let store = StateStore::open_file(&db_path).expect("open store");
    store
        .save_desktop_settings(
            &widget_pkg::DesktopSettings {
                active_canvas_id: "default".into(),
                auto_resume_acp_sessions_on_restart: true,
                max_concurrent_acp_sessions: 1,
                ..widget_pkg::DesktopSettings::default()
            },
            100,
        )
        .expect("save settings");
    store
        .upsert_acp_session(&make_card("card-blocker", 9000, "200"))
        .expect("seed blocker");
    store
        .upsert_acp_session(&make_card("card-manual-send", 5000, "10"))
        .expect("seed manual-send");
    store
        .upsert_acp_session(&make_card("card-manual-cancel", 3000, "10"))
        .expect("seed manual-cancel");

    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let pool = AcpSessionPool::new(bus, "http://127.0.0.1:4820/mcp".into(), "tok".into());
    pool.hydrate_from_store().await;

    pool.cancel_session("card-manual-cancel")
        .await
        .expect("cancel card");

    let resume_handle = {
        let p = pool.clone();
        tokio::spawn(async move { p.resume_interrupted_sessions().await })
    };

    let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while store
        .get_acp_session("card-blocker")
        .unwrap()
        .unwrap()
        .status
        != AcpSessionStatus::Running
    {
        assert!(tokio::time::Instant::now() < wait_deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    pool.send_prompt("card-manual-send", "User took over manually", None)
        .await
        .expect("manual send");

    let resumed = timeout(Duration::from_secs(6), resume_handle)
        .await
        .expect("join timeout")
        .expect("join ok");
    assert_eq!(resumed, 1, "only card-blocker should be auto-resumed");

    let finish_deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while store
        .get_acp_session("card-manual-send")
        .unwrap()
        .unwrap()
        .status
        != AcpSessionStatus::Done
    {
        assert!(tokio::time::Instant::now() < finish_deadline);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let send_snap = pool
        .get_session_timeline("card-manual-send")
        .await
        .expect("manual-send snap");
    assert!(
        !send_snap.items.iter().any(|item| matches!(
            item,
            core_protocol::AcpTimelineItemRecord::User { source: Some(src), .. }
            if src.kind == AUTO_RESUME_DISPATCH_KIND
        )),
        "manual-send card must not receive auto-resume prompt: {:?}",
        send_snap.items
    );
    assert_eq!(
        store
            .get_acp_session("card-manual-cancel")
            .unwrap()
            .unwrap()
            .status,
        AcpSessionStatus::Idle
    );
    assert!(pool
        .get_session_timeline("card-manual-cancel")
        .await
        .unwrap()
        .items
        .is_empty());

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_drawer_session_persists_hydrates_on_restart_switches_canvas_and_config_and_resets() {
    use core_protocol::{
        compute_auto_layout_for_canvas, AcpDrawerEnsureParams, AcpError, AcpSessionConfigPatch,
        AutoLayoutStrategy, ACP_DRAWER_SESSION_ID,
    };
    use widget_pkg::{DefaultAcpPermissionMode, DesktopSettings};

    let tmp_root = std::env::temp_dir().join(format!(
        "pulse-hub-e2e-drawer-unify-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time")
            .as_nanos()
    ));
    let cwd_one = tmp_root.join("repo-one");
    let cwd_two = tmp_root.join("repo-two");
    std::fs::create_dir_all(&cwd_one).expect("mkdir one");
    std::fs::create_dir_all(&cwd_two).expect("mkdir two");
    let cwd_one_str = cwd_one.to_string_lossy().to_string();
    let cwd_two_str = cwd_two.to_string_lossy().to_string();
    let db_path = tmp_root.join("state.sqlite");
    let spawn_marker = tmp_root.join("spawns.log");
    let spawn_marker_str = spawn_marker.to_string_lossy().to_string();

    let mock_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
fs.appendFileSync({marker:?}, 'spawn\n');
const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', (line) => {{
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: true }} }}
    }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        sessionId: 'remote-drawer-' + process.pid,
        models: {{
          currentModelId: 'claude-sonnet-4',
          availableModels: [
            {{ modelId: 'claude-sonnet-4', name: 'Sonnet 4' }},
            {{ modelId: 'claude-opus-4', name: 'Opus 4' }}
          ]
        }}
      }}
    }}) + '\n');
  }} else if (msg.method === 'session/load') {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        models: {{
          currentModelId: 'claude-opus-4',
          availableModels: [
            {{ modelId: 'claude-sonnet-4', name: 'Sonnet 4' }},
            {{ modelId: 'claude-opus-4', name: 'Opus 4' }}
          ]
        }}
      }}
    }}) + '\n');
  }} else if (msg.method === 'session/set_model') {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{ modelId: msg.params.modelId }}
    }}) + '\n');
  }} else if (msg.method === 'session/prompt') {{
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: msg.params.sessionId,
        update: {{
          sessionUpdate: 'agent_message_chunk',
          content: {{ type: 'text', text: 'WIRE>>' + text + '<<WIRE' }}
        }}
      }}
    }}) + '\n');
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
  }}
}});
"#,
        marker = spawn_marker_str
    );

    let wait_for_reply = |pool: &AcpSessionPool, needle: &'static str| {
        let pool = pool.clone();
        async move {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            loop {
                let snap = pool
                    .get_session_timeline(ACP_DRAWER_SESSION_ID)
                    .await
                    .expect("drawer timeline");
                if matches!(snap.status, AcpSessionStatus::Done | AcpSessionStatus::Idle) {
                    let assistants: Vec<String> = snap
                        .items
                        .iter()
                        .filter_map(|item| match item {
                            core_protocol::AcpTimelineItemRecord::Assistant { text, .. } => {
                                Some(text.clone())
                            }
                            _ => None,
                        })
                        .collect();
                    if let Some(found) = assistants.into_iter().rfind(|t| t.contains(needle)) {
                        return found;
                    }
                }
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "timed out waiting for drawer reply containing '{needle}'"
                );
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
    };

    // Session 1: ensure drawer lazily (must NOT spawn subprocess yet)
    {
        let store = StateStore::open_file(&db_path).expect("open store");
        store.create_canvas("focus", "Focus").expect("focus canvas");
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "default".into(),
                    default_acp_permission_mode: DefaultAcpPermissionMode::Ask,
                    ..DesktopSettings::default()
                },
                100,
            )
            .expect("settings");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let pool = AcpSessionPool::new(bus.clone(), String::new(), "tok-drawer".into());
        pool.set_engine_command_override(
            "claude",
            "node",
            vec!["-e".into(), mock_agent_js.clone()],
        );
        pool.set_engine_command_override("codex", "node", vec!["-e".into(), mock_agent_js.clone()]);

        let ensured = pool
            .ensure_drawer_session(AcpDrawerEnsureParams {
                canvas_id: None,
                engine: Some("claude".into()),
                title: None,
                cwd: Some(cwd_one_str.clone()),
                permission_mode: None,
                model_id: None,
                system_prompt: None,
            })
            .await
            .expect("ensure drawer");
        assert_eq!(ensured.session_id, ACP_DRAWER_SESSION_ID);
        assert_eq!(ensured.canvas_id, "default");
        assert!(!ensured.visible);
        assert!(
            !spawn_marker.exists(),
            "opening/ensuring drawer must not spawn external agent subprocess eagerly"
        );

        // First prompt spawns agent lazily and injects default context
        pool.send_prompt(ACP_DRAWER_SESSION_ID, "Inspect workspace one", None)
            .await
            .expect("prompt 1");
        let wire1 = wait_for_reply(&pool, "Inspect workspace one").await;
        assert!(
            wire1.contains("canvasId: default | activeCanvasId: default | sessionId: acp-drawer")
        );

        // Model switch updates persisted SQLite record
        let model_res = pool
            .set_session_model(ACP_DRAWER_SESSION_ID, "claude-opus-4")
            .await
            .expect("set model");
        assert!(model_res.supported);

        // Non-card boundaries: excluded from auto-layout, concurrency limit, and archive/restore
        let layout_outcome = compute_auto_layout_for_canvas(
            &[],
            &[],
            &store.list_acp_sessions(Some("default")).expect("list"),
            AutoLayoutStrategy::Grid,
            None,
            None,
        );
        assert!(layout_outcome.acp_sessions.is_empty());
        assert_eq!(pool.active_running_session_count().await, 0);
        assert!(matches!(
            pool.archive_session(ACP_DRAWER_SESSION_ID, None).await,
            Err(AcpError::InvalidParams(_))
        ));
        assert!(matches!(
            pool.restore_session(ACP_DRAWER_SESSION_ID, None).await,
            Err(AcpError::InvalidParams(_))
        ));

        pool.shutdown_all().await;
    }

    // Session 2: Simulate restart with active canvas changed to "focus"
    {
        let store = StateStore::open_file(&db_path).expect("reopen store");
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "focus".into(),
                    ..DesktopSettings::default()
                },
                500,
            )
            .expect("switch active canvas in settings");
        let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let pool = AcpSessionPool::new(bus.clone(), String::new(), "tok-drawer".into());
        pool.set_engine_command_override(
            "claude",
            "node",
            vec!["-e".into(), mock_agent_js.clone()],
        );
        pool.set_engine_command_override("codex", "node", vec!["-e".into(), mock_agent_js.clone()]);

        pool.hydrate_from_store().await;

        let snap_after_restart = pool
            .get_session_timeline(ACP_DRAWER_SESSION_ID)
            .await
            .expect("hydrated drawer timeline");
        assert!(
            snap_after_restart.items.len() >= 2,
            "drawer history must survive restart: {:?}",
            snap_after_restart.items
        );
        let live_meta = bus
            .acp_state()
            .get_live_session(ACP_DRAWER_SESSION_ID)
            .expect("drawer hydrated in AcpLiveStore");
        assert!(live_meta.is_drawer);
        assert!(!live_meta.visible);
        assert_eq!(live_meta.canvas_id, "focus");

        // Switch canvas dynamically while live and verify prompt 2 carries updated activeCanvasId
        store.create_canvas("ops", "Ops").expect("ops canvas");
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "ops".into(),
                    ..DesktopSettings::default()
                },
                600,
            )
            .expect("save ops settings");
        pool.set_session_canvas(ACP_DRAWER_SESSION_ID, "ops").await;
        pool.send_prompt(ACP_DRAWER_SESSION_ID, "Summarize ops canvas", None)
            .await
            .expect("prompt 2");
        let wire2 = wait_for_reply(&pool, "Summarize ops canvas").await;
        assert!(
            wire2.contains("canvasId: ops | activeCanvasId: ops | sessionId: acp-drawer"),
            "prompt after canvas switch should carry new canvasId: {wire2}"
        );

        // Live canvas switch AFTER turn 2 without restart still injects updated canvas context on turn 3
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "focus".into(),
                    ..DesktopSettings::default()
                },
                700,
            )
            .expect("save focus settings");
        pool.set_session_canvas(ACP_DRAWER_SESSION_ID, "focus")
            .await;
        pool.send_prompt(ACP_DRAWER_SESSION_ID, "Now inspect focus", None)
            .await
            .expect("prompt 3");
        let wire3 = wait_for_reply(&pool, "Now inspect focus").await;
        assert!(
            wire3.contains("canvasId: focus | activeCanvasId: focus | sessionId: acp-drawer"),
            "live canvas switch between turns must re-inject updated canvas context: {wire3}"
        );

        // Config switch: cwd clears remote_session_id & preserves timeline; engine clears model fields
        let cwd_updated = pool
            .update_session_config(
                ACP_DRAWER_SESSION_ID,
                AcpSessionConfigPatch {
                    cwd: Some(cwd_two_str.clone()),
                    ..Default::default()
                },
            )
            .await
            .expect("update cwd");
        assert_eq!(cwd_updated.cwd, cwd_two_str);
        assert_eq!(cwd_updated.remote_session_id, None);
        assert_eq!(cwd_updated.model_id.as_deref(), Some("claude-opus-4"));

        let engine_updated = pool
            .update_session_config(
                ACP_DRAWER_SESSION_ID,
                AcpSessionConfigPatch {
                    engine: Some("codex".into()),
                    ..Default::default()
                },
            )
            .await
            .expect("update engine");
        assert_eq!(engine_updated.engine, "codex");
        assert_eq!(engine_updated.model_id, None);
        assert!(engine_updated.available_models.is_empty());

        // Reset / New Chat clears timeline and remote binding while keeping engine + cwd
        pool.reset_session(ACP_DRAWER_SESSION_ID)
            .await
            .expect("reset drawer");
        let after_reset = pool
            .get_session_timeline(ACP_DRAWER_SESSION_ID)
            .await
            .expect("after reset snap");
        assert!(after_reset.items.is_empty());
        assert_eq!(after_reset.status, AcpSessionStatus::Idle);
        let persisted_after_reset = store
            .get_acp_session(ACP_DRAWER_SESSION_ID)
            .expect("store get")
            .expect("still persisted");
        assert_eq!(persisted_after_reset.engine, "codex");
        assert_eq!(persisted_after_reset.cwd, cwd_two_str);

        pool.shutdown_all().await;
    }

    let _ = std::fs::remove_dir_all(&tmp_root);
}
