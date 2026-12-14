use agent_workspace::{
    parse_thought_level_snapshot, AcpSessionPool, AcpSessionSpec, ACP_DRAWER_SESSION_ID,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpThoughtLevelOption,
    DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::ipc::AcpEvent;
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;

fn test_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

fn make_session_record(session_id: &str, engine: &str, cwd: &str) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        title: format!("{engine} · test"),
        engine: engine.to_string(),
        command: None,
        args: Vec::new(),
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible: session_id != ACP_DRAWER_SESSION_ID,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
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
        created_at: 1000,
        updated_at: 1000,
    }
}

#[test]
fn parses_thought_level_category_grouped_options_and_aliases() {
    // 1. Priority match by category == "thought_level" (case-insensitive) + grouped options
    let grouped_payload = json!({
        "configOptions": [
            {
                "id": "model",
                "category": "model",
                "currentValue": "claude-sonnet-4-5",
                "options": [
                    { "value": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5" }
                ]
            },
            {
                "id": "thinking_effort_custom",
                "category": "THOUGHT_LEVEL",
                "currentValue": "high",
                "options": [
                    {
                        "group": "Standard",
                        "options": [
                            { "value": "low", "name": "Low", "description": "Fast responses" },
                            { "value": "medium", "name": "Medium" }
                        ]
                    },
                    {
                        "group": "Deep",
                        "options": [
                            { "value": "high", "name": "High", "description": "Deep reasoning" },
                            { "value": "max", "name": "Max" }
                        ]
                    }
                ]
            }
        ]
    });

    let parsed =
        parse_thought_level_snapshot(&grouped_payload).expect("parse grouped thought_level");
    assert_eq!(
        parsed.thought_level_config_id.as_deref(),
        Some("thinking_effort_custom")
    );
    assert_eq!(parsed.current_thought_level.as_deref(), Some("high"));
    let opts = parsed.available_thought_levels.expect("available options");
    assert_eq!(opts.len(), 4);
    assert_eq!(
        opts[0],
        AcpThoughtLevelOption {
            value: "low".into(),
            name: "Low".into(),
            description: Some("Fast responses".into()),
        }
    );
    assert_eq!(opts[3].value, "max");
    assert_eq!(opts[3].name, "Max");

    // 2. Fallback alias matching without `category` for all documented aliases
    for alias in [
        "thought_level",
        "reasoning_effort",
        "reasoningEffort",
        "thinking_effort",
        "thinking",
    ] {
        let alias_payload = json!({
            "configOptions": [
                {
                    "id": alias,
                    "currentValue": "medium",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "medium", "name": "Medium" },
                        { "value": "xhigh", "name": "Extra High" }
                    ]
                }
            ]
        });
        let snap = parse_thought_level_snapshot(&alias_payload)
            .unwrap_or_else(|| panic!("expected alias {alias} to parse"));
        assert_eq!(snap.thought_level_config_id.as_deref(), Some(alias));
        assert_eq!(snap.current_thought_level.as_deref(), Some("medium"));
        assert_eq!(snap.available_thought_levels.expect("opts").len(), 3);
    }

    // 3. Unrelated configOptions (e.g. only model/mode) return None
    let no_thought = json!({
        "configOptions": [
            {
                "id": "model",
                "category": "model",
                "currentValue": "agy-default",
                "options": [{ "value": "agy-default", "name": "AGY Default" }]
            },
            {
                "id": "theme",
                "currentValue": "dark",
                "options": [{ "value": "dark", "name": "Dark" }]
            }
        ]
    });
    assert!(parse_thought_level_snapshot(&no_thought).is_none());
}

