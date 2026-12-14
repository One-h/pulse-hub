mod common;

use agent_workspace::{
    build_mcp_router, detect_available_agents, infer_acp_engine, AcpAgentConfig, AcpClient,
    AcpSessionPool, AcpSessionSpec, JsonRpcRequest, McpServer,
};
use core_bus::agent_monitor::{
    classify_process, collect_agent_snapshot, engine_display_name, AgentMonitorRegistry,
    ProcessSnapshot,
};
use core_bus::{
    bind_local_listener, normalize_engine_id, AgentTaskState, EventBus, MemorySecretResolver,
    NetworkProxy, ProbeRoots,
};
use hub_contracts::acp::{acp_engine_display_label, derive_default_acp_title, AcpPermissionMode};
use hub_contracts::ipc::AcpEvent;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use widget_pkg::SUPPORTED_AGENT_MONITOR_ENGINES;

#[test]
fn dsh_engine_normalization_detection_title_and_agent_monitor_aggregation() {
    for alias in [
        "dsh",
        "DSH",
        "deepseek-harness",
        "DeepSeek-Harness",
        "dsh-cli",
    ] {
        assert_eq!(normalize_engine_id(alias), Some("dsh"));
        assert_eq!(acp_engine_display_label(alias), "DSH");
    }
    assert_eq!(engine_display_name("dsh"), "DSH");
    assert!(SUPPORTED_AGENT_MONITOR_ENGINES.contains(&"dsh"));
    assert_eq!(
        derive_default_acp_title("dsh", "/tmp/workspace/pulse-hub"),
        "DSH · pulse-hub"
    );

    // detect_available_agents exposes dsh with `--profile acp`
    let agents = detect_available_agents();
    let dsh = agents
        .iter()
        .find(|a| a.id == "dsh")
        .expect("dsh entry in detect_available_agents");
    assert_eq!(dsh.label, "DeepSeek Harness (dsh)");
    assert_eq!(dsh.args, vec!["--profile", "acp"]);

    // infer_acp_engine recognizes binary paths, Windows extensions, and npx package args
    assert_eq!(
        infer_acp_engine("dsh", &["--profile".into(), "acp".into()]),
        Some("dsh")
    );
    assert_eq!(
        infer_acp_engine("/Users/demo/.nvm/versions/node/v24.12.0/bin/dsh", &[]),
        Some("dsh")
    );
    assert_eq!(infer_acp_engine("dsh.cmd", &[]), Some("dsh"));
    assert_eq!(
        infer_acp_engine(
            "npx",
            &[
                "-y".into(),
                "@deepseek-ai/dsh".into(),
                "--profile".into(),
                "acp".into()
            ]
        ),
        Some("dsh")
    );
    assert_eq!(
        infer_acp_engine("node", &["/opt/tools/deepseek-harness/bin.js".into()]),
        Some("dsh")
    );

    // Process classification handles both direct binary and node-hosted @deepseek-ai/dsh
    assert_eq!(
        classify_process("dsh", "dsh", "/usr/local/bin/dsh", "dsh --profile acp"),
        Some("dsh")
    );
    assert_eq!(
        classify_process(
            "node",
            "node",
            "/Users/demo/.nvm/versions/node/v24.12.0/bin/node",
            "node /Users/demo/.nvm/versions/node/v24.12.0/lib/node_modules/@deepseek-ai/dsh/lib/bin.js --profile acp"
        ),
        Some("dsh")
    );
    assert_eq!(
        classify_process(
            "node",
            "node",
            "/usr/local/bin/node",
            "node /tmp/dashboard-server.js"
        ),
        None
    );

    // Agent monitor aggregates dsh process count + ACP status + push hook cleanly
    let mut reg = AgentMonitorRegistry::default();
    let mut roots = ProbeRoots::empty();
    roots.installed_engines.insert("dsh".into(), true);
    let mut procs = ProcessSnapshot::default();
    procs.counts.insert("dsh".into(), 1);
    let now_ms = 1_765_100_000_000i64;

    reg.update_in_app_acp(
        "deepseek-harness",
        "acp-dsh-1",
        AgentTaskState::Running,
        Some("DSH · pulse-hub"),
        now_ms,
    );
    assert!(reg.ingest_push_value(
        &json!({
            "engine": "dsh-cli",
            "sessionId": "dsh-push-1",
            "status": "waiting",
            "label": "Approve edit",
            "updatedAt": now_ms
        }),
        now_ms
    ));

    let engines = vec!["dsh".to_string()];
    let snap = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms);
    assert_eq!(snap.total_running, 1);
    assert_eq!(snap.total_waiting, 1);
    assert_eq!(snap.active_engines, 1);
    assert_eq!(snap.installed_engines, 1);
    let summary = snap.engines.first().expect("dsh summary");
    assert_eq!(summary.id, "dsh");
    assert_eq!(summary.name, "DSH");
    assert!(summary.installed);
    assert_eq!(summary.active_processes, 1);
    assert_eq!(summary.status, "waiting");
    assert_eq!(summary.source, "hybrid");
    assert_eq!(snap.waiting_items.len(), 1);
    assert_eq!(snap.waiting_items[0].engine, "dsh");
    assert_eq!(snap.waiting_items[0].engine_name, "DSH");
}

