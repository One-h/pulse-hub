mod common;

use agent_workspace::{AcpSessionPool, McpServer};
use common::{
    call_mcp_tool, create_temp_dir, in_memory_bus, spawned_session_id, test_mcp_server_with_pool,
    wait_for_assistant_reply_containing,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

const MOCK_AGY_THOUGHT_LEVEL_AGENT_JS: &str = r#"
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
  return [
    { value: 'low', name: 'Low' },
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' },
    { value: 'xhigh', name: 'Extra High' }
  ];
}

function buildConfigOptions(state) {
  const opts = [
    {
      id: 'model',
      category: 'model',
      currentValue: state.modelId,
      options: [
        { value: 'gemini-neon', name: 'Gemini Neon' },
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
    const state = { modelId: 'gemini-neon', thoughtLevel: 'high' };
    sessions.set(sid, state);
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: sid,
        configOptions: buildConfigOptions(state)
      }
    }) + '\n');
  } else if (method === 'session/set_config_option') {
    const state = sessions.get(params.sessionId) || { modelId: 'gemini-neon', thoughtLevel: 'high' };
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
  } else if (method === 'session/set_model') {
    const state = sessions.get(params.sessionId) || { modelId: 'gemini-neon', thoughtLevel: 'high' };
    state.modelId = params.modelId;
    if (levelsForModel(state.modelId).length === 0) {
      state.thoughtLevel = null;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { configOptions: buildConfigOptions(state) }
    }) + '\n');
  } else if (method === 'session/prompt') {
    const sid = params.sessionId;
    const state = sessions.get(sid) || { modelId: 'gemini-neon', thoughtLevel: 'high' };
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
async fn mcp_acp_spawn_applies_model_and_thought_level_on_first_handshake() {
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
            MOCK_AGY_THOUGHT_LEVEL_AGENT_JS.into(),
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

    // 2. Spawn with initialPrompt so first handshake runs automatically and applies model + thoughtLevel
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
    assert!(
        rpc_log.contains("\"modelId\":\"gemini-helium\"")
            || (rpc_log.contains("\"configId\":\"model\"")
                && rpc_log.contains("\"value\":\"gemini-helium\"")),
        "expected model preference RPC in log, got:\n{rpc_log}"
    );
    assert!(
        rpc_log.contains("\"configId\":\"thought_level\"")
            && rpc_log.contains("\"value\":\"xhigh\""),
        "expected thought_level set_config_option RPC in log, got:\n{rpc_log}"
    );

    let stored_after = store
        .get_acp_session(&sid_active)
        .expect("query stored active session")
        .expect("active session row");
    assert_eq!(stored_after.model_id.as_deref(), Some("gemini-helium"));
    assert_eq!(stored_after.thought_level.as_deref(), Some("xhigh"));
    assert!(stored_after.thought_level_switch_supported);
    assert_eq!(stored_after.available_thought_levels.len(), 4);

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
            MOCK_AGY_THOUGHT_LEVEL_AGENT_JS.into(),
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
        "applied:gemini-neon:high",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(blank_reply.contains("applied:gemini-neon:high"));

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
        "applied:gemini-neon:high",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(unknown_reply.contains("applied:gemini-neon:high"));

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