#[test]
fn state_store_persists_thought_level_across_reopen() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-thought-level-store-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let db_path = dir.join("sessions.db");

    let store1 = StateStore::open_file(&db_path).expect("open store");
    let rec = make_session_record("sess-persist", "codex", &dir.to_string_lossy());
    store1.upsert_acp_session(&rec).expect("seed row");

    let levels = vec![
        AcpThoughtLevelOption {
            value: "low".into(),
            name: "Low".into(),
            description: None,
        },
        AcpThoughtLevelOption {
            value: "high".into(),
            name: "High".into(),
            description: Some("Deep analysis".into()),
        },
    ];
    assert!(store1
        .update_acp_session_thought_level("sess-persist", Some("high"), &levels, true, 200)
        .expect("persist thought level"));
    drop(store1);

    let store2 = StateStore::open_file(&db_path).expect("reopen store");
    let reloaded = store2
        .get_acp_session("sess-persist")
        .expect("reload row")
        .expect("row exists");
    assert_eq!(reloaded.thought_level.as_deref(), Some("high"));
    assert_eq!(reloaded.available_thought_levels, levels);
    assert!(reloaded.thought_level_switch_supported);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn live_thought_level_switching_config_updates_model_refresh_and_reconnect_restore() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-thought-level-e2e-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let log_file = dir.join("rpc.log");

    let mock_agent_js = r#"
const fs = require('fs');
const readline = require('readline');
const logPath = process.argv[1];
const rl = readline.createInterface({ input: process.stdin });

let modelId = 'gpt-5.4';
let thoughtLevel = 'medium';

function levelsForModel(m) {
  if (m === 'gpt-5.4-fast') {
    return null; // model with no reasoning options
  }
  if (m === 'gpt-5.4-mini') {
    return [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' }
    ];
  }
  return [
    {
      group: 'Balanced',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' }
      ]
    },
    {
      group: 'Intensive',
      options: [
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra High' }
      ]
    }
  ];
}