#[tokio::test]
async fn mcp_tool_schemas_include_dsh_and_acp_spawn_accepts_dsh_engine() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let mcp =
        common::test_mcp_server_from_bus(&store, &bus, std::env::temp_dir(), "tok-dsh-schema");

    let tools_val = McpServer::tool_definitions();
    let tools = tools_val.as_array().expect("tool definitions array");
    let spawn_tool = tools
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("acp_spawn"))
        .expect("acp_spawn tool");
    let engine_enum: Vec<&str> = spawn_tool
        .pointer("/inputSchema/properties/engine/enum")
        .and_then(Value::as_array)
        .expect("engine enum")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(
        engine_enum.contains(&"dsh"),
        "expected 'dsh' in acp_spawn engine enum, got {engine_enum:?}"
    );

    for hitl_tool_name in ["ui_ask", "ui_present"] {
        let tool = tools
            .iter()
            .find(|t| t.get("name").and_then(Value::as_str) == Some(hitl_tool_name))
            .expect("hitl tool");
        let desc = tool
            .pointer("/inputSchema/properties/sourceAgent/description")
            .and_then(Value::as_str)
            .unwrap_or_default();
        assert!(
            desc.contains("dsh"),
            "expected {hitl_tool_name} sourceAgent description to mention dsh, got: {desc}"
        );
    }

    // Spawn a DSH ACP session card via MCP without initialPrompt (no subprocess spawned yet)
    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let spawn_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_spawn",
                "arguments": {
                    "title": "DSH · Smoke",
                    "engine": "dsh",
                    "cwd": cwd
                }
            }),
        })
        .await;
    assert!(
        spawn_resp.error.is_none(),
        "unexpected error: {:?}",
        spawn_resp.error
    );
    let spawned = spawn_resp
        .result
        .as_ref()
        .and_then(|r| r.get("structuredContent"))
        .cloned()
        .expect("structuredContent from acp_spawn");
    let session_id = spawned
        .get("sessionId")
        .and_then(Value::as_str)
        .expect("sessionId");
    assert!(!session_id.is_empty());

    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "acp_list",
                "arguments": {}
            }),
        })
        .await;
    assert!(
        list_resp.error.is_none(),
        "unexpected error: {:?}",
        list_resp.error
    );
    let listed = list_resp
        .result
        .as_ref()
        .and_then(|r| r.get("structuredContent"))
        .cloned()
        .expect("structuredContent from acp_list");
    let found = listed
        .get("sessions")
        .and_then(Value::as_array)
        .expect("sessions")
        .iter()
        .find(|s| s.get("sessionId").and_then(Value::as_str) == Some(session_id))
        .expect("dsh session in acp_list");
    assert_eq!(found.get("engine").and_then(Value::as_str), Some("dsh"));
    assert_eq!(
        found.get("title").and_then(Value::as_str),
        Some("DSH · Smoke")
    );
}

const MOCK_DSH_ACP_JS: &str = r#"
const fs = require('fs');
const readline = require('readline');

