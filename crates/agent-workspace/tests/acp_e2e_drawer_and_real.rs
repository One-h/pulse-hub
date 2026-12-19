mod common;

use agent_workspace::{
    detect_available_agents, AcpAgentConfig, AcpClient, AcpDrawerEnsureParams, AcpError,
    AcpSessionConfigPatch, AcpSessionPool, AcpSessionSpec, AcpSpawnParams, ACP_DRAWER_SESSION_ID,
};
use common::{
    create_temp_dir, file_bus, in_memory_bus, make_acp_card, make_node_session_spec,
    spawn_mcp_http_server, wait_for_assistant_reply_containing,
};
use core_bus::EventBus;
use hub_app::{compute_auto_layout_for_canvas, AutoLayoutStrategy};
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::desktop::{DefaultAcpPermissionMode, DesktopSettings};
use hub_contracts::ipc::AcpEvent;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

async fn run_real_agent_handshake_test(agent_id: &str) {
    let agents = detect_available_agents();
    let Some(agent) = agents.into_iter().find(|a| a.id == agent_id && a.installed) else {
        return; // Skip gracefully on CI where this local CLI isn't installed
    };

    let (store, bus) = in_memory_bus();
    let token = format!("real-{agent_id}-tok");
    let export_dir = std::env::temp_dir().join(format!("pulse-hub-{agent_id}-exports"));
    let (addr, _server_task) = spawn_mcp_http_server(store, bus, export_dir, token.clone()).await;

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
async fn e2e_acp_drawer_connect_applies_and_switches_permission_modes_including_back_to_ask() {
    let tmp_root = create_temp_dir("pulse-hub-test-drawer-perm");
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

    let (store, bus) = in_memory_bus();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    // 1. Connect drawer in AutoSession
    let info_auto = pool
        .connect_session_in_canvas(
            AcpSessionSpec {
                canvas_id: "default".into(),
                interactive_permissions: false,
                permission_mode: AcpPermissionMode::AutoSession,
                ..make_node_session_spec(
                    ACP_DRAWER_SESSION_ID,
                    "claude",
                    "ACP Drawer",
                    &cwd,
                    mock_agent_js,
                )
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
    let live_plan = pool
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
                canvas_id: "default".into(),
                permission_mode: AcpPermissionMode::Ask,
                ..make_node_session_spec(
                    ACP_DRAWER_SESSION_ID,
                    "claude",
                    "ACP Drawer",
                    &cwd,
                    mock_agent_js,
                )
            },
            Some("default"),
        )
        .await
        .expect("reconnect ask");
    assert_eq!(info_ask.permission_mode, AcpPermissionMode::Ask);
    assert_eq!(
        pool.acp_state()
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
            auto_deliver_artifacts: None,
            model: None,
            thought_level: None,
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
async fn e2e_drawer_session_persists_hydrates_on_restart_switches_canvas_and_config_and_resets() {
    let tmp_root = create_temp_dir("pulse-hub-e2e-drawer-unify");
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

    // Session 1: ensure drawer lazily (must NOT spawn subprocess yet)
    {
        let (store, bus) = file_bus(&db_path);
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
        let pool = AcpSessionPool::new(
            store.clone(),
            bus.clone(),
            String::new(),
            "tok-drawer".into(),
        );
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
                auto_deliver_artifacts: None,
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
        let wire1 = wait_for_assistant_reply_containing(
            &pool,
            ACP_DRAWER_SESSION_ID,
            "Inspect workspace one",
            Duration::from_secs(5),
            true,
        )
        .await;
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
        let (store, bus) = file_bus(&db_path);
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "focus".into(),
                    ..DesktopSettings::default()
                },
                500,
            )
            .expect("switch active canvas in settings");
        let pool = AcpSessionPool::new(
            store.clone(),
            bus.clone(),
            String::new(),
            "tok-drawer".into(),
        );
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
        let live_meta = pool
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
        let wire2 = wait_for_assistant_reply_containing(
            &pool,
            ACP_DRAWER_SESSION_ID,
            "Summarize ops canvas",
            Duration::from_secs(5),
            true,
        )
        .await;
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
        let wire3 = wait_for_assistant_reply_containing(
            &pool,
            ACP_DRAWER_SESSION_ID,
            "Now inspect focus",
            Duration::from_secs(5),
            true,
        )
        .await;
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

    let (store, bus) = in_memory_bus();
    store
        .create_canvas("ops-probe", "Ops Probe Canvas")
        .expect("create canvas");
    store
        .upsert_acp_session(&AcpSessionCardRecord {
            command: None,
            x: 60.0,
            y: 80.0,
            w: 360,
            h: 280,
            ..make_acp_card(
                "sess-agy-probe-1",
                "ops-probe",
                "AGY Probe Target",
                "codex",
                &std::env::temp_dir().to_string_lossy(),
            )
        })
        .expect("upsert session");

    let token = "real-agy-tool-tok".to_string();
    let export_dir = std::env::temp_dir().join("pulse-hub-agy-tool-exports");
    let (addr, server_task) = spawn_mcp_http_server(store, bus, export_dir, token.clone()).await;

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