function buildConfigOptions() {
  const opts = [
    {
      id: 'model',
      category: 'model',
      currentValue: modelId,
      options: [
        { value: 'gpt-5.4', name: 'GPT-5.4' },
        { value: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
        { value: 'gpt-5.4-fast', name: 'GPT-5.4 Fast' }
      ]
    }
  ];
  const tl = levelsForModel(modelId);
  if (tl) {
    opts.push({
      id: 'reasoning_effort',
      category: 'thought_level',
      currentValue: thoughtLevel,
      options: tl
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
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'remote-tl-1',
        configOptions: buildConfigOptions()
      }
    }) + '\n');
  } else if (method === 'session/set_config_option') {
    if (params.configId === 'reasoning_effort') {
      thoughtLevel = params.value;
    } else if (params.configId === 'model') {
      modelId = params.value;
      if (modelId === 'gpt-5.4-mini' && !['low', 'medium'].includes(thoughtLevel)) {
        thoughtLevel = 'medium';
      }
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { configOptions: buildConfigOptions() }
    }) + '\n');
  } else if (method === 'session/set_model') {
    modelId = params.modelId;
    if (modelId === 'gpt-5.4-mini' && !['low', 'medium'].includes(thoughtLevel)) {
      thoughtLevel = 'medium';
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { configOptions: buildConfigOptions() }
    }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text || '';
    if (promptText.trim().endsWith('PUSH_CONFIG_UPDATE')) {
      thoughtLevel = 'high';
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'remote-tl-1',
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: buildConfigOptions()
          }
        }
      }) + '\n');
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'remote-tl-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `model=${modelId};thought=${thoughtLevel}` }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let (store, bus) = test_bus();
    let rec = make_session_record("sess-tl", "codex", &dir.to_string_lossy());
    store.upsert_acp_session(&rec).expect("seed session record");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    let mut events_rx = pool.subscribe();

    // 1. Connect and verify initial grouped thought_level snapshot + SQLite persistence
    let status = pool
        .connect_session(AcpSessionSpec {
            session_id: "sess-tl".into(),
            engine: "codex".into(),
            title: "Codex · test".into(),
            command: Some("node".into()),
            args: vec![
                "-e".into(),
                mock_agent_js.into(),
                log_file.to_string_lossy().to_string(),
            ],
            cwd: dir.to_string_lossy().to_string(),
            interactive_permissions: true,
            ..AcpSessionSpec::default()
        })
        .await
        .expect("connect codex mock");

    assert_eq!(status.thought_level.as_deref(), Some("medium"));
    assert_eq!(status.available_thought_levels.len(), 4);
    assert_eq!(status.thought_level_switch_supported, Some(true));

    let stored = store
        .get_acp_session("sess-tl")
        .expect("get stored")
        .expect("row");
    assert_eq!(stored.thought_level.as_deref(), Some("medium"));
    assert_eq!(stored.available_thought_levels.len(), 4);
    assert!(stored.thought_level_switch_supported);

    // 2. Live switch thought level -> calls session/set_config_option + persists + emits event
    let set_res = pool
        .set_session_thought_level("sess-tl", "xhigh")
        .await
        .expect("set thought level live");
    assert!(set_res.supported);
    assert!(set_res.applied_live);
    assert_eq!(set_res.current_thought_level.as_deref(), Some("xhigh"));

    let stored_after_set = store
        .get_acp_session("sess-tl")
        .expect("get stored")
        .expect("row");
    assert_eq!(stored_after_set.thought_level.as_deref(), Some("xhigh"));

    // Verify SessionMetaUpdated event carried thoughtLevel = "xhigh"
    let mut saw_xhigh_event = false;
    while let Ok(Ok(ev)) = timeout(Duration::from_millis(80), events_rx.recv()).await {
        if ev.session_id == "sess-tl" {
            if let AcpEvent::SessionMetaUpdated {
                thought_level: Some(ref tl),
                ..
            } = ev.event
            {
                if tl == "xhigh" {
                    saw_xhigh_event = true;
                    break;
                }
            }
        }
    }
    assert!(
        saw_xhigh_event,
        "expected SessionMetaUpdated event with thoughtLevel=xhigh"
    );

    // 3. Push real-time config_option_update notification from agent -> updates state & SQLite
    pool.prompt_session("sess-tl", "PUSH_CONFIG_UPDATE")
        .await
        .expect("prompt triggering config_option_update");

    // Allow forwarder task to flush SessionMetaUpdated from config_option_update
    tokio::time::sleep(Duration::from_millis(60)).await;
    let after_push = store
        .get_acp_session("sess-tl")
        .expect("get stored")
        .expect("row");
    assert_eq!(after_push.thought_level.as_deref(), Some("high"));

    // 4. Switch model to gpt-5.4-mini -> refreshed configOptions narrows thought levels to [low, medium]
    let model_res = pool
        .set_session_model("sess-tl", "gpt-5.4-mini")
        .await
        .expect("switch to gpt-5.4-mini");
    assert!(model_res.supported);
    let after_mini = store
        .get_acp_session("sess-tl")
        .expect("get stored")
        .expect("row");
    assert_eq!(after_mini.model_id.as_deref(), Some("gpt-5.4-mini"));
    assert_eq!(after_mini.thought_level.as_deref(), Some("medium"));
    assert_eq!(after_mini.available_thought_levels.len(), 2);
    assert!(after_mini.thought_level_switch_supported);

    // 5. Switch model to gpt-5.4-fast (no reasoning options) -> clears available_thought_levels
    let fast_res = pool
        .set_session_model("sess-tl", "gpt-5.4-fast")
        .await
        .expect("switch to gpt-5.4-fast");
    assert!(fast_res.supported);
    let after_fast = store
        .get_acp_session("sess-tl")
        .expect("get stored")
        .expect("row");
    assert_eq!(after_fast.thought_level, None);
    assert!(after_fast.available_thought_levels.is_empty());
    assert!(!after_fast.thought_level_switch_supported);

    // 6. Switch back to gpt-5.4, disconnect, set thought level offline, then reconnect and verify auto-apply!
    let _ = pool
        .set_session_model("sess-tl", "gpt-5.4")
        .await
        .expect("switch back to gpt-5.4");
    assert!(pool
        .disconnect_session("sess-tl")
        .await
        .expect("disconnect"));

    let offline_res = pool
        .set_session_thought_level("sess-tl", "xhigh")
        .await
        .expect("set thought level offline");
    assert!(offline_res.supported);
    assert!(!offline_res.applied_live);
    assert_eq!(offline_res.current_thought_level.as_deref(), Some("xhigh"));

    // Clear RPC log before reconnecting to assert reconnect sends session/set_config_option("xhigh")
    std::fs::write(&log_file, "").expect("truncate log");
    pool.prompt_session("sess-tl", "VERIFY_RECONNECT")
        .await
        .expect("prompt after reconnect");

    let rpc_log = std::fs::read_to_string(&log_file).expect("read rpc log");
    assert!(
        rpc_log.contains("\"method\":\"session/set_config_option\"")
            && rpc_log.contains("\"configId\":\"reasoning_effort\"")
            && rpc_log.contains("\"value\":\"xhigh\""),
        "expected reconnect to auto-apply persisted thought_level via session/set_config_option, got:\n{rpc_log}"
    );
    let reconnected_rec = store
        .get_acp_session("sess-tl")
        .expect("get stored")
        .expect("row");
    assert_eq!(reconnected_rec.thought_level.as_deref(), Some("xhigh"));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn agent_without_thought_level_keeps_empty_options_and_drawer_supports_switching() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-thought-level-agy-drawer-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");

    let agy_mock_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-agy-1' } }) + '\n');
  }
});
"#;

    let drawer_mock_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let level = 'medium';