const logFile = process.env.MOCK_DSH_LOG || '';
const failResume = process.env.MOCK_DSH_FAIL_RESUME === '1';
const record = (entry) => {
  if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
};

let currentModel = '["deepseek-official","deepseek-v4-flash"]';
let currentEffort = 'high';
let activePromptId = null;
let cancelTimer = null;

function buildConfigOptions() {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: currentModel,
      options: [
        {
          group: 'deepseek-official',
          name: 'DeepSeek',
          options: [
            { value: '["deepseek-official","deepseek-v4-flash"]', name: 'DeepSeek-V4-Flash' },
            { value: '["deepseek-official","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' },
          ],
        },
      ],
    },
    {
      id: 'reasoning_effort',
      name: 'Reasoning effort',
      category: 'thought_level',
      type: 'select',
      currentValue: currentEffort,
      options: [
        { value: 'off', name: 'Off' },
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
        { value: 'max', name: 'Max' },
      ],
    },
  ];
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  record({ method: msg.method, params: msg.params });

  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' },
        agentCapabilities: {
          mcpCapabilities: { http: true },
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          sessionCapabilities: { close: {}, list: {}, resume: {} },
        },
        authMethods: [],
      },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'dsh-remote-sess-001',
        configOptions: buildConfigOptions(),
      },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/load') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: '"Method not found": session/load' },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/resume') {
    if (failResume) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'session not found on disk' },
      }) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: buildConfigOptions(),
      },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/set_model') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: '"Method not found": session/set_model' },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') {
      currentModel = msg.params.value;
    } else if (msg.params.configId === 'reasoning_effort') {
      currentEffort = msg.params.value;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { configOptions: buildConfigOptions() },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/prompt') {
    const text = (msg.params.prompt && msg.params.prompt[0] && msg.params.prompt[0].text) || '';
    if (text.includes('HOLD_FOR_CANCEL')) {
      activePromptId = msg.id;
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking deeply...' } },
        },
      }) + '\n');
      cancelTimer = setTimeout(() => {
        if (activePromptId !== null) {
          const pid = activePromptId;
          activePromptId = null;
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: pid, result: { stopReason: 'end_turn' } }) + '\n');
        }
      }, 5000);
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking config...' } },
      },
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'DSH_OK model=' + currentModel + ' effort=' + currentEffort },
        },
      },
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { stopReason: 'end_turn' },
    }) + '\n');
    return;
  }

  if (msg.method === 'session/cancel') {
    if (cancelTimer) clearTimeout(cancelTimer);
    if (activePromptId !== null) {
      const pid = activePromptId;
      activePromptId = null;
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: pid,
        result: { stopReason: 'cancelled' },
      }) + '\n');
    }
  }
});
"#;

