mod common;

use agent_workspace::{detect_available_agents, AcpSessionPool, AcpSessionSpec, McpServer};
use common::{
    call_mcp_tool, create_temp_dir, in_memory_bus, spawn_mcp_http_server, spawned_session_id,
    test_mcp_server_with_pool, wait_for_assistant_reply_containing,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;

/// Mirrors real ACP servers (e.g. `agy acp`) that return BOTH legacy flattened `models`
/// (`<model>-<thought_level>`) and modern `configOptions` (`category: "model"` +
/// `category: "thought_level"`), where `session/set_config_option` synchronously returns the
/// updated `configOptions` (including model-specific thought levels) while legacy
/// `session/set_model` returns `{}` and pushes an async `config_option_update`.
const MOCK_AGY_DUAL_CONFIG_AGENT_JS: &str = r#"
const fs = require('fs');
const readline = require('readline');
const logPath = process.argv[1];
const rl = readline.createInterface({ input: process.stdin });

let nextSessionNum = 1;
const sessions = new Map();

function levelsForModel(modelId) {
  if (modelId === 'gemini-helium-no-thought') {
    return [];
  }
  if (modelId === 'gemini-4-neon') {
    return [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' }
    ];
  }
  return [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' },
    { value: 'xhigh', name: 'Extra' }
  ];
}

function buildLegacyModels(state) {
  return {
    currentModelId: `${state.modelId}-${state.thoughtLevel || 'high'}`,
    availableModels: [
      { modelId: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' },
      { modelId: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' },
      { modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
      { modelId: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
      { modelId: 'gemini-helium-medium', name: 'Gemini Helium (Medium)' },
      { modelId: 'gemini-helium-high', name: 'Gemini Helium (High)' },
      { modelId: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)' },
      { modelId: 'gemini-helium-no-thought', name: 'Gemini Helium Fast' }
    ]
  };
}

function buildConfigOptions(state) {
  const opts = [
    {
      id: 'model',
      category: 'model',
      currentValue: state.modelId,
      options: [
        { value: 'gemini-4-neon', name: 'Gemini Neon' },
        { value: 'gemini-helium', name: 'Gemini Helium' },
        { value: 'gemini-helium-no-thought', name: 'Gemini Helium Fast' }
      ]
    }
  ];
  const levels = levelsForModel(state.modelId);
  if (levels.length > 0) {
    opts.push({
      id: 'thought_level',
      category: 'thought_level',
      currentValue: state.thoughtLevel,
      options: levels
    });
  }
  return opts;
}

function emitConfigOptionUpdate(sid, state) {
  process.stdout.write(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sid,
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: buildConfigOptions(state)
      }
    }
  }) + '\n');
}

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  const { id, method, params } = msg;
  if (logPath && method) {
    fs.appendFileSync(logPath, JSON.stringify({ method, params }) + '\n');
  }
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n');
  } else if (method === 'session/new') {
    const sid = `remote-agy-${nextSessionNum++}`;
    const state = { modelId: 'gemini-4-neon', thoughtLevel: 'high' };
    sessions.set(sid, state);
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: sid,
        models: buildLegacyModels(state),
        configOptions: buildConfigOptions(state)
      }
    }) + '\n');
  } else if (method === 'session/set_config_option') {
    const sid = params.sessionId;
    const state = sessions.get(sid) || { modelId: 'gemini-4-neon', thoughtLevel: 'high' };
    if (params.configId === 'model') {
      state.modelId = params.value;
      if (levelsForModel(state.modelId).length === 0) {
        state.thoughtLevel = null;
      }
    } else if (params.configId === 'thought_level') {
      state.thoughtLevel = params.value;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { configOptions: buildConfigOptions(state) }
    }) + '\n');
    emitConfigOptionUpdate(sid, state);
  } else if (method === 'session/set_model') {
    const sid = params.sessionId;
    const state = sessions.get(sid) || { modelId: 'gemini-4-neon', thoughtLevel: 'high' };
    state.modelId = params.modelId;
    if (levelsForModel(state.modelId).length === 0) {
      state.thoughtLevel = null;
    }
    // Mirror real agy behavior: legacy session/set_model returns {} synchronously.
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
    setTimeout(() => emitConfigOptionUpdate(sid, state), 20);
  } else if (method === 'session/prompt') {
    const sid = params.sessionId;
    const state = sessions.get(sid) || { modelId: 'gemini-4-neon', thoughtLevel: 'high' };
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: `applied:${state.modelId}:${state.thoughtLevel ?? 'none'}`
          }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

