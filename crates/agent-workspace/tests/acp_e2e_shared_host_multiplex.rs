mod common;

use agent_workspace::{AcpSessionPool, AcpSessionSpec};
use common::{create_temp_dir, in_memory_bus, make_acp_card, wait_until};
use core_bus::EventBus;
use hub_contracts::acp::{AcpPermissionDecision, AcpPermissionMode, AcpSessionStatus};
use hub_contracts::ipc::AcpEvent;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::time::{timeout, Duration};

/// Shared multi-session mock ACP server script supporting:
/// - Counting `initialize` calls & tracking OS `process.pid` + `process.cwd()`
/// - Independent per-session `cwd`, `mcpServers`, `modelId`, `thoughtLevel`, `modeId`
/// - Concurrent `session/prompt` streaming (`agent_thought_chunk`, `tool_call`, `agent_message_chunk`)
/// - Independent per-session `session/request_permission` (with `sessionId`)
/// - Per-session `session/cancel` without killing the process
/// - `session/load` with replay chunk emission (to verify replay suppression)
/// - Controlled crash via `CRASH_HOST` prompt
/// - Optional rejection of concurrent `session/new` when `REJECT_SECOND_SESSION` marker is present
const MULTIPLEX_MOCK_AGENT_JS: &str = r#"
const fs = require('fs');
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

