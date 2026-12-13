use agent_workspace::{
    parse_thought_level_snapshot, AcpSessionPool, AcpSessionSpec, ACP_DRAWER_SESSION_ID,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    AcpModelOption, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus,
    AcpThoughtLevelOption, DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;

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
fn parse_thought_level_snapshot_accepts_effort_and_thinking_level_while_excluding_model_and_mode() {
    for alias in ["effort", "EFFORT", "thinking_level", "Thinking_Level"] {
        let payload = json!({
            "configOptions": [
                {
                    "id": alias,
                    "currentValue": "high",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "medium", "name": "Medium" },
                        { "value": "high", "name": "High" }
                    ]
                }
            ]
        });
        let snap = parse_thought_level_snapshot(&payload)
            .unwrap_or_else(|| panic!("expected alias {alias} to parse"));
        assert_eq!(snap.thought_level_config_id.as_deref(), Some(alias));
        assert_eq!(snap.current_thought_level.as_deref(), Some("high"));
        let opts = snap
            .available_thought_levels
            .expect("thought level options");
        assert_eq!(opts.len(), 3);
        assert_eq!(opts[2].value, "high");
    }

    for excluded_category in ["model", "MODEL", "mode", "Mode"] {
        for alias in ["effort", "thinking_level"] {
            let excluded_payload = json!({
                "configOptions": [
                    {
                        "id": alias,
                        "category": excluded_category,
                        "currentValue": "fast",
                        "options": [
                            { "value": "fast", "name": "Fast" }
                        ]
                    }
                ]
            });
            assert!(
                parse_thought_level_snapshot(&excluded_payload).is_none(),
                "category={excluded_category} must prevent alias {alias} from matching thought level"
            );
        }
    }
}