const MOCK_SET_CONFIG_UNSUPPORTED_FALLBACK_JS: &str = r#"
const fs = require('fs');
const readline = require('readline');
const logPath = process.argv[1];
const rl = readline.createInterface({ input: process.stdin });

let modelId = 'model-a';

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  const { id, method, params } = msg;
  if (logPath && method) {
    fs.appendFileSync(logPath, JSON.stringify({ method, params }) + '\n');
  }
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'remote-fallback-1',
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: modelId,
            options: [
              { value: 'model-a', name: 'Model A' },
              { value: 'model-b', name: 'Model B' }
            ]
          }
        ]
      }
    }) + '\n');
  } else if (method === 'session/set_config_option') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Method not found: session/set_config_option' }
    }) + '\n');
  } else if (method === 'session/set_model') {
    modelId = params.modelId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
  } else if (method === 'session/prompt') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `fallback:${modelId}` }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

#[test]
fn acp_spawn_tool_schema_exposes_optional_thought_level() {
    let tools = McpServer::tool_definitions();
    let spawn = tools
        .as_array()
        .expect("tool definitions array")
        .iter()
        .find(|t| t["name"] == "acp_spawn")
        .expect("acp_spawn tool definition");

    let thought_prop = spawn
        .pointer("/inputSchema/properties/thoughtLevel")
        .expect("acp_spawn inputSchema.properties.thoughtLevel");
    assert_eq!(thought_prop["type"], Value::String("string".into()));
    let desc = thought_prop["description"]
        .as_str()
        .expect("thoughtLevel description");
    assert!(
        desc.contains("xhigh") && desc.contains("high"),
        "expected thoughtLevel description to mention example levels, got: {desc}"
    );

    let required = spawn
        .pointer("/inputSchema/required")
        .and_then(Value::as_array)
        .expect("acp_spawn required fields");
    assert!(
        !required.iter().any(|v| v.as_str() == Some("thoughtLevel")),
        "thoughtLevel must remain optional, got required: {required:?}"
    );
}