const stateLogPath = process.env.PULSE_TEST_LOG || '';
let initCount = 0;
let sessionSeq = 0;
let permSeq = 0;
const sessions = new Map(); // remoteSid -> { cwd, mcpUrl, modelId, thoughtLevel, modeId, activeTimer, activePromptId }
const pendingPerms = new Map(); // rpcId -> { remoteSid, promptId, toolKind, toolTitle }

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function appendLog(entry) {
  if (!stateLogPath) return;
  try {
    fs.appendFileSync(stateLogPath, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
  } catch {}
}

rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  // Reverse permission reply from client
  if (msg.id !== undefined && !msg.method) {
    const pending = pendingPerms.get(msg.id);
    if (!pending) return;
    pendingPerms.delete(msg.id);
    const sess = sessions.get(pending.remoteSid);
    const outcome = msg.result && msg.result.outcome
      ? (msg.result.outcome.optionId || msg.result.outcome.outcome)
      : 'unknown';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: pending.remoteSid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: `PERM_RESULT[sid=${pending.remoteSid};pid=${process.pid};cwd=${sess ? sess.cwd : ''};outcome=${outcome}]`
          }
        }
      }
    });
    send({ jsonrpc: '2.0', id: pending.promptId, result: { stopReason: 'end_turn' } });
    return;
  }

  const { id, method, params = {} } = msg;

  if (method === 'initialize') {
    initCount += 1;
    appendLog({ event: 'initialize', initCount, procCwd: process.cwd() });
    // Small delay to exercise concurrent first-startup coalescing
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true }
        }
      });
    }, 60);
    return;
  }

  if (method === 'session/new') {
    if (String(params.cwd || '').includes('reject-second') && sessions.size >= 1) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32001, message: 'engine does not allow concurrent session/new here' }
      });
      return;
    }
    sessionSeq += 1;
    const remoteSid = `mux-${process.pid}-${sessionSeq}`;
    const mcpUrl = Array.isArray(params.mcpServers) && params.mcpServers[0] ? params.mcpServers[0].url : '';
    const state = {
      cwd: params.cwd || '',
      mcpUrl,
      modelId: 'model-alpha',
      thoughtLevel: 'medium',
      modeId: 'default',
      activeTimer: null,
      activePromptId: null
    };
    sessions.set(remoteSid, state);
    appendLog({ event: 'session/new', remoteSid, cwd: state.cwd, mcpUrl });
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: remoteSid,
        models: {
          currentModelId: state.modelId,
          availableModels: [
            { modelId: 'model-alpha', name: 'Model Alpha' },
            { modelId: 'model-beta', name: 'Model Beta' }
          ]
        },
        modes: {
          currentModeId: state.modeId,
          availableModes: [
            { id: 'default', name: 'Ask' },
            { id: 'acceptEdits', name: 'Auto' },
            { id: 'plan', name: 'Plan' }
          ]
        },
        configOptions: [
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: state.thoughtLevel,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
    return;
  }

  if (method === 'session/load') {
    const remoteSid = params.sessionId;
    const mcpUrl = Array.isArray(params.mcpServers) && params.mcpServers[0] ? params.mcpServers[0].url : '';
    const existing = sessions.get(remoteSid) || {
      cwd: params.cwd || '',
      mcpUrl,
      modelId: 'model-alpha',
      thoughtLevel: 'medium',
      modeId: 'default',
      activeTimer: null,
      activePromptId: null
    };
    existing.cwd = params.cwd || existing.cwd;
    existing.loaded = true;
    sessions.set(remoteSid, existing);
    appendLog({ event: 'session/load', remoteSid, cwd: existing.cwd });
    // Emit a replayed history chunk that must be suppressed by the client
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: remoteSid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'REPLAYED_DUPLICATE_SHOULD_BE_SUPPRESSED' }
        }
      }
    });
    send({
      jsonrpc: '2.0',
      id,
      result: { sessionId: remoteSid }
    });
    return;
  }

  if (method === 'session/set_model') {
    const sess = sessions.get(params.sessionId);
    if (sess) sess.modelId = params.modelId;
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'session/set_mode') {
    const sess = sessions.get(params.sessionId);
    if (sess) sess.modeId = params.modeId;
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'session/set_config_option') {
    const sess = sessions.get(params.sessionId);
    if (sess && params.configId === 'thought_level') {
      sess.thoughtLevel = params.value;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        configOptions: [
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: sess ? sess.thoughtLevel : params.value,
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
    return;
  }

  if (method === 'session/cancel') {
    const sess = sessions.get(params.sessionId);
    if (sess && sess.activeTimer) {
      clearTimeout(sess.activeTimer);
      sess.activeTimer = null;
      const cancelledId = sess.activePromptId;
      sess.activePromptId = null;
      if (cancelledId !== null) {
        send({ jsonrpc: '2.0', id: cancelledId, result: { stopReason: 'cancelled' } });
      }
    }
    return;
  }

  if (method === 'session/prompt') {
    const sid = params.sessionId;
    const sess = sessions.get(sid) || { cwd: '', modelId: 'unknown', thoughtLevel: 'unknown', modeId: 'default' };
    const text = (params.prompt || []).map((b) => b.text || '').join('\n');

    if (text.includes('CRASH_HOST')) {
      setTimeout(() => process.exit(1), 25);
      return;
    }

    if (text.includes('SET_TITLE=')) {
      const nextTitle = text.split('SET_TITLE=')[1].split('\n')[0].trim();
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'session_info_update',
            title: nextTitle
          }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `TITLE_SET[${sid}:${nextTitle}]` }
          }
        }
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    if (text.includes('HOLD_UNTIL_CANCEL')) {
      sess.activePromptId = id;
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `holding:${sid}` } }
        }
      });
      sess.activeTimer = setTimeout(() => {
        sess.activeTimer = null;
        sess.activePromptId = null;
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      }, 15000);
      return;
    }

    if (text.includes('ASK_EDIT_PERM') || text.includes('ASK_READ_PERM')) {
      permSeq += 1;
      const rpcId = 5000 + permSeq;
      const isRead = text.includes('ASK_READ_PERM');
      const toolTitle = isRead ? `Read secret in ${sess.cwd}` : `Edit file in ${sess.cwd}`;
      const toolKind = isRead ? 'read' : 'edit';
      pendingPerms.set(rpcId, { remoteSid: sid, promptId: id, toolKind, toolTitle });
      send({
        jsonrpc: '2.0',
        id: rpcId,
        method: 'session/request_permission',
        params: {
          sessionId: sid,
          toolCall: { toolCallId: `tc-${rpcId}`, title: toolTitle, kind: toolKind },
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'allow_always', name: 'Allow session', kind: 'allow_always' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
          ]
        }
      });
      return;
    }

    // Stream interleaved chunks asynchronously so concurrent sessions genuinely overlap on stdout
    const tag = text.includes('TAG=') ? text.split('TAG=')[1].split(/\s/)[0] : 'ok';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `thought(${tag})` } }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'tool_call', toolCallId: `tc-${tag}`, title: `Tool(${tag})`, kind: 'read', status: 'running' }
      }
    });
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'tool_call_update', toolCallId: `tc-${tag}`, status: 'completed' }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `REPLY[${tag}|pid=${process.pid}|init=${initCount}|procCwd=${process.cwd()}|cwd=${sess.cwd}|mcp=${sess.mcpUrl}|model=${sess.modelId}|thought=${sess.thoughtLevel}|loaded=${Boolean(sess.loaded)}]`
            }
          }
        }
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    }, text.includes('SLOW_STREAM') ? 160 : 40);
  }
});
"#;

fn make_mux_spec(
    session_id: &str,
    engine: &str,
    cwd: &str,
    permission_mode: AcpPermissionMode,
) -> AcpSessionSpec {
    AcpSessionSpec {
        session_id: session_id.into(),
        engine: engine.into(),
        title: format!("{engine} · {session_id}"),
        cwd: cwd.into(),
        interactive_permissions: permission_mode != AcpPermissionMode::AutoSession,
        permission_mode,
        ..AcpSessionSpec::default()
    }
}