#[tokio::test]
async fn probe_engine_capabilities_uses_fast_path_for_live_and_stored_sessions() {
    let (store, bus) = test_bus();
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-probe-fastpath-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let cwd = dir.to_string_lossy().to_string();

    let mut stored_rec = make_session_record("sess-stored-codex", "codex", &cwd);
    stored_rec.model_id = Some("gpt-5.4".into());
    stored_rec.available_models = vec![
        AcpModelOption {
            model_id: "gpt-5.4".into(),
            name: "GPT-5.4".into(),
            description: None,
        },
        AcpModelOption {
            model_id: "gpt-5.4-mini".into(),
            name: "GPT-5.4 Mini".into(),
            description: None,
        },
    ];
    stored_rec.thought_level = Some("medium".into());
    stored_rec.available_thought_levels = vec![
        AcpThoughtLevelOption {
            value: "low".into(),
            name: "Low".into(),
            description: None,
        },
        AcpThoughtLevelOption {
            value: "medium".into(),
            name: "Medium".into(),
            description: None,
        },
    ];
    stored_rec.thought_level_switch_supported = true;
    store
        .upsert_acp_session(&stored_rec)
        .expect("seed stored session");

    let pool = AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    );
    // Point command at an invalid binary to prove fast path never spawns a process.
    pool.set_engine_command_override("codex", "/nonexistent/binary", vec![]);

    // 1. Store-backed fast path
    let store_probe = pool
        .probe_engine_capabilities("codex", Some(&cwd))
        .await
        .expect("store fast path probe");
    assert_eq!(store_probe.engine, "codex");
    assert_eq!(store_probe.available_models.len(), 2);
    assert_eq!(store_probe.current_model_id.as_deref(), Some("gpt-5.4"));
    assert_eq!(store_probe.available_thought_levels.len(), 2);
    assert_eq!(store_probe.current_thought_level.as_deref(), Some("medium"));
    assert_eq!(pool.active_host_count(), 0);

    // 2. Live in-memory session fast path
    pool.set_engine_command_override("claude", "/nonexistent/binary", vec![]);
    let mut live_rec = make_session_record("sess-live-claude", "claude", &cwd);
    live_rec.model_id = Some("claude-sonnet-4-5".into());
    live_rec.available_models = vec![AcpModelOption {
        model_id: "claude-sonnet-4-5".into(),
        name: "Claude Sonnet 4.5".into(),
        description: None,
    }];
    live_rec.thought_level = Some("high".into());
    live_rec.available_thought_levels = vec![AcpThoughtLevelOption {
        value: "high".into(),
        name: "High".into(),
        description: None,
    }];
    live_rec.thought_level_switch_supported = true;
    store.upsert_acp_session(&live_rec).expect("seed live rec");
    pool.hydrate_from_store().await;

    let live_probe = pool
        .probe_engine_capabilities("claude", Some(&cwd))
        .await
        .expect("live fast path probe");
    assert_eq!(live_probe.engine, "claude");
    assert_eq!(live_probe.available_models.len(), 1);
    assert_eq!(
        live_probe.current_model_id.as_deref(),
        Some("claude-sonnet-4-5")
    );
    assert_eq!(live_probe.available_thought_levels.len(), 1);
    assert_eq!(live_probe.current_thought_level.as_deref(), Some("high"));
    assert_eq!(pool.active_host_count(), 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn probe_engine_capabilities_cold_probes_and_reclaims_idle_host() {
    let (store, bus) = test_bus();
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-probe-cold-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let cwd = dir.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
const mode = process.argv[1] || 'ok';

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
    }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    if (mode === 'fail') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'probe error' }
      }) + '\n');
      return;
    }
    const thoughtConfigId = mode === 'thinking_level' ? 'thinking_level' : 'effort';
    const configOptions = mode === 'no_thought'
      ? []
      : [{
          id: thoughtConfigId,
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' }
          ]
        }];
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'probe-remote-' + mode,
        models: {
          currentModelId: 'claude-sonnet-4-5',
          availableModels: [
            { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
            { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' }
          ]
        },
        configOptions
      }
    }) + '\n');
    return;
  }
  if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: 'Method not found' }
    }) + '\n');
  }
});
"#;

    let pool = AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    );
    pool.set_engine_command_override(
        "claude",
        "node",
        vec!["-e".into(), mock_agent_js.into(), "effort".into()],
    );
    pool.set_engine_command_override(
        "opencode",
        "node",
        vec!["-e".into(), mock_agent_js.into(), "thinking_level".into()],
    );
    pool.set_engine_command_override(
        "agy",
        "node",
        vec!["-e".into(), mock_agent_js.into(), "no_thought".into()],
    );
    pool.set_engine_command_override(
        "dsh",
        "node",
        vec!["-e".into(), mock_agent_js.into(), "fail".into()],
    );

    // 1. Cold probe with `effort` alias returns models + thought levels and leaves 0 active hosts
    let claude_probe = pool
        .probe_engine_capabilities("claude", Some(&cwd))
        .await
        .expect("cold claude probe");
    assert_eq!(claude_probe.engine, "claude");
    assert_eq!(
        claude_probe.current_model_id.as_deref(),
        Some("claude-sonnet-4-5")
    );
    assert_eq!(claude_probe.available_models.len(), 2);
    assert_eq!(
        claude_probe.current_thought_level.as_deref(),
        Some("medium")
    );
    assert_eq!(claude_probe.available_thought_levels.len(), 3);
    assert_eq!(
        pool.active_host_count(),
        0,
        "idle host spawned solely for probe must be reclaimed immediately"
    );

    // 2. Cold probe with `thinking_level` alias returns models + thought levels and leaves 0 hosts
    let opencode_probe = pool
        .probe_engine_capabilities("opencode", Some(&cwd))
        .await
        .expect("cold opencode probe");
    assert_eq!(opencode_probe.available_thought_levels.len(), 3);
    assert_eq!(pool.active_host_count(), 0);

    // 3. Cold probe with empty thought levels returns models and empty thought levels
    let agy_probe = pool
        .probe_engine_capabilities("agy", Some(&cwd))
        .await
        .expect("cold agy probe");
    assert_eq!(agy_probe.available_models.len(), 2);
    assert!(agy_probe.available_thought_levels.is_empty());
    assert_eq!(pool.active_host_count(), 0);

    // 4. Failed cold probe also reclaims its idle host cleanly
    let dsh_err = pool
        .probe_engine_capabilities("dsh", Some(&cwd))
        .await
        .expect_err("dsh probe should fail");
    assert!(dsh_err.to_string().contains("probe error"));
    assert_eq!(pool.active_host_count(), 0);

    // 5. If an active session IS connected on the shared host, probing preserves that host
    pool.connect_session(AcpSessionSpec {
        session_id: "active-opencode".into(),
        engine: "opencode".into(),
        title: "OpenCode".into(),
        cwd: cwd.clone(),
        interactive_permissions: false,
        permission_mode: AcpPermissionMode::AutoSession,
        ..AcpSessionSpec::default()
    })
    .await
    .expect("connect active opencode");
    assert_eq!(pool.active_host_count(), 1);
    let _ = pool
        .probe_engine_capabilities("opencode", Some(&cwd))
        .await
        .expect("probe while session connected");
    assert_eq!(
        pool.active_host_count(),
        1,
        "probe must not tear down shared host with active sessions"
    );

    pool.shutdown_all().await;
    assert_eq!(pool.active_host_count(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}