#[tokio::test]
async fn mcp_acp_spawn_applies_model_and_thought_level_on_first_handshake_with_dual_models_and_config_options(
) {
    let tmp = create_temp_dir("pulse-hub-mcp-spawn-thought-level");
    let cwd = tmp.to_string_lossy().to_string();
    let log_file = tmp.join("rpc.log");

    let (store, bus) = in_memory_bus();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok-thought".into(),
    ));
    pool.set_engine_command_override(
        "agy",
        "node",
        vec![
            "-e".into(),
            MOCK_AGY_DUAL_CONFIG_AGENT_JS.into(),
            log_file.to_string_lossy().to_string(),
        ],
    );
    let mcp = test_mcp_server_with_pool(
        &store,
        &bus,
        tmp.join("exports"),
        "tok-thought",
        pool.clone(),
    );

    // 1. Spawn without initialPrompt first to verify persisted SQLite record + live session state before handshake
    let resp_idle = call_mcp_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Worker Pre-Handshake",
            "engine": "agy",
            "cwd": cwd,
            "model": " gemini-helium ",
            "thoughtLevel": "  xhigh  "
        }),
    )
    .await;
    assert!(
        resp_idle.error.is_none(),
        "acp_spawn (idle) failed: {:?}",
        resp_idle.error
    );
    let sid_idle = spawned_session_id(&resp_idle);

    let stored_before = store
        .get_acp_session(&sid_idle)
        .expect("query stored session")
        .expect("session row exists");
    assert_eq!(stored_before.model_id.as_deref(), Some("gemini-helium"));
    assert_eq!(stored_before.thought_level.as_deref(), Some("xhigh"));

    let live_before = pool
        .session_status(&sid_idle)
        .await
        .expect("live session status");
    assert_eq!(live_before.model_id.as_deref(), Some("gemini-helium"));
    assert_eq!(live_before.thought_level.as_deref(), Some("xhigh"));

    // 2. Spawn with initialPrompt on dual models+configOptions engine:
    //    - default model `gemini-4-neon` only advertises low/medium/high
    //    - target model `gemini-helium` advertises low/medium/high/xhigh
    //    - `session/set_config_option(model=gemini-helium)` must run first and synchronously
    //      refresh `available_thought_levels` so `set_thought_level("xhigh")` succeeds on Turn 1!
    let resp_active = call_mcp_tool(
        &mcp,
        2,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Worker XHigh",
            "engine": "agy",
            "cwd": cwd,
            "model": "gemini-helium",
            "thoughtLevel": "xhigh",
            "initialPrompt": "report active config"
        }),
    )
    .await;
    assert!(
        resp_active.error.is_none(),
        "acp_spawn (active) failed: {:?}",
        resp_active.error
    );
    let sid_active = spawned_session_id(&resp_active);

    let reply = wait_for_assistant_reply_containing(
        &pool,
        &sid_active,
        "applied:gemini-helium:xhigh",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(
        reply.contains("applied:gemini-helium:xhigh"),
        "expected mock agent reply to confirm applied model & thoughtLevel, got: {reply}"
    );

    let rpc_log = std::fs::read_to_string(&log_file).expect("read rpc log");
    let model_cfg_pos = rpc_log
        .find("\"configId\":\"model\"")
        .expect("expected model set_config_option RPC in log");
    let thought_cfg_pos = rpc_log
        .find("\"configId\":\"thought_level\"")
        .expect("expected thought_level set_config_option RPC in log");
    assert!(
        model_cfg_pos < thought_cfg_pos,
        "expected model set_config_option before thought_level set_config_option, got:\n{rpc_log}"
    );
    assert!(
        rpc_log.contains("\"value\":\"gemini-helium\"") && rpc_log.contains("\"value\":\"xhigh\""),
        "expected both gemini-helium and xhigh in RPC log, got:\n{rpc_log}"
    );
    assert!(
        !rpc_log.contains("\"method\":\"session/set_model\""),
        "expected standard session/set_config_option to be preferred over legacy session/set_model when model configId is advertised, got:\n{rpc_log}"
    );

    let stored_after = store
        .get_acp_session(&sid_active)
        .expect("query stored active session")
        .expect("active session row");
    assert_eq!(stored_after.model.as_deref(), Some("gemini-helium"));
    assert_eq!(stored_after.model_id.as_deref(), Some("gemini-helium"));
    assert_eq!(stored_after.thought_level.as_deref(), Some("xhigh"));
    assert!(stored_after.thought_level_switch_supported);
    assert_eq!(stored_after.available_thought_levels.len(), 4);
    assert!(
        stored_after
            .available_models
            .iter()
            .any(|m| m.model_id == "gemini-helium")
            && !stored_after
                .available_models
                .iter()
                .any(|m| m.model_id == "gemini-helium-xhigh"),
        "expected canonical configOptions models instead of flattened legacy models, got: {:?}",
        stored_after.available_models
    );

    let live_after = pool
        .session_status(&sid_active)
        .await
        .expect("live active session status");
    assert_eq!(live_after.model_id.as_deref(), Some("gemini-helium"));
    assert_eq!(live_after.thought_level.as_deref(), Some("xhigh"));
    assert_eq!(live_after.thought_level_switch_supported, Some(true));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn mcp_acp_spawn_falls_back_to_legacy_set_model_when_set_config_option_is_unsupported() {
    let tmp = create_temp_dir("pulse-hub-mcp-spawn-model-fallback");
    let cwd = tmp.to_string_lossy().to_string();
    let log_file = tmp.join("rpc.log");

    let (store, bus) = in_memory_bus();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok-fallback".into(),
    ));
    pool.set_engine_command_override(
        "codex",
        "node",
        vec![
            "-e".into(),
            MOCK_SET_CONFIG_UNSUPPORTED_FALLBACK_JS.into(),
            log_file.to_string_lossy().to_string(),
        ],
    );
    let mcp = test_mcp_server_with_pool(
        &store,
        &bus,
        tmp.join("exports"),
        "tok-fallback",
        pool.clone(),
    );

    let resp = call_mcp_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Fallback Model Worker",
            "engine": "codex",
            "cwd": cwd,
            "model": "model-b",
            "initialPrompt": "check model"
        }),
    )
    .await;
    assert!(resp.error.is_none(), "spawn failed: {:?}", resp.error);
    let sid = spawned_session_id(&resp);

    let reply = wait_for_assistant_reply_containing(
        &pool,
        &sid,
        "fallback:model-b",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(reply.contains("fallback:model-b"));

    let rpc_log = std::fs::read_to_string(&log_file).expect("read rpc log");
    assert!(
        rpc_log.contains("\"method\":\"session/set_config_option\"")
            && rpc_log.contains("\"method\":\"session/set_model\"")
            && rpc_log.contains("\"modelId\":\"model-b\""),
        "expected set_config_option -> set_model fallback in RPC log, got:\n{rpc_log}"
    );
    let stored = store.get_acp_session(&sid).expect("get").expect("row");
    assert_eq!(stored.model_id.as_deref(), Some("model-b"));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn mcp_acp_spawn_preserves_default_behavior_when_thought_level_omitted_blank_or_unsupported()
{
    let tmp = create_temp_dir("pulse-hub-mcp-spawn-thought-default");
    let cwd = tmp.to_string_lossy().to_string();
    let log_file = tmp.join("rpc.log");

    let (store, bus) = in_memory_bus();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok-default".into(),
    ));
    pool.set_engine_command_override(
        "agy",
        "node",
        vec![
            "-e".into(),
            MOCK_AGY_DUAL_CONFIG_AGENT_JS.into(),
            log_file.to_string_lossy().to_string(),
        ],
    );
    let mcp = test_mcp_server_with_pool(
        &store,
        &bus,
        tmp.join("exports"),
        "tok-default",
        pool.clone(),
    );

    // 1. Omitted thoughtLevel
    let resp_omitted = call_mcp_tool(
        &mcp,
        10,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Worker Omitted",
            "engine": "agy",
            "cwd": cwd
        }),
    )
    .await;
    assert!(
        resp_omitted.error.is_none(),
        "omitted failed: {:?}",
        resp_omitted.error
    );
    let sid_omitted = spawned_session_id(&resp_omitted);
    assert_eq!(
        store
            .get_acp_session(&sid_omitted)
            .expect("get omitted")
            .expect("row")
            .thought_level,
        None
    );

    // 2. Blank whitespace thoughtLevel -> treated as None, uses engine default ('high') without set_config_option
    let resp_blank = call_mcp_tool(
        &mcp,
        11,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Worker Blank",
            "engine": "agy",
            "cwd": cwd,
            "thoughtLevel": "   ",
            "initialPrompt": "hello default"
        }),
    )
    .await;
    assert!(
        resp_blank.error.is_none(),
        "blank failed: {:?}",
        resp_blank.error
    );
    let sid_blank = spawned_session_id(&resp_blank);

    let blank_reply = wait_for_assistant_reply_containing(
        &pool,
        &sid_blank,
        "applied:gemini-4-neon:high",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(blank_reply.contains("applied:gemini-4-neon:high"));

    // 3. Unsupported thoughtLevel value -> does not block startup, falls back to engine default
    let resp_unknown = call_mcp_tool(
        &mcp,
        12,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Worker Unknown Level",
            "engine": "agy",
            "cwd": cwd,
            "thoughtLevel": "ultra_mega",
            "initialPrompt": "hello unknown"
        }),
    )
    .await;
    assert!(
        resp_unknown.error.is_none(),
        "unknown failed: {:?}",
        resp_unknown.error
    );
    let sid_unknown = spawned_session_id(&resp_unknown);

    let unknown_reply = wait_for_assistant_reply_containing(
        &pool,
        &sid_unknown,
        "applied:gemini-4-neon:high",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(unknown_reply.contains("applied:gemini-4-neon:high"));

    let stored_unknown = store
        .get_acp_session(&sid_unknown)
        .expect("get unknown")
        .expect("row");
    assert_eq!(stored_unknown.thought_level.as_deref(), Some("high"));

    // 4. Model without advertised thought levels -> does not block startup and settles to None
    let resp_no_support = call_mcp_tool(
        &mcp,
        13,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Worker No Thought Support",
            "engine": "agy",
            "cwd": cwd,
            "model": "gemini-helium-no-thought",
            "thoughtLevel": "xhigh",
            "initialPrompt": "hello unsupported model"
        }),
    )
    .await;
    assert!(
        resp_no_support.error.is_none(),
        "no_support failed: {:?}",
        resp_no_support.error
    );
    let sid_no_support = spawned_session_id(&resp_no_support);

    let no_support_reply = wait_for_assistant_reply_containing(
        &pool,
        &sid_no_support,
        "applied:gemini-helium-no-thought:none",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(no_support_reply.contains("applied:gemini-helium-no-thought:none"));

    let stored_no_support = store
        .get_acp_session(&sid_no_support)
        .expect("get no_support")
        .expect("row");
    assert_eq!(stored_no_support.thought_level, None);
    assert!(!stored_no_support.thought_level_switch_supported);

    let rpc_log = std::fs::read_to_string(&log_file).expect("read rpc log");
    assert!(
        !rpc_log.contains("\"configId\":\"thought_level\""),
        "expected no thought_level set_config_option RPC for blank/unknown/unsupported cases, got:\n{rpc_log}"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn e2e_real_agy_acp_spawn_applies_model_and_thought_level_on_first_handshake() {
    let Some(agy) = detect_available_agents()
        .into_iter()
        .find(|a| a.id == "agy" && a.installed)
    else {
        return; // Skip gracefully on CI where local agy CLI is not installed
    };

    let tmp = create_temp_dir("pulse-hub-real-agy-spawn-thought");
    let cwd = tmp.to_string_lossy().to_string();
    let token = "real-agy-spawn-thought-tok".to_string();
    let (store, bus) = in_memory_bus();
    let (addr, server_task) = spawn_mcp_http_server(
        store.clone(),
        bus.clone(),
        tmp.join("exports"),
        token.clone(),
    )
    .await;
    let mcp_url = format!("http://{addr}/mcp");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        mcp_url,
        token.clone(),
    ));
    let mcp = test_mcp_server_with_pool(&store, &bus, tmp.join("exports"), token, pool.clone());

    let resp = call_mcp_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Real AGY Helium XHigh",
            "engine": "agy",
            "cwd": cwd,
            "model": "gemini-helium",
            "thoughtLevel": "xhigh"
        }),
    )
    .await;
    assert!(resp.error.is_none(), "acp_spawn failed: {:?}", resp.error);
    let sid = spawned_session_id(&resp);

    // Connect without sending an LLM prompt and without re-supplying model/thought_level
    // to prove acp_spawn's persisted/live preferences are applied directly on first handshake.
    let status = timeout(
        Duration::from_secs(30),
        pool.connect_session_in_canvas(
            AcpSessionSpec {
                session_id: sid.clone(),
                canvas_id: DEFAULT_CANVAS_ID.into(),
                engine: "agy".into(),
                title: "Real AGY Helium XHigh".into(),
                command: Some(agy.command),
                args: agy.args,
                cwd: cwd.clone(),
                ..AcpSessionSpec::default()
            },
            Some(DEFAULT_CANVAS_ID),
        ),
    )
    .await
    .expect("real agy connect timeout")
    .expect("real agy connect failed");

    if status
        .available_models
        .iter()
        .any(|m| m.model_id == "gemini-helium")
    {
        assert_eq!(status.model_id.as_deref(), Some("gemini-helium"));
    }
    if status
        .available_thought_levels
        .iter()
        .any(|l| l.value == "xhigh")
    {
        assert_eq!(status.thought_level.as_deref(), Some("xhigh"));
    }

    let stored = store
        .get_acp_session(&sid)
        .expect("query stored real agy session")
        .expect("stored row");
    if stored
        .available_models
        .iter()
        .any(|m| m.model_id == "gemini-helium")
    {
        assert_eq!(stored.model.as_deref(), Some("gemini-helium"));
        assert_eq!(stored.model_id.as_deref(), Some("gemini-helium"));
    }
    if stored
        .available_thought_levels
        .iter()
        .any(|l| l.value == "xhigh")
    {
        assert_eq!(stored.thought_level.as_deref(), Some("xhigh"));
    }

    pool.shutdown_all().await;
    server_task.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}
