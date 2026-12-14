use agent_workspace::{AcpSessionPool, AcpSessionSpec};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::ipc::AcpEvent;
use hub_store::StateStore;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;

fn test_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

fn make_initial_session_record(
    session_id: &str,
    engine: &str,
    cwd: &str,
    model_id: Option<&str>,
    thought_level: Option<&str>,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        title: format!("{engine} · init"),
        engine: engine.to_string(),
        command: None,
        args: Vec::new(),
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: model_id.map(ToString::to_string),
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: model_id.map(ToString::to_string),
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: thought_level.map(ToString::to_string),
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: Some(0),
        has_more_history: Some(false),
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1000,
        updated_at: 1000,
    }
}

const MOCK_INITIAL_CONFIG_AGENT_JS: &str = r#"
const fs = require('fs');
const readline = require('readline');
const logPath = process.argv[1];
const rl = readline.createInterface({ input: process.stdin });

let modelId = 'gpt-5.4';
let thoughtLevel = 'medium';

function levelsForModel(m) {
  if (m === 'gpt-5.4-mini') {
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
    { value: 'xhigh', name: 'Extra High' }
  ];
}

function buildConfigOptions() {
  return [
    {
      id: 'model',
      category: 'model',
      currentValue: modelId,
      options: [
        { value: 'gpt-5.4', name: 'GPT-5.4' },
        { value: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' }
      ]
    },
    {
      id: 'reasoning_effort',
      category: 'thought_level',
      currentValue: thoughtLevel,
      options: levelsForModel(modelId)
    }
  ];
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
        sessionId: 'remote-init-1',
        configOptions: buildConfigOptions()
      }
    }) + '\n');
  } else if (method === 'session/set_config_option') {
    if (params.configId === 'model') {
      modelId = params.value;
    } else if (params.configId === 'reasoning_effort') {
      thoughtLevel = params.value;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { configOptions: buildConfigOptions() }
    }) + '\n');
  } else if (method === 'session/set_model') {
    modelId = params.modelId;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { configOptions: buildConfigOptions() }
    }) + '\n');
  } else if (method === 'session/prompt') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'remote-init-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `applied:${modelId}:${thoughtLevel}` }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

#[tokio::test]
async fn applies_initial_model_id_and_thought_level_on_first_session_start() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-initial-model-thought-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let log_file = dir.join("rpc.log");

    let (store, bus) = test_bus();
    let rec = make_initial_session_record(
        "sess-init-pref",
        "codex",
        &dir.to_string_lossy(),
        Some("gpt-5.4-mini"),
        Some("high"),
    );
    store
        .upsert_acp_session(&rec)
        .expect("persist initial session record");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    let mut events_rx = pool.subscribe();

    // Mirror acp_create_session command: register session with initial model_id + thought_level
    pool.register_session_in_canvas(
        AcpSessionSpec {
            session_id: rec.session_id.clone(),
            canvas_id: rec.canvas_id.clone(),
            engine: rec.engine.clone(),
            title: rec.title.clone(),
            command: Some("node".into()),
            args: vec![
                "-e".into(),
                MOCK_INITIAL_CONFIG_AGENT_JS.into(),
                log_file.to_string_lossy().to_string(),
            ],
            cwd: rec.cwd.clone(),
            model_id: rec.model_id.clone(),
            thought_level: rec.thought_level.clone(),
            ..AcpSessionSpec::default()
        },
        Some(DEFAULT_CANVAS_ID),
    )
    .await;

    // First prompt establishes the ACP session and must apply initial model + thought level before prompting
    pool.prompt_session("sess-init-pref", "hello")
        .await
        .expect("prompt session with initial preferences");

    let rpc_log = std::fs::read_to_string(&log_file).expect("read rpc log");
    assert!(
        rpc_log.contains("\"value\":\"gpt-5.4-mini\"")
            || rpc_log.contains("\"modelId\":\"gpt-5.4-mini\""),
        "expected initial model preference RPC in log, got:\n{rpc_log}"
    );
    assert!(
        rpc_log.contains("\"configId\":\"reasoning_effort\"")
            && rpc_log.contains("\"value\":\"high\""),
        "expected initial thought_level preference RPC in log, got:\n{rpc_log}"
    );

    let stored = store
        .get_acp_session("sess-init-pref")
        .expect("load stored")
        .expect("row exists");
    assert_eq!(stored.model_id.as_deref(), Some("gpt-5.4-mini"));
    assert_eq!(stored.thought_level.as_deref(), Some("high"));

    let mut saw_meta = false;
    while let Ok(Ok(ev)) = timeout(Duration::from_millis(80), events_rx.recv()).await {
        if ev.session_id == "sess-init-pref" {
            if let AcpEvent::SessionMetaUpdated {
                model_id: Some(ref mid),
                thought_level: Some(ref tl),
                ..
            } = ev.event
            {
                if mid == "gpt-5.4-mini" && tl == "high" {
                    saw_meta = true;
                    break;
                }
            }
        }
    }
    assert!(
        saw_meta,
        "expected SessionMetaUpdated event with applied initial model_id and thought_level"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn ignores_unknown_initial_preferences_and_stays_compatible_when_omitted() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-initial-fallback-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let log_default = dir.join("rpc-default.log");
    let log_stale = dir.join("rpc-stale.log");

    let (store, bus) = test_bus();
    let rec_default =
        make_initial_session_record("sess-default", "codex", &dir.to_string_lossy(), None, None);
    let rec_stale = make_initial_session_record(
        "sess-stale",
        "codex",
        &dir.to_string_lossy(),
        Some("non-existent-model"),
        Some("non-existent-level"),
    );
    store
        .upsert_acp_session(&rec_default)
        .expect("seed default");
    store.upsert_acp_session(&rec_stale).expect("seed stale");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    for (rec, log_path) in [(&rec_default, &log_default), (&rec_stale, &log_stale)] {
        pool.register_session_in_canvas(
            AcpSessionSpec {
                session_id: rec.session_id.clone(),
                canvas_id: rec.canvas_id.clone(),
                engine: rec.engine.clone(),
                title: rec.title.clone(),
                command: Some("node".into()),
                args: vec![
                    "-e".into(),
                    MOCK_INITIAL_CONFIG_AGENT_JS.into(),
                    log_path.to_string_lossy().to_string(),
                ],
                cwd: rec.cwd.clone(),
                model_id: rec.model_id.clone(),
                thought_level: rec.thought_level.clone(),
                ..AcpSessionSpec::default()
            },
            Some(DEFAULT_CANVAS_ID),
        )
        .await;
    }

    pool.prompt_session("sess-default", "hi")
        .await
        .expect("default session prompt");
    pool.prompt_session("sess-stale", "hi")
        .await
        .expect("stale preference session prompt should gracefully fall back");

    let default_log = std::fs::read_to_string(&log_default).expect("read default log");
    assert!(
        !default_log.contains("session/set_config_option")
            && !default_log.contains("session/set_model"),
        "expected no extra config RPCs when initial preferences are omitted, got:\n{default_log}"
    );
    let stale_log = std::fs::read_to_string(&log_stale).expect("read stale log");
    assert!(
        !stale_log.contains("non-existent-model") && !stale_log.contains("non-existent-level"),
        "expected unknown cached preferences to be skipped cleanly, got:\n{stale_log}"
    );

    let stored_stale = store
        .get_acp_session("sess-stale")
        .expect("load stale")
        .expect("row");
    assert_eq!(stored_stale.model_id.as_deref(), Some("gpt-5.4"));
    assert_eq!(stored_stale.thought_level.as_deref(), Some("medium"));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}