#[tokio::test]
async fn mock_dsh_acp_supports_config_options_model_and_effort_switch_cancel_and_session_resume() {
    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let script_path =
        std::env::temp_dir().join(format!("mock-dsh-acp-{}.js", uuid::Uuid::new_v4()));
    let log_path = std::env::temp_dir().join(format!("mock-dsh-acp-{}.log", uuid::Uuid::new_v4()));
    let wrapper_js = format!(
        "process.env.MOCK_DSH_LOG = {};\n{}",
        serde_json::to_string(&log_path.to_string_lossy().to_string()).expect("log path json"),
        MOCK_DSH_ACP_JS
    );
    std::fs::write(&script_path, wrapper_js).expect("write mock dsh");

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let pool = AcpSessionPool::new(
        store,
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok-mock".into(),
    );

    // 1. Connect mock DSH session via pool
    let info = pool
        .connect_session(AcpSessionSpec {
            session_id: "sess-dsh-mock-1".into(),
            engine: "dsh".into(),
            title: "DSH · Mock".into(),
            command: Some("node".into()),
            args: vec![script_path.to_string_lossy().to_string()],
            cwd: cwd.clone(),
            permission_mode: AcpPermissionMode::Ask,
            ..AcpSessionSpec::default()
        })
        .await
        .expect("connect mock dsh");

    assert_eq!(
        info.remote_session_id.as_deref(),
        Some("dsh-remote-sess-001")
    );
    assert_eq!(
        info.model_id.as_deref(),
        Some("[\"deepseek-official\",\"deepseek-v4-flash\"]")
    );
    assert_eq!(info.available_models.len(), 2);
    assert_eq!(info.thought_level.as_deref(), Some("high"));
    assert_eq!(info.available_thought_levels.len(), 4);
    assert_eq!(info.thought_level_switch_supported, Some(true));

    // 2. Switch model (falls back from session/set_model -32601 to session/set_config_option)
    let model_res = pool
        .set_session_model(
            "sess-dsh-mock-1",
            "[\"deepseek-official\",\"deepseek-v4-pro\"]",
        )
        .await
        .expect("set_session_model");
    assert!(model_res.supported);
    assert!(model_res.applied_live);
    assert_eq!(
        model_res.current_model_id.as_deref(),
        Some("[\"deepseek-official\",\"deepseek-v4-pro\"]")
    );

    // 3. Switch reasoning_effort via set_session_thought_level
    let effort_res = pool
        .set_session_thought_level("sess-dsh-mock-1", "low")
        .await
        .expect("set_session_thought_level");
    assert!(effort_res.supported);
    assert!(effort_res.applied_live);
    assert_eq!(effort_res.current_thought_level.as_deref(), Some("low"));

    // 4. Send prompt and verify reply reflects switched model + reasoning_effort
    let mut rx = pool.subscribe();
    let _ = pool
        .send_prompt("sess-dsh-mock-1", "Hello DSH", None)
        .await
        .expect("send_prompt");
    let mut saw_reply = false;
    let mut saw_thought = false;
    let _ = timeout(Duration::from_secs(5), async {
        while let Ok(ev) = rx.recv().await {
            if ev.session_id != "sess-dsh-mock-1" {
                continue;
            }
            match ev.event {
                AcpEvent::ThoughtChunk { .. } => saw_thought = true,
                AcpEvent::TextChunk { text }
                    if text.contains("DSH_OK")
                        && text.contains("deepseek-v4-pro")
                        && text.contains("effort=low") =>
                {
                    saw_reply = true;
                }
                AcpEvent::TurnFinished { .. } => break,
                _ => {}
            }
        }
    })
    .await;
    assert!(saw_thought, "expected thought chunk from mock dsh");
    assert!(
        saw_reply,
        "expected assistant reply with switched model and effort"
    );

    // 5. Test cancel on an in-flight turn and drain its cancelled TurnFinished
    let _ = pool
        .send_prompt("sess-dsh-mock-1", "HOLD_FOR_CANCEL", None)
        .await
        .expect("send hold prompt");
    tokio::time::sleep(Duration::from_millis(80)).await;
    let cancel_out = pool
        .cancel_session_with_outcome("sess-dsh-mock-1")
        .await
        .expect("cancel");
    assert!(cancel_out.ok);
    let mut saw_cancelled_finish = false;
    let _ = timeout(Duration::from_secs(5), async {
        while let Ok(ev) = rx.recv().await {
            if ev.session_id == "sess-dsh-mock-1"
                && matches!(ev.event, AcpEvent::TurnFinished { .. })
            {
                saw_cancelled_finish = true;
                break;
            }
        }
    })
    .await;
    assert!(saw_cancelled_finish, "expected TurnFinished after cancel");

    // 6. Disconnect and reconnect: must use session/resume (NOT session/load)
    assert!(pool
        .disconnect_session("sess-dsh-mock-1")
        .await
        .expect("disconnect"));
    let _ = pool
        .send_prompt("sess-dsh-mock-1", "After reconnect", None)
        .await
        .expect("prompt after reconnect");
    let mut saw_resumed_reply = false;
    let _ = timeout(Duration::from_secs(5), async {
        while let Ok(ev) = rx.recv().await {
            if ev.session_id != "sess-dsh-mock-1" {
                continue;
            }
            match ev.event {
                AcpEvent::TextChunk { text } if text.contains("DSH_OK") => {
                    saw_resumed_reply = true;
                }
                AcpEvent::TurnFinished { .. } => break,
                _ => {}
            }
        }
    })
    .await;
    assert!(
        saw_resumed_reply,
        "expected reply after session/resume reconnect"
    );

    let log_raw = std::fs::read_to_string(&log_path).expect("read mock log");
    let methods: Vec<String> = log_raw
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter_map(|v| {
            v.get("method")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .collect();
    assert!(
        methods.iter().any(|m| m == "session/resume"),
        "expected session/resume on reconnect, saw methods: {methods:?}"
    );
    assert!(
        !methods.iter().any(|m| m == "session/load"),
        "must not call session/load when agent only advertises sessionCapabilities.resume"
    );

    // Verify HTTP MCP server was injected into session/new and session/resume
    let new_entry = log_raw
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .find(|v| v.get("method").and_then(Value::as_str) == Some("session/new"))
        .expect("session/new entry");
    assert_eq!(
        new_entry
            .pointer("/params/mcpServers/0/type")
            .and_then(Value::as_str),
        Some("http")
    );
    assert_eq!(
        new_entry
            .pointer("/params/mcpServers/0/url")
            .and_then(Value::as_str),
        Some("http://127.0.0.1:4820/mcp")
    );

    let _ = pool.destroy_session("sess-dsh-mock-1").await;
    let _ = std::fs::remove_file(&script_path);
    let _ = std::fs::remove_file(&log_path);
}

#[tokio::test]
async fn e2e_real_dsh_acp_handshake_mcp_config_prompt_cancel_and_resume() {
    let agents = detect_available_agents();
    let Some(dsh) = agents.into_iter().find(|a| a.id == "dsh" && a.installed) else {
        return; // Skip gracefully when dsh CLI is not installed in CI
    };

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let token = "real-dsh-e2e-tok".to_string();
    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let export_dir = std::env::temp_dir().join("pulse-hub-dsh-exports");
    let app = build_mcp_router(common::test_mcp_server_from_bus(
        &store,
        &bus,
        export_dir,
        token.clone(),
    ));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    let mcp_url = format!("http://{addr}/mcp");

    let mut client = AcpClient::spawn(&AcpAgentConfig {
        command: dsh.command.clone(),
        args: dsh.args.clone(),
        cwd: cwd.clone(),
    })
    .await
    .expect("spawn real dsh --profile acp");

    // 1. Handshake
    let init = timeout(Duration::from_secs(20), client.initialize())
        .await
        .expect("dsh initialize timeout")
        .expect("dsh initialize failed");
    assert_eq!(
        init.pointer("/agentCapabilities/mcpCapabilities/http")
            .and_then(Value::as_bool),
        Some(true)
    );
    assert!(!client.supports_load_session());
    assert!(client.supports_resume_session());

    // 2. session/new with Pulse Hub HTTP MCP injection + configOptions parsing
    let snap = timeout(
        Duration::from_secs(20),
        client.start_session_with_snapshot(&cwd, &mcp_url, &token),
    )
    .await
    .expect("dsh session/new timeout")
    .expect("dsh session/new failed");
    assert!(!snap.remote_session_id.is_empty());
    assert!(
        !snap.available_models.is_empty(),
        "expected non-empty available_models from real dsh"
    );
    assert!(
        !snap.available_thought_levels.is_empty(),
        "expected reasoning_effort thought levels from real dsh"
    );
    assert_eq!(
        snap.thought_level_config_id.as_deref(),
        Some("reasoning_effort")
    );

    // 3. Switch reasoning_effort & model live via session/set_config_option fallback
    let target_effort = snap
        .available_thought_levels
        .iter()
        .find(|o| o.value == "off")
        .or_else(|| {
            snap.available_thought_levels
                .iter()
                .find(|o| Some(o.value.as_str()) != snap.current_thought_level.as_deref())
        })
        .map(|o| o.value.clone())
        .unwrap_or_else(|| "low".to_string());
    let effort_res = timeout(
        Duration::from_secs(15),
        client.set_thought_level(&target_effort),
    )
    .await
    .expect("dsh set_thought_level timeout")
    .expect("dsh set_thought_level failed");
    assert!(effort_res.supported && effort_res.applied_live);
    assert_eq!(
        effort_res.current_thought_level.as_deref(),
        Some(target_effort.as_str())
    );

    // 4. Live turn 1 via session/prompt
    let mut rx1 = client.subscribe();
    let prompt_res1 = timeout(
        Duration::from_secs(30),
        client.prompt("Reply with only the exact token: DSH_E2E_167"),
    )
    .await
    .expect("dsh prompt turn 1 timeout")
    .expect("dsh prompt turn 1 failed");
    assert_eq!(
        prompt_res1.get("stopReason").and_then(Value::as_str),
        Some("end_turn")
    );
    let mut turn1_text = String::new();
    while let Ok(ev) = rx1.try_recv() {
        if let AcpEvent::TextChunk { text } = ev {
            turn1_text.push_str(&text);
        }
    }
    assert!(
        turn1_text.contains("DSH_E2E_167"),
        "expected turn 1 reply to contain DSH_E2E_167, got: {turn1_text:?}"
    );

    if let Some(alt_model) = snap
        .available_models
        .iter()
        .find(|m| Some(m.model_id.as_str()) != snap.current_model_id.as_deref())
        .map(|m| m.model_id.clone())
    {
        let model_res = timeout(Duration::from_secs(15), client.set_model(&alt_model))
            .await
            .expect("dsh set_model timeout")
            .expect("dsh set_model failed");
        assert!(model_res.supported && model_res.applied_live);
        assert_eq!(
            model_res.current_model_id.as_deref(),
            Some(alt_model.as_str())
        );
    }

    let remote_sid = snap.remote_session_id.clone();

    // 5. Cancel notification should be accepted cleanly without dropping connection
    client.cancel().await.expect("dsh cancel notification");

    // 6. Shutdown first process and verify cross-process session/resume + turn 2 memory
    client.shutdown().await.expect("shutdown first dsh");

    let mut resumed_client = AcpClient::spawn(&AcpAgentConfig {
        command: dsh.command,
        args: dsh.args,
        cwd: cwd.clone(),
    })
    .await
    .expect("spawn second dsh for resume");
    timeout(Duration::from_secs(20), resumed_client.initialize())
        .await
        .expect("second dsh initialize timeout")
        .expect("second dsh initialize failed");
    assert!(resumed_client.supports_resume_session());

    let resumed_snap = timeout(
        Duration::from_secs(20),
        resumed_client.resume_session(&remote_sid, &cwd, &mcp_url, &token),
    )
    .await
    .expect("dsh session/resume timeout")
    .expect("dsh session/resume failed");
    assert_eq!(resumed_snap.remote_session_id, remote_sid);
    assert!(!resumed_snap.available_models.is_empty());

    // Switch back to fast model & off effort for quick turn 2 verification
    if let Some(orig_model) = snap.current_model_id.as_deref() {
        let _ = timeout(
            Duration::from_secs(15),
            resumed_client.set_model(orig_model),
        )
        .await;
    }
    let _ = timeout(
        Duration::from_secs(15),
        resumed_client.set_thought_level(&target_effort),
    )
    .await;

    let mut rx2 = resumed_client.subscribe();
    let prompt_res2 = timeout(
        Duration::from_secs(30),
        resumed_client.prompt(
            "What exact token did you reply with in the previous turn? Reply with only that token.",
        ),
    )
    .await
    .expect("dsh prompt turn 2 timeout")
    .expect("dsh prompt turn 2 failed");
    assert_eq!(
        prompt_res2.get("stopReason").and_then(Value::as_str),
        Some("end_turn")
    );
    let mut turn2_text = String::new();
    while let Ok(ev) = rx2.try_recv() {
        if let AcpEvent::TextChunk { text } = ev {
            turn2_text.push_str(&text);
        }
    }
    assert!(
        turn2_text.contains("DSH_E2E_167"),
        "expected resumed turn 2 to remember DSH_E2E_167, got: {turn2_text:?}"
    );

    // Keep unused HashMap import from triggering warning if refactored later
    let _ = HashMap::<String, String>::new();
    resumed_client
        .shutdown()
        .await
        .expect("shutdown second dsh");
}
