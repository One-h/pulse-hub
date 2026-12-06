use core_bus::{
    bind_local_listener, build_bus_router, BusServerState, EventBus, MemorySecretResolver,
    NetworkProxy, StateStore,
};
use core_protocol::{
    build_mcp_router, detect_available_agents, AcpAgentConfig, AcpClient, AcpEvent, McpServer,
};
use std::sync::Arc;
use tokio::time::{timeout, Duration};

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
      params: { toolCall: { title: 'pulse-hub/widget.write' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }] }
    }) + '\n');
    // 3. Call real local MCP HTTP server: initialize -> notifications/initialized -> widget.write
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
          name: 'widget.write',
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