#[tokio::test]
async fn shared_host_coalesces_concurrent_first_startup_and_passes_per_session_cwd() {
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-coalesce");
    let dirs: Vec<_> = (0..4)
        .map(|i| {
            let d = root.join(format!("workspace-{i}"));
            std::fs::create_dir_all(&d).expect("create dir");
            d.to_string_lossy().to_string()
        })
        .collect();

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "mux-tok".into(),
    ));
    pool.set_engine_command_override(
        "agy",
        "node",
        vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
    );

    for (idx, dir) in dirs.iter().enumerate() {
        pool.register_session(make_mux_spec(
            &format!("agy-card-{idx}"),
            "agy",
            dir,
            AcpPermissionMode::AutoSession,
        ))
        .await;
    }

    // Fire all 4 cards concurrently before any shared host exists!
    let mut handles = Vec::new();
    for idx in 0..4 {
        let p = pool.clone();
        handles.push(tokio::spawn(async move {
            let sid = format!("agy-card-{idx}");
            p.prompt_session(&sid, &format!("hello TAG=card{idx}"))
                .await
                .expect("prompt ok")
        }));
    }

    for h in handles {
        let res = timeout(Duration::from_secs(10), h)
            .await
            .expect("join timeout")
            .expect("task join");
        assert_eq!(res["stopReason"], "end_turn");
    }

    // Strictly 1 shared host process must exist for all 4 cards
    assert_eq!(pool.active_host_count(), 1);
    let mut pids = HashSet::new();
    let mut remote_sids = HashSet::new();
    for (idx, dir) in dirs.iter().enumerate() {
        let sid = format!("agy-card-{idx}");
        let pid = pool.session_host_pid(&sid).await.expect("connected pid");
        pids.insert(pid);
        let status = pool.session_status(&sid).await.expect("status");
        assert!(status.connected);
        remote_sids.insert(status.remote_session_id.expect("remote sid"));

        let snap = pool.get_session_timeline(&sid).await.expect("timeline");
        let assistant_text = common::assistant_texts(&snap.items).join("\n");
        assert!(
            assistant_text.contains(&format!("TAG=card{idx}"))
                || assistant_text.contains(&format!("REPLY[card{idx}|")),
            "expected card{idx} tag, got: {assistant_text}"
        );
        assert!(
            assistant_text.contains("init=1|"),
            "initialize must run strictly once on shared host, got: {assistant_text}"
        );
        assert!(
            assistant_text.contains(&format!("cwd={dir}|")),
            "session/new must pass card's own cwd, got: {assistant_text}"
        );
        assert!(
            assistant_text.contains("mcp=http://127.0.0.1:4820/mcp|"),
            "session/new must pass mcpServers, got: {assistant_text}"
        );
        assert!(
            !assistant_text.contains(&format!("procCwd={dir}|")),
            "shared host OS process cwd must NOT bind to card business cwd: {assistant_text}"
        );
    }

    assert_eq!(pids.len(), 1, "all 4 cards must share 1 OS PID: {pids:?}");
    assert_eq!(
        remote_sids.len(),
        4,
        "each card must hold a distinct remote sessionId: {remote_sids:?}"
    );

    pool.shutdown_all().await;
    assert_eq!(pool.active_host_count(), 0);
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn shared_host_isolates_concurrent_streaming_models_and_thought_levels_by_session_id() {
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-stream-iso");
    let dir_a = root.join("proj-a");
    let dir_b = root.join("proj-b");
    std::fs::create_dir_all(&dir_a).expect("dir_a");
    std::fs::create_dir_all(&dir_b).expect("dir_b");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    pool.set_engine_command_override(
        "claude",
        "node",
        vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
    );

    pool.connect_session(make_mux_spec(
        "card-a",
        "claude",
        &dir_a.to_string_lossy(),
        AcpPermissionMode::AutoSession,
    ))
    .await
    .expect("connect A");
    pool.connect_session(make_mux_spec(
        "card-b",
        "claude",
        &dir_b.to_string_lossy(),
        AcpPermissionMode::AutoSession,
    ))
    .await
    .expect("connect B");

    assert_eq!(pool.active_host_count(), 1);
    assert_eq!(
        pool.session_host_pid("card-a").await,
        pool.session_host_pid("card-b").await
    );

    // Independently switch model & thought level on card-b ONLY
    let m_res = pool
        .set_session_model("card-b", "model-beta")
        .await
        .expect("set model B");
    assert!(m_res.applied_live);
    let tl_res = pool
        .set_session_thought_level("card-b", "high")
        .await
        .expect("set thought B");
    assert!(tl_res.applied_live);

    // Subscribe to live events and verify zero cross-talk
    let mut evt_rx = pool.subscribe();
    let p_a = pool.clone();
    let t_a = tokio::spawn(async move {
        p_a.prompt_session("card-a", "SLOW_STREAM TAG=ALPHA")
            .await
            .expect("prompt A")
    });
    let p_b = pool.clone();
    let t_b = tokio::spawn(async move {
        p_b.prompt_session("card-b", "SLOW_STREAM TAG=BETA")
            .await
            .expect("prompt B")
    });

    let mut per_session_events: HashMap<String, Vec<String>> = HashMap::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(50), evt_rx.recv()).await {
            let bucket = per_session_events.entry(ev.session_id.clone()).or_default();
            match ev.event {
                AcpEvent::TextChunk { text } => bucket.push(format!("text:{text}")),
                AcpEvent::ThoughtChunk { text } => bucket.push(format!("thought:{text}")),
                AcpEvent::ToolCall { title, status, .. } => {
                    bucket.push(format!("tool:{title}:{status}"))
                }
                _ => {}
            }
        }
        if t_a.is_finished() && t_b.is_finished() {
            while let Ok(ev) = evt_rx.try_recv() {
                let bucket = per_session_events.entry(ev.session_id.clone()).or_default();
                match ev.event {
                    AcpEvent::TextChunk { text } => bucket.push(format!("text:{text}")),
                    AcpEvent::ThoughtChunk { text } => bucket.push(format!("thought:{text}")),
                    AcpEvent::ToolCall { title, status, .. } => {
                        bucket.push(format!("tool:{title}:{status}"))
                    }
                    _ => {}
                }
            }
            break;
        }
    }

    let _ = t_a.await.expect("join A");
    let _ = t_b.await.expect("join B");

    let log_a = per_session_events
        .get("card-a")
        .cloned()
        .unwrap_or_default()
        .join("\n");
    let log_b = per_session_events
        .get("card-b")
        .cloned()
        .unwrap_or_default()
        .join("\n");

    assert!(log_a.contains("thought:thought(ALPHA)"), "log_a: {log_a}");
    assert!(
        log_a.contains("tool:Tool(ALPHA):completed"),
        "log_a: {log_a}"
    );
    assert!(
        log_a.contains("model=model-alpha|thought=medium|"),
        "log_a: {log_a}"
    );
    assert!(
        !log_a.contains("BETA"),
        "card-a must NOT receive BETA stream: {log_a}"
    );

    assert!(log_b.contains("thought:thought(BETA)"), "log_b: {log_b}");
    assert!(
        log_b.contains("tool:Tool(BETA):completed"),
        "log_b: {log_b}"
    );
    assert!(
        log_b.contains("model=model-beta|thought=high|"),
        "log_b: {log_b}"
    );
    assert!(
        !log_b.contains("ALPHA"),
        "card-b must NOT receive ALPHA stream: {log_b}"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn shared_host_isolates_permission_modes_ask_vs_auto_vs_readonly_concurrently() {
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-perms");
    let dir_ask = root.join("dir-ask");
    let dir_auto = root.join("dir-auto");
    let dir_ro = root.join("dir-ro");
    for d in [&dir_ask, &dir_auto, &dir_ro] {
        std::fs::create_dir_all(d).expect("mkdir");
    }

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    pool.set_engine_command_override(
        "claude",
        "node",
        vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
    );

    pool.connect_session(make_mux_spec(
        "card-ask",
        "claude",
        &dir_ask.to_string_lossy(),
        AcpPermissionMode::Ask,
    ))
    .await
    .expect("connect ask");
    pool.connect_session(make_mux_spec(
        "card-auto",
        "claude",
        &dir_auto.to_string_lossy(),
        AcpPermissionMode::AutoSession,
    ))
    .await
    .expect("connect auto");
    pool.connect_session(make_mux_spec(
        "card-ro",
        "claude",
        &dir_ro.to_string_lossy(),
        AcpPermissionMode::ReadOnly,
    ))
    .await
    .expect("connect ro");

    assert_eq!(pool.active_host_count(), 1);
    let pid_ask = pool.session_host_pid("card-ask").await.expect("pid ask");
    assert_eq!(Some(pid_ask), pool.session_host_pid("card-auto").await);
    assert_eq!(Some(pid_ask), pool.session_host_pid("card-ro").await);

    let mut evt_rx = pool.subscribe();

    let p_ask = pool.clone();
    let t_ask = tokio::spawn(async move {
        p_ask
            .prompt_session("card-ask", "ASK_EDIT_PERM")
            .await
            .expect("ask prompt")
    });
    let p_auto = pool.clone();
    let t_auto = tokio::spawn(async move {
        p_auto
            .prompt_session("card-auto", "ASK_EDIT_PERM")
            .await
            .expect("auto prompt")
    });
    let p_ro = pool.clone();
    let t_ro = tokio::spawn(async move {
        p_ro.prompt_session("card-ro", "ASK_EDIT_PERM")
            .await
            .expect("ro prompt")
    });

    // card-auto and card-ro must complete WITHOUT waiting for human permission approval
    let auto_res = timeout(Duration::from_secs(5), t_auto)
        .await
        .expect("auto timeout")
        .expect("auto join");
    assert_eq!(auto_res["stopReason"], "end_turn");

    let ro_res = timeout(Duration::from_secs(5), t_ro)
        .await
        .expect("ro timeout")
        .expect("ro join");
    assert_eq!(ro_res["stopReason"], "end_turn");

    // Meanwhile card-ask must emit a PermissionRequest and stay blocked until approved
    let mut ask_perm_req_id = None;
    let mut unexpected_perm_requests = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline && ask_perm_req_id.is_none() {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(100), evt_rx.recv()).await {
            if let AcpEvent::PermissionRequest { request_id, .. } = ev.event {
                if ev.session_id == "card-ask" {
                    ask_perm_req_id = Some(request_id);
                } else {
                    unexpected_perm_requests.push(ev.session_id);
                }
            }
        }
    }
    assert!(
        unexpected_perm_requests.is_empty(),
        "auto/readonly cards must never emit interactive permission requests: {unexpected_perm_requests:?}"
    );
    let req_id = ask_perm_req_id.expect("card-ask must emit PermissionRequest");
    assert!(!t_ask.is_finished(), "card-ask must wait for user decision");

    pool.respond_permission("card-ask", &req_id, AcpPermissionDecision::AllowOnce)
        .await
        .expect("approve ask");

    let ask_res = timeout(Duration::from_secs(5), t_ask)
        .await
        .expect("ask finish timeout")
        .expect("ask join");
    assert_eq!(ask_res["stopReason"], "end_turn");

    let auto_txt =
        common::assistant_texts(&pool.get_session_timeline("card-auto").await.unwrap().items)
            .join("\n");
    let ro_txt =
        common::assistant_texts(&pool.get_session_timeline("card-ro").await.unwrap().items)
            .join("\n");
    let ask_txt =
        common::assistant_texts(&pool.get_session_timeline("card-ask").await.unwrap().items)
            .join("\n");

    assert!(auto_txt.contains("outcome=allow_once"), "auto: {auto_txt}");
    assert!(ro_txt.contains("outcome=reject_once"), "ro: {ro_txt}");
    assert!(ask_txt.contains("outcome=allow_once"), "ask: {ask_txt}");

    // ReadOnly card still allows safe read tool on the same shared host
    pool.prompt_session("card-ro", "ASK_READ_PERM")
        .await
        .expect("ro read prompt");
    let ro_txt2 =
        common::assistant_texts(&pool.get_session_timeline("card-ro").await.unwrap().items)
            .join("\n");
    assert!(ro_txt2.contains("outcome=allow_once"), "ro read: {ro_txt2}");

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn shared_host_survives_single_card_cancel_reset_archive_and_destroy() {
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-ops");
    let cwd = root.to_string_lossy().to_string();

    let now = EventBus::now_ms();
    for sid in ["card-a", "card-b", "card-c"] {
        let mut rec = make_acp_card(sid, "default", sid, "codex", &cwd);
        rec.command = None;
        rec.args = Vec::new();
        rec.permission_mode = AcpPermissionMode::AutoSession;
        rec.created_at = now;
        rec.updated_at = now;
        store.upsert_acp_session(&rec).expect("seed card");
    }

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    pool.set_engine_command_override(
        "codex",
        "node",
        vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
    );

    for sid in ["card-a", "card-b", "card-c"] {
        pool.connect_session(make_mux_spec(
            sid,
            "codex",
            &cwd,
            AcpPermissionMode::AutoSession,
        ))
        .await
        .expect("connect");
    }

    assert_eq!(pool.active_host_count(), 1);
    let shared_pid = pool.session_host_pid("card-a").await.expect("shared pid");
    assert_eq!(Some(shared_pid), pool.session_host_pid("card-b").await);
    assert_eq!(Some(shared_pid), pool.session_host_pid("card-c").await);
    let old_remote_a = pool
        .session_status("card-a")
        .await
        .unwrap()
        .remote_session_id
        .unwrap();

    // 1. Cancel card-a while card-b is actively streaming -> shared host stays alive, card-b succeeds
    let p_a = pool.clone();
    let t_a = tokio::spawn(async move { p_a.prompt_session("card-a", "HOLD_UNTIL_CANCEL").await });
    let p_b = pool.clone();
    let t_b = tokio::spawn(async move {
        p_b.prompt_session("card-b", "SLOW_STREAM TAG=SURVIVOR_CANCEL")
            .await
    });

    wait_until(
        Duration::from_secs(3),
        Duration::from_millis(20),
        "card-a running",
        || async {
            pool.session_status("card-a")
                .await
                .is_some_and(|s| s.status == AcpSessionStatus::Running)
        },
    )
    .await;

    assert!(pool.cancel_session("card-a").await.expect("cancel a"));
    let res_a = timeout(Duration::from_secs(3), t_a)
        .await
        .expect("cancel join timeout")
        .expect("join a")
        .expect("a ok");
    assert_eq!(res_a["stopReason"], "cancelled");

    let res_b = timeout(Duration::from_secs(3), t_b)
        .await
        .expect("b timeout")
        .expect("join b")
        .expect("b ok");
    assert_eq!(res_b["stopReason"], "end_turn");
    assert_eq!(
        pool.session_host_pid("card-b").await,
        Some(shared_pid),
        "cancelling card-a must NOT kill the shared host"
    );

    // 2. Reset card-a -> next prompt reuses the SAME shared host PID with a fresh remote_session_id
    pool.reset_session("card-a").await.expect("reset a");
    pool.prompt_session("card-a", "TAG=AFTER_RESET")
        .await
        .expect("prompt after reset");
    assert_eq!(pool.session_host_pid("card-a").await, Some(shared_pid));
    let new_remote_a = pool
        .session_status("card-a")
        .await
        .unwrap()
        .remote_session_id
        .unwrap();
    assert_ne!(
        old_remote_a, new_remote_a,
        "reset must bind a brand-new remote_session_id via session/new"
    );

    // 3. Archive card-a and destroy card-c while card-b is running -> card-b finishes on same PID
    let p_b2 = pool.clone();
    let t_b2 = tokio::spawn(async move {
        p_b2.prompt_session("card-b", "SLOW_STREAM TAG=SURVIVOR_DELETE")
            .await
    });
    tokio::time::sleep(Duration::from_millis(30)).await;

    pool.archive_session("card-a", None)
        .await
        .expect("archive a");
    assert!(pool.destroy_session("card-c").await.expect("destroy c"));

    let res_b2 = timeout(Duration::from_secs(3), t_b2)
        .await
        .expect("b2 timeout")
        .expect("join b2")
        .expect("b2 ok");
    assert_eq!(res_b2["stopReason"], "end_turn");
    assert_eq!(pool.active_host_count(), 1);
    assert_eq!(
        pool.session_host_pid("card-b").await,
        Some(shared_pid),
        "archiving/destroying sibling cards must keep shared host alive for card-b"
    );

    pool.shutdown_all().await;
    assert_eq!(pool.active_host_count(), 0);
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn shared_host_crash_evicts_notifies_sessions_and_self_heals_via_session_load() {
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-crash");
    let cwd = root.to_string_lossy().to_string();

    let now = EventBus::now_ms();
    for sid in ["heal-a", "heal-b"] {
        let mut rec = make_acp_card(sid, "default", sid, "claude", &cwd);
        rec.command = None;
        rec.args = Vec::new();
        rec.permission_mode = AcpPermissionMode::AutoSession;
        rec.created_at = now;
        rec.updated_at = now;
        store.upsert_acp_session(&rec).expect("seed");
    }

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    pool.set_engine_command_override(
        "claude",
        "node",
        vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
    );

    for sid in ["heal-a", "heal-b"] {
        pool.register_session(make_mux_spec(
            sid,
            "claude",
            &cwd,
            AcpPermissionMode::AutoSession,
        ))
        .await;
    }

    // Establish Turn 1 on both cards over the first shared host
    pool.prompt_session("heal-a", "TAG=TURN1_A")
        .await
        .expect("turn1 a");
    pool.prompt_session("heal-b", "TAG=TURN1_B")
        .await
        .expect("turn1 b");

    assert_eq!(pool.active_host_count(), 1);
    let old_pid = pool.session_host_pid("heal-a").await.expect("old pid");
    assert_eq!(Some(old_pid), pool.session_host_pid("heal-b").await);
    let orig_rid_a = pool
        .session_status("heal-a")
        .await
        .unwrap()
        .remote_session_id
        .unwrap();
    let orig_rid_b = pool
        .session_status("heal-b")
        .await
        .unwrap()
        .remote_session_id
        .unwrap();

    // Subscribe to observe explicit disconnect notifications when the shared host crashes
    let mut evt_rx = pool.subscribe();
    let crash_res = pool.prompt_session("heal-a", "CRASH_HOST").await;
    assert!(
        crash_res.is_err(),
        "in-flight prompt must fail cleanly on host crash"
    );

    // Wait for idle sibling heal-b to observe disconnect & pool eviction
    wait_until(
        Duration::from_secs(3),
        Duration::from_millis(25),
        "host evicted and both sessions marked disconnected",
        || async {
            let a_conn = pool
                .session_status("heal-a")
                .await
                .is_some_and(|s| s.connected);
            let b_conn = pool
                .session_status("heal-b")
                .await
                .is_some_and(|s| s.connected);
            pool.active_host_count() == 0 && !a_conn && !b_conn
        },
    )
    .await;

    let mut saw_b_disconnect_event = false;
    while let Ok(ev) = evt_rx.try_recv() {
        if ev.session_id == "heal-b" {
            if let AcpEvent::StatusChanged {
                status: AcpSessionStatus::Idle,
                message: Some(msg),
            } = ev.event
            {
                if msg.to_ascii_lowercase().contains("exited") {
                    saw_b_disconnect_event = true;
                }
            }
        }
    }
    assert!(
        saw_b_disconnect_event,
        "idle sibling session must receive explicit disconnect StatusChanged notification"
    );

    // Trigger concurrent follow-up prompts -> must coalesce onto 1 NEW shared host and recover via session/load
    let p_a = pool.clone();
    let t_a = tokio::spawn(async move {
        p_a.prompt_session("heal-a", "TAG=TURN2_A")
            .await
            .expect("turn2 a")
    });
    let p_b = pool.clone();
    let t_b = tokio::spawn(async move {
        p_b.prompt_session("heal-b", "TAG=TURN2_B")
            .await
            .expect("turn2 b")
    });

    let _ = timeout(Duration::from_secs(5), t_a)
        .await
        .expect("a2 timeout")
        .expect("a2 join");
    let _ = timeout(Duration::from_secs(5), t_b)
        .await
        .expect("b2 timeout")
        .expect("b2 join");

    assert_eq!(pool.active_host_count(), 1);
    let new_pid = pool.session_host_pid("heal-a").await.expect("new pid");
    assert_ne!(old_pid, new_pid, "self-healed host must have a new PID");
    assert_eq!(
        Some(new_pid),
        pool.session_host_pid("heal-b").await,
        "both recovered cards must share the single rebuilt host"
    );
    assert_eq!(
        pool.session_status("heal-a")
            .await
            .unwrap()
            .remote_session_id
            .as_deref(),
        Some(orig_rid_a.as_str())
    );
    assert_eq!(
        pool.session_status("heal-b")
            .await
            .unwrap()
            .remote_session_id
            .as_deref(),
        Some(orig_rid_b.as_str())
    );

    for (sid, expected_tag) in [("heal-a", "TURN2_A"), ("heal-b", "TURN2_B")] {
        let txt = common::assistant_texts(&pool.get_session_timeline(sid).await.unwrap().items)
            .join("\n");
        assert!(
            txt.contains(&format!("REPLY[{expected_tag}|")),
            "{sid}: {txt}"
        );
        assert!(
            txt.contains("loaded=true]"),
            "must recover via session/load: {txt}"
        );
        assert!(
            !txt.contains("REPLAYED_DUPLICATE_SHOULD_BE_SUPPRESSED"),
            "session/load replay chunks must be suppressed: {txt}"
        );
    }

    // Manual shutdown_all_hosts cleans up all shared hosts back to 0 without removing session cards
    let terminated = pool.shutdown_all_hosts().await;
    assert_eq!(terminated, 1);
    assert_eq!(pool.active_host_count(), 0);
    assert!(!pool.session_status("heal-a").await.unwrap().connected);
    assert!(!pool.session_status("heal-b").await.unwrap().connected);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn multiple_engines_each_maintain_one_independent_shared_host_and_surface_session_new_errors()
{
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-multi-engine");
    let normal_dir = root.join("normal");
    let reject_dir = root.join("reject-second");
    std::fs::create_dir_all(&normal_dir).expect("normal_dir");
    std::fs::create_dir_all(&reject_dir).expect("reject_dir");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    let engines = ["agy", "claude", "codex", "opencode", "dsh"];
    for eng in engines {
        pool.set_engine_command_override(
            eng,
            "node",
            vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
        );
    }

    // Register 2 cards per engine (10 cards total across 5 engines)
    for eng in engines {
        for idx in 1..=2 {
            pool.connect_session(make_mux_spec(
                &format!("{eng}-{idx}"),
                eng,
                &normal_dir.to_string_lossy(),
                AcpPermissionMode::AutoSession,
            ))
            .await
            .expect("connect engine card");
        }
    }

    assert_eq!(
        pool.active_host_count(),
        engines.len(),
        "10 cards across 5 engines must spawn strictly 5 shared hosts"
    );

    let mut engine_pids = HashSet::new();
    for eng in engines {
        let pid1 = pool
            .session_host_pid(&format!("{eng}-1"))
            .await
            .expect("pid 1");
        let pid2 = pool
            .session_host_pid(&format!("{eng}-2"))
            .await
            .expect("pid 2");
        assert_eq!(pid1, pid2, "cards of same engine {eng} must share 1 PID");
        engine_pids.insert(pid1);
    }
    assert_eq!(
        engine_pids.len(),
        engines.len(),
        "each engine must run in its own independent OS process"
    );

    // If an engine explicitly rejects a concurrent session/new, surface clear error without
    // stalling or disturbing existing healthy sessions on that host.
    pool.register_session(make_mux_spec(
        "dsh-rejected",
        "dsh",
        &reject_dir.to_string_lossy(),
        AcpPermissionMode::AutoSession,
    ))
    .await;
    let err = pool
        .prompt_session("dsh-rejected", "TAG=SHOULD_FAIL")
        .await
        .expect_err("expected explicit session/new RPC error");
    assert!(
        err.to_string().contains("concurrent session/new"),
        "unexpected error message: {err}"
    );
    assert_eq!(
        pool.session_status("dsh-rejected").await.unwrap().status,
        AcpSessionStatus::Error
    );

    // Existing healthy dsh-1 session on the same host keeps working cleanly
    let ok = pool
        .prompt_session("dsh-1", "TAG=STILL_HEALTHY")
        .await
        .expect("dsh-1 still works");
    assert_eq!(ok["stopReason"], "end_turn");

    pool.shutdown_all().await;
    assert_eq!(pool.active_host_count(), 0);
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn shared_host_isolates_protocol_title_updates_by_session_id() {
    let (store, bus) = in_memory_bus();
    let root = create_temp_dir("pulse-hub-mux-title-iso");
    let dir_a = root.join("title-a");
    let dir_b = root.join("title-b");
    std::fs::create_dir_all(&dir_a).expect("dir_a");
    std::fs::create_dir_all(&dir_b).expect("dir_b");

    let now = EventBus::now_ms();
    for (sid, dir) in [("title-card-a", &dir_a), ("title-card-b", &dir_b)] {
        let mut rec = make_acp_card(sid, "default", "", "claude", &dir.to_string_lossy());
        rec.command = None;
        rec.args = Vec::new();
        rec.permission_mode = AcpPermissionMode::AutoSession;
        rec.created_at = now;
        rec.updated_at = now;
        store.upsert_acp_session(&rec).expect("seed title card");
    }

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));
    pool.set_engine_command_override(
        "claude",
        "node",
        vec!["-e".into(), MULTIPLEX_MOCK_AGENT_JS.into()],
    );

    // Use empty titles so both cards accept protocol-generated titles (title_customized = false)
    for (sid, dir) in [("title-card-a", &dir_a), ("title-card-b", &dir_b)] {
        pool.connect_session(AcpSessionSpec {
            session_id: sid.into(),
            engine: "claude".into(),
            title: String::new(),
            cwd: dir.to_string_lossy().to_string(),
            interactive_permissions: false,
            permission_mode: AcpPermissionMode::AutoSession,
            ..AcpSessionSpec::default()
        })
        .await
        .expect("connect title card");
    }

    assert_eq!(pool.active_host_count(), 1);
    assert_eq!(
        pool.session_host_pid("title-card-a").await,
        pool.session_host_pid("title-card-b").await
    );

    let mut evt_rx = pool.subscribe();
    let p_a = pool.clone();
    let t_a = tokio::spawn(async move {
        p_a.prompt_session("title-card-a", "SET_TITLE=Refactor Auth Middleware")
            .await
            .expect("prompt title a")
    });
    let p_b = pool.clone();
    let t_b = tokio::spawn(async move {
        p_b.prompt_session("title-card-b", "SET_TITLE=Fix Billing Webhook")
            .await
            .expect("prompt title b")
    });

    let _ = timeout(Duration::from_secs(5), t_a)
        .await
        .expect("t_a timeout")
        .expect("t_a join");
    let _ = timeout(Duration::from_secs(5), t_b)
        .await
        .expect("t_b timeout")
        .expect("t_b join");

    wait_until(
        Duration::from_secs(3),
        Duration::from_millis(20),
        "both cards persist isolated protocol titles",
        || async {
            let ta = pool
                .session_status("title-card-a")
                .await
                .map(|s| s.title)
                .unwrap_or_default();
            let tb = pool
                .session_status("title-card-b")
                .await
                .map(|s| s.title)
                .unwrap_or_default();
            ta == "Refactor Auth Middleware" && tb == "Fix Billing Webhook"
        },
    )
    .await;

    let mut titles_by_session: HashMap<String, Vec<String>> = HashMap::new();
    while let Ok(ev) = evt_rx.try_recv() {
        if let AcpEvent::TitleUpdated { title } = ev.event {
            titles_by_session
                .entry(ev.session_id)
                .or_default()
                .push(title);
        }
    }
    assert_eq!(
        titles_by_session.get("title-card-a"),
        Some(&vec!["Refactor Auth Middleware".to_string()])
    );
    assert_eq!(
        titles_by_session.get("title-card-b"),
        Some(&vec!["Fix Billing Webhook".to_string()])
    );

    assert_eq!(
        store
            .get_acp_session("title-card-a")
            .unwrap()
            .unwrap()
            .title,
        "Refactor Auth Middleware"
    );
    assert_eq!(
        store
            .get_acp_session("title-card-b")
            .unwrap()
            .unwrap()
            .title,
        "Fix Billing Webhook"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&root);
}