rl.on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'remote-drawer-tl',
        configOptions: [
          {
            id: 'reasoning_effort',
            currentValue: level,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    }) + '\n');
  } else if (method === 'session/set_config_option') {
    level = params.value;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
  }
});
"#;

    let (store, bus) = test_bus();
    let agy_rec = make_session_record("sess-agy", "agy", &dir.to_string_lossy());
    store.upsert_acp_session(&agy_rec).expect("seed agy");
    let drawer_rec = make_session_record(ACP_DRAWER_SESSION_ID, "claude", &dir.to_string_lossy());
    store.upsert_acp_session(&drawer_rec).expect("seed drawer");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    // AGY agent: zero thought levels, unsupported when queried
    let agy_info = pool
        .connect_session(AcpSessionSpec {
            session_id: "sess-agy".into(),
            engine: "agy".into(),
            title: "AGY · test".into(),
            command: Some("node".into()),
            args: vec!["-e".into(), agy_mock_js.into()],
            cwd: dir.to_string_lossy().to_string(),
            interactive_permissions: true,
            ..AcpSessionSpec::default()
        })
        .await
        .expect("connect agy");
    assert_eq!(agy_info.thought_level, None);
    assert!(agy_info.available_thought_levels.is_empty());
    assert_eq!(agy_info.thought_level_switch_supported, Some(false));

    let agy_set = pool
        .set_session_thought_level("sess-agy", "high")
        .await
        .expect("agy set thought level");
    assert!(!agy_set.supported);
    assert!(!agy_set.applied_live);

    // Drawer session (`acp-drawer`) with alias `reasoning_effort` (no `category` field)
    let drawer_info = pool
        .connect_session(AcpSessionSpec {
            session_id: ACP_DRAWER_SESSION_ID.into(),
            engine: "claude".into(),
            title: "Claude · drawer".into(),
            command: Some("node".into()),
            args: vec!["-e".into(), drawer_mock_js.into()],
            cwd: dir.to_string_lossy().to_string(),
            interactive_permissions: true,
            ..AcpSessionSpec::default()
        })
        .await
        .expect("connect drawer");
    assert_eq!(drawer_info.thought_level.as_deref(), Some("medium"));
    assert_eq!(drawer_info.available_thought_levels.len(), 3);
    assert_eq!(drawer_info.thought_level_switch_supported, Some(true));

    let drawer_set = pool
        .set_session_thought_level(ACP_DRAWER_SESSION_ID, "high")
        .await
        .expect("set drawer thought level");
    assert!(drawer_set.supported);
    assert!(drawer_set.applied_live);
    assert_eq!(drawer_set.current_thought_level.as_deref(), Some("high"));

    let stored_drawer = store
        .get_acp_session(ACP_DRAWER_SESSION_ID)
        .expect("get drawer")
        .expect("drawer row");
    assert_eq!(stored_drawer.thought_level.as_deref(), Some("high"));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}
