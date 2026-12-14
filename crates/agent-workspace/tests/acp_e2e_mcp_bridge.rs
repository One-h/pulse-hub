mod common;

use agent_workspace::AcpClient;
use common::{
    in_memory_bus, node_agent_config, run_js_sandbox_in_node_worker, spawn_bus_and_mcp_http_server,
    wait_until,
};
use core_bus::EventBus;
use futures_util::{SinkExt, StreamExt};
use hub_contracts::ipc::AcpEvent;
use serde_json::{json, Value};
use tokio::time::{timeout, Duration};
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

#[tokio::test]
async fn e2e_acp_subprocess_streams_updates_and_writes_widget_via_real_mcp_http() {
    let (store, bus) = in_memory_bus();
    let mut bus_rx = bus.subscribe();

    let token = "e2e-mcp-token".to_string();
    let export_dir = std::env::temp_dir().join("pulse-hub-e2e-exports");
    let (addr, _server_task) =
        spawn_bus_and_mcp_http_server(store.clone(), bus.clone(), export_dir, token.clone()).await;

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

    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let mut client = AcpClient::spawn(&node_agent_config(mock_agent_js, &cwd))
        .await
        .expect("spawn mock acp agent");

    let mut evt_rx = client.subscribe();
    client.initialize().await.expect("acp initialize");
    let mcp_url = format!("http://{addr}/mcp");
    let sid = client
        .start_session(&cwd, &mcp_url, &token)
        .await
        .expect("acp session/new");
    assert_eq!(sid, "sess-e2e-1");

    let resp = timeout(Duration::from_secs(5), client.prompt("Create a demo card"))
        .await
        .expect("prompt timeout")
        .expect("prompt ok");
    assert_eq!(resp["stopReason"], "end_turn");

    // Verify widget was actually created in SQLite via real MCP HTTP call
    let stored = store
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

#[tokio::test]
async fn e2e_widget_verify_captures_malicious_and_runtime_errors_then_passes_fix() {
    let (store, bus) = in_memory_bus();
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
            "export function onEvent(e, s) { const h = Array.isArray(s.history) ? s.history.slice(-10) : []; h.push(e.payload?.value ?? 0); return { value: e.payload?.value ?? 0, history: h }; }".into(),
        ),
        view_js: "export function render(ctx, state) { ctx.clearRect(0, 0, 340, 200); return false; }".into(),
        view_html: None,
    };
    store
        .upsert_widget(&initial_pkg, EventBus::now_ms())
        .expect("seed target widget");
    bus.publish("system.pulse", json!({ "value": 64 }), "push:http");

    let token = "e2e-verify-token".to_string();
    let export_dir = std::env::temp_dir().join("pulse-hub-e2e-verify-exports");
    let (addr, _server_task) =
        spawn_bus_and_mcp_http_server(store.clone(), bus.clone(), export_dir, token.clone()).await;

    // Connect a real WS frontend sandbox bridge backed by isolated Node Worker sandboxes
    let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token={token}"))
        .await
        .expect("connect ws bridge");
    wait_until(
        Duration::from_secs(1),
        Duration::from_millis(10),
        "WS verify bridge failed to register client",
        || async { bus.verify_broker().connected_client_count() > 0 },
    )
    .await;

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

    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let mut client = AcpClient::spawn(&node_agent_config(mock_agent_js, &cwd))
        .await
        .expect("spawn mock acp agent");

    client.initialize().await.expect("acp init");
    let mcp_url = format!("http://{addr}/mcp");
    client
        .start_session(&cwd, &mcp_url, &token)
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
    let updated = store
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

#[tokio::test]
async fn e2e_mcp_canvas_context_executes_builtin_to_context_over_ws_worker_bridge() {
    let (store, bus) = in_memory_bus();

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
        let manifest: WidgetManifest = serde_json::from_str(&manifest_str).expect("parse manifest");
        let logic_js = std::fs::read_to_string(dir.join("logic.js")).expect("logic.js");
        let view_js = std::fs::read_to_string(dir.join("view.js"))
            .unwrap_or_else(|_| "export default function render() { return {}; }".into());
        let view_html = std::fs::read_to_string(dir.join("view.html")).ok();
        let pkg = WidgetPackage {
            manifest,
            logic_js: Some(logic_js),
            view_js,
            view_html,
        };
        store
            .upsert_widget(&pkg, 1_000 + idx as i64)
            .expect("seed builtin");
        store
            .save_widget_state(id, sample_state, 2_000 + idx as i64)
            .expect("seed state");
        store
            .upsert_layout(&hub_contracts::canvas::CanvasLayoutItem {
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
    let (addr, _server_task) = spawn_bus_and_mcp_http_server(
        store,
        bus.clone(),
        std::env::temp_dir().join("pulse-hub-e2e-ctx-exports"),
        token.clone(),
    )
    .await;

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

    wait_until(
        Duration::from_millis(500),
        Duration::from_millis(10),
        "WS context bridge registration",
        || async { bus.context_broker().connected_client_count() > 0 },
    )
    .await;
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
