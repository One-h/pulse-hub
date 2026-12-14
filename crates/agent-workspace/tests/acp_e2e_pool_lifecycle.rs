mod common;

use agent_workspace::{
    render_ai_prompt_template, run_acp_prompt_once, AcpRunOutcome, AcpSessionPool,
};
use common::{
    create_temp_dir, in_memory_bus, make_acp_card, make_node_session_spec, node_agent_config,
    spawn_mcp_http_server,
};
use core_bus::{resolve_action_cwd, EventBus};
use hub_contracts::acp::{
    AcpPermissionDecision, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus,
    AcpTimelineItem,
};
use hub_contracts::ipc::AcpEvent;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use tokio::time::{timeout, Duration};
use widget_pkg::{
    ActionSpec, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

#[tokio::test]
async fn e2e_acp_pool_runs_concurrent_multi_engine_sessions_with_permissions_and_bus_sync() {
    let (store, bus) = in_memory_bus();
    let mut bus_rx = bus.subscribe();

    let base_dir = create_temp_dir("pulse-hub-acp-pool-multi");
    let dir_a = base_dir.join("repo-alpha");
    let dir_b = base_dir.join("repo-beta");
    std::fs::create_dir_all(&dir_a).expect("dir_a");
    std::fs::create_dir_all(&dir_b).expect("dir_b");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let permCounter = 0;
let sessionSeq = 0;
const sessionCwds = new Map();
const pendingPerms = new Map();

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    sessionSeq += 1;
    const sid = 'remote-' + process.pid + '-' + sessionSeq;
    sessionCwds.set(sid, msg.params.cwd || process.cwd());
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    const sessCwd = sessionCwds.get(sid) || process.cwd();
    const promptText = msg.params.prompt[0].text;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting ' + sessCwd } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Read README.md', kind: 'read', status: 'completed' } }
    }) + '\n');
    permCounter += 1;
    const permId = 100 + permCounter;
    pendingPerms.set(permId, { promptMsgId: msg.id, sessionId: sid, sessCwd, promptText, step: 1 });
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: permId,
      method: 'session/request_permission',
      params: {
        sessionId: sid,
        toolCall: { toolCallId: 'tc-run-1', title: 'Run tests in ' + sessCwd, kind: 'execute' },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Allow session', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
        ]
      }
    }) + '\n');
    return;
  }
  if (msg.id && pendingPerms.has(msg.id) && msg.result && msg.result.outcome) {
    const pendingPerm = pendingPerms.get(msg.id);
    pendingPerms.delete(msg.id);
    const outcome = msg.result.outcome;
    if (pendingPerm.step === 1 && pendingPerm.promptText.includes('SESSION_ALLOW')) {
      permCounter += 1;
      const permId2 = 200 + permCounter;
      pendingPerms.set(permId2, { ...pendingPerm, step: 2 });
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: permId2,
        method: 'session/request_permission',
        params: {
          sessionId: pendingPerm.sessionId,
          toolCall: { toolCallId: 'tc-run-2', title: 'Second command', kind: 'execute' },
          options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }]
        }
      }) + '\n');
      return;
    }
    const statusText = outcome.outcome === 'selected'
      ? 'Completed in ' + pendingPerm.sessCwd + ' (' + outcome.optionId + ').'
      : 'Permission rejected in ' + pendingPerm.sessCwd + '.';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: pendingPerm.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: statusText } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: pendingPerm.promptMsgId, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        store,
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));
    let mut evt_rx = pool.subscribe();

    pool.register_session(make_node_session_spec(
        "card-claude-a",
        "claude",
        "Claude · repo-alpha",
        &dir_a.to_string_lossy(),
        mock_agent_js,
    ))
    .await;

    pool.register_session(make_node_session_spec(
        "card-codex-b",
        "codex",
        "Codex · repo-beta",
        &dir_b.to_string_lossy(),
        mock_agent_js,
    ))
    .await;

    let p1_pool = pool.clone();
    let p1 = tokio::spawn(async move {
        p1_pool
            .prompt_session("card-claude-a", "Run task A")
            .await
            .expect("prompt A")
    });

    let p2_pool = pool.clone();
    let p2 = tokio::spawn(async move {
        p2_pool
            .prompt_session("card-codex-b", "Run SESSION_ALLOW task B")
            .await
            .expect("prompt B")
    });

    // Collect permission requests for both concurrent sessions and approve them independently
    let mut perm_a = None;
    let mut perm_b = None;
    let mut seen_a_text = String::new();
    let mut seen_b_text = String::new();
    let mut auto_approved_b_second = false;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            match (&ev.session_id[..], &ev.event) {
                ("card-claude-a", AcpEvent::PermissionRequest { request_id, .. }) => {
                    perm_a = Some(request_id.clone());
                    pool.respond_permission(
                        "card-claude-a",
                        request_id,
                        AcpPermissionDecision::AllowOnce,
                    )
                    .await
                    .expect("approve once A");
                }
                ("card-codex-b", AcpEvent::PermissionRequest { request_id, .. }) => {
                    perm_b = Some(request_id.clone());
                    pool.respond_permission(
                        "card-codex-b",
                        request_id,
                        AcpPermissionDecision::AllowSession,
                    )
                    .await
                    .expect("approve session B");
                }
                ("card-codex-b", AcpEvent::PermissionApproved { .. }) => {
                    auto_approved_b_second = true;
                }
                ("card-claude-a", AcpEvent::TextChunk { text }) => seen_a_text.push_str(text),
                ("card-codex-b", AcpEvent::TextChunk { text }) => seen_b_text.push_str(text),
                _ => {}
            }
        }
        if p1.is_finished()
            && p2.is_finished()
            && !seen_a_text.is_empty()
            && !seen_b_text.is_empty()
        {
            break;
        }
    }

    assert!(
        perm_a.is_some(),
        "expected permission prompt for card-claude-a"
    );
    assert!(
        perm_b.is_some(),
        "expected permission prompt for card-codex-b"
    );
    assert!(
        auto_approved_b_second,
        "expected AllowSession on card-codex-b to auto-approve second permission request"
    );

    let r1 = p1.await.expect("join p1");
    let r2 = p2.await.expect("join p2");
    assert_eq!(r1["stopReason"], "end_turn");
    assert_eq!(r2["stopReason"], "end_turn");

    assert!(
        seen_a_text.contains("repo-alpha"),
        "card-claude-a must run directly in dir_a, got: {seen_a_text}"
    );
    assert!(
        seen_b_text.contains("repo-beta"),
        "card-codex-b must run directly in dir_b, got: {seen_b_text}"
    );

    // Verify core-bus published agent.acp.status transitions for both sessions
    let mut bus_sessions_seen = std::collections::HashSet::new();
    while let Ok(evt) = bus_rx.try_recv() {
        if evt.topic == "agent.acp.status" {
            if let Some(sid) = evt.payload.get("sessionId").and_then(Value::as_str) {
                bus_sessions_seen.insert((
                    sid.to_string(),
                    evt.payload["status"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                ));
            }
        }
    }
    assert!(bus_sessions_seen.contains(&("card-claude-a".into(), "running".into())));
    assert!(bus_sessions_seen.contains(&("card-claude-a".into(), "waiting".into())));
    assert!(bus_sessions_seen.contains(&("card-claude-a".into(), "done".into())));
    assert!(bus_sessions_seen.contains(&("card-codex-b".into(), "done".into())));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&base_dir);
}

#[tokio::test]
async fn e2e_acp_pool_cancels_and_destroys_sessions_independently() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-acp-cancel");

    let cancellable_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let activePrompt = null;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-' + process.pid } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const txt = msg.params.prompt[0].text;
    if (txt.includes('HOLD')) {
      activePrompt = setTimeout(() => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
        activePrompt = null;
      }, 15000);
      activePrompt._msgId = msg.id;
    } else {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fast done.' } } }
        }) + '\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      }, 120);
    }
  } else if (msg.method === 'session/cancel') {
    if (activePrompt) {
      const id = activePrompt._msgId;
      clearTimeout(activePrompt);
      activePrompt = null;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } }) + '\n');
    }
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    let dir_str = dir.to_string_lossy().to_string();
    for (sid, engine) in [("sess-hold", "agy"), ("sess-fast", "opencode")] {
        pool.register_session(make_node_session_spec(
            sid,
            engine,
            sid,
            &dir_str,
            cancellable_agent_js,
        ))
        .await;
    }

    let pool_hold = pool.clone();
    let hold_task =
        tokio::spawn(async move { pool_hold.prompt_session("sess-hold", "HOLD").await });
    let pool_fast = pool.clone();
    let fast_task =
        tokio::spawn(async move { pool_fast.prompt_session("sess-fast", "FAST").await });

    // Wait briefly until sess-hold has entered Running
    for _ in 0..40 {
        if let Some(st) = pool.session_status("sess-hold").await {
            if st.status == AcpSessionStatus::Running {
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    assert!(pool.cancel_session("sess-hold").await.expect("cancel"));

    let hold_res = timeout(Duration::from_secs(3), hold_task)
        .await
        .expect("cancel timeout")
        .expect("join hold")
        .expect("hold ok");
    assert_eq!(hold_res["stopReason"], "cancelled");

    let fast_res = timeout(Duration::from_secs(3), fast_task)
        .await
        .expect("fast timeout")
        .expect("join fast")
        .expect("fast ok");
    assert_eq!(fast_res["stopReason"], "end_turn");

    assert_eq!(
        pool.session_status("sess-hold")
            .await
            .expect("st hold")
            .status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        pool.session_status("sess-fast")
            .await
            .expect("st fast")
            .status,
        AcpSessionStatus::Done
    );

    // Destroy sess-hold without affecting sess-fast
    assert!(pool.destroy_session("sess-hold").await.expect("destroy"));
    assert!(pool.session_status("sess-hold").await.is_none());
    assert!(
        pool.session_status("sess-fast")
            .await
            .expect("still exists")
            .connected
    );

    // Manual shared host shutdown terminates background subprocesses cleanly back to 0 MB
    let terminated_hosts = pool.shutdown_all_hosts().await;
    assert_eq!(terminated_hosts, 2);
    assert_eq!(pool.active_host_count(), 0);
    assert!(
        !pool
            .session_status("sess-fast")
            .await
            .expect("exists")
            .connected
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_card_ai_action_acp_executes_in_cwd_streams_and_supports_cancel() {
    let tmp_root = create_temp_dir("pulse-hub-card-ai-e2e");
    let tmp_root = std::fs::canonicalize(&tmp_root).expect("canonicalize tmp_root");
    std::fs::write(
        tmp_root.join("README.md"),
        "# Test Repo\nCard AI action working directory marker\n",
    )
    .expect("write marker file");

    let (store, bus) = in_memory_bus();
    let mut bus_rx = bus.subscribe();

    let token = "e2e-card-ai-tok".to_string();
    let (addr, _server_task) = spawn_mcp_http_server(
        store.clone(),
        bus.clone(),
        tmp_root.join("exports"),
        token.clone(),
    )
    .await;

    let action: ActionSpec = serde_json::from_value(json!({
        "id": "summarize_changes",
        "label": "总结改动 / 起草 Commit",
        "kind": "ai_prompt",
        "promptTemplate": "Work in {{cwd}}\n{{toContext}}",
        "cwd": "{{config:repoPath}}",
        "resultTopic": "dev.git.summary",
        "resultTarget": "state.aiSummary"
    }))
    .expect("parse ai_prompt action");

    let manifest = WidgetManifest {
        schema_version: "1.0".into(),
        id: "com.pulsehub.e2e-git".into(),
        name: "Git Status".into(),
        version: "0.1.0".into(),
        author: "test".into(),
        renderer: RendererKind::Schema,
        default_size: WidgetSize { w: 320, h: 210 },
        topics: vec!["dev.git".into(), "dev.git.summary".into()],
        sources: vec![],
        resolvers: vec![],
        permissions: WidgetPermissions::default(),
        config_schema: json!({
            "type": "object",
            "properties": {
                "repoPath": { "type": "string", "default": "." }
            }
        }),
        actions: vec![action.clone()],
        notification_presets: vec![],
        i18n: None,
        allow_ai_read: true,
        default_pinned: false,
        artifact: None,
    };
    let pkg = WidgetPackage {
        manifest: manifest.clone(),
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    store.upsert_widget(&pkg, 1000).expect("upsert widget");

    let mut cfg_map = Map::new();
    cfg_map.insert(
        "repoPath".into(),
        Value::String(tmp_root.to_string_lossy().to_string()),
    );
    let cwd = resolve_action_cwd(&action, &manifest.config_schema, &cfg_map, None, ".")
        .expect("resolve cwd");
    assert_eq!(cwd, tmp_root.to_string_lossy());

    let prompt = render_ai_prompt_template(
        action.prompt_template.as_deref().unwrap(),
        &manifest,
        &json!({ "title": "e2e-git", "items": [{ "title": "README.md", "detail": "modified" }] }),
        &manifest.config_schema,
        &cfg_map,
        &cwd,
        None,
    )
    .expect("render template");

    let mock_agent_js = r#"
const fs = require('fs');
const path = require('path');
const readline = require('readline');
let sessionCwd = '';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    sessionCwd = msg.params.cwd;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-card-ai' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const promptText = msg.params.prompt[0].text;
    const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
    const slowMode = promptText.includes('SLOW_CANCEL');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting cwd...' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'tool_call', title: 'git diff', status: 'completed' } }
    }) + '\n');
    if (slowMode) {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      }, 15000);
      return;
    }
    const markerOk = readme.includes('working directory marker') && sessionCwd === process.cwd();
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Summary ok=' + markerOk + '\n' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-card-ai', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '```commit\nfeat(ui): support card ai actions\n```' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let mcp_url = format!("http://{addr}/mcp");
    let (evt_tx, mut evt_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    let outcome = timeout(
        Duration::from_secs(5),
        run_acp_prompt_once(
            &node_agent_config(mock_agent_js, &cwd),
            &mcp_url,
            &token,
            &prompt,
            cancel_rx,
            evt_tx,
        ),
    )
    .await
    .expect("run timeout")
    .expect("run ok");

    let AcpRunOutcome::Completed(output) = outcome else {
        panic!("expected completed outcome");
    };
    assert!(output.text.contains("Summary ok=true"));
    assert!(output.text.contains("feat(ui): support card ai actions"));

    let mut saw_thought = false;
    let mut saw_tool = false;
    while let Ok(ev) = evt_rx.try_recv() {
        match ev {
            AcpEvent::ThoughtChunk { .. } => saw_thought = true,
            AcpEvent::ToolCall { title, .. } if title == "git diff" => saw_tool = true,
            _ => {}
        }
    }
    assert!(saw_thought && saw_tool);

    let backfill = bus
        .apply_widget_ai_action_result(
            &manifest.id,
            &action,
            &cwd,
            &output.text,
            output.structured.as_ref(),
            None,
            false,
            false,
        )
        .expect("backfill");
    assert_eq!(backfill.backfilled_state.unwrap()["aiSummary"], output.text);
    let pub_evt = timeout(Duration::from_secs(2), bus_rx.recv())
        .await
        .expect("bus recv")
        .expect("evt");
    assert_eq!(pub_evt.topic, "dev.git.summary");

    // Verify immediate cancellation aborts slow ACP run cleanly
    let (evt_tx2, _evt_rx2) = tokio::sync::mpsc::unbounded_channel();
    let (cancel_tx2, cancel_rx2) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        let _ = cancel_tx2.send(());
    });
    let cancel_outcome = timeout(
        Duration::from_secs(3),
        run_acp_prompt_once(
            &node_agent_config(mock_agent_js, cwd),
            &mcp_url,
            &token,
            "SLOW_CANCEL",
            cancel_rx2,
            evt_tx2,
        ),
    )
    .await
    .expect("cancel timeout")
    .expect("cancel ok");
    assert_eq!(cancel_outcome, AcpRunOutcome::Cancelled);

    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_pool_switches_models_gracefully_and_enforces_permission_modes() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-e2e-model-perm");
    let dir_str = dir.to_string_lossy().to_string();

    let now = EventBus::now_ms();
    store
        .upsert_acp_session(&AcpSessionCardRecord {
            x: 100.0,
            y: 120.0,
            model_switch_supported: true,
            created_at: now,
            updated_at: now,
            ..make_acp_card("sess-rich", "default", "Claude · rich", "claude", &dir_str)
        })
        .expect("insert rich");

    store
        .upsert_acp_session(&AcpSessionCardRecord {
            x: 580.0,
            y: 120.0,
            z_index: 2,
            model: Some("agy-default".into()),
            model_id: Some("agy-default".into()),
            model_switch_supported: true,
            created_at: now,
            updated_at: now,
            ..make_acp_card("sess-nomodel", "default", "Agy · fixed", "agy", &dir_str)
        })
        .expect("insert fixed");

    let rich_agent_js = r#"
const readline = require('readline');
let modelId = 'claude-sonnet-4-5';
let modeId = 'default';
let pendingPerm = null;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    if (pendingPerm && msg.id === pendingPerm.rpcId) {
      const cb = pendingPerm.resolve;
      pendingPerm = null;
      cb(msg.result);
    }
    return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'remote-rich-1',
        models: {
          currentModelId: modelId,
          availableModels: [
            { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
            { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' }
          ]
        },
        modes: {
          currentModeId: modeId,
          availableModes: [
            { id: 'default', name: 'Ask' },
            { id: 'acceptEdits', name: 'Auto edits' },
            { id: 'plan', name: 'Plan' }
          ]
        }
      }
    }) + '\n');
  } else if (method === 'session/set_model') {
    modelId = params.modelId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
  } else if (method === 'session/set_mode') {
    modeId = params.modeId;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text;
    const isMutating = promptText.includes('MUTATE');
    const rpcId = isMutating ? 501 : 502;
    const req = isMutating
      ? { toolCall: { title: 'Edit main.rs', kind: 'edit' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }] }
      : { toolCall: { title: 'Read main.rs', kind: 'read' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }] };
    new Promise((resolve) => {
      pendingPerm = { rpcId, resolve };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'session/request_permission', params: req }) + '\n');
    }).then((permRes) => {
      const outcome = permRes && permRes.outcome && permRes.outcome.optionId ? permRes.outcome.optionId : (permRes && permRes.outcome ? permRes.outcome.outcome : 'none');
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'remote-rich-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `model=${modelId};mode=${modeId};perm=${outcome}` } } }
      }) + '\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
    });
  }
});
"#;

    let unsupported_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-fixed-1' } }) + '\n');
  } else if (method === 'session/set_model' || method === 'session/set_mode') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }) + '\n');
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    let rich_info = pool
        .connect_session(make_node_session_spec(
            "sess-rich",
            "claude",
            "Claude · rich",
            &dir_str,
            rich_agent_js,
        ))
        .await
        .expect("connect rich");
    assert_eq!(rich_info.model_id.as_deref(), Some("claude-sonnet-4-5"));
    assert_eq!(rich_info.available_models.len(), 2);
    assert_eq!(rich_info.model_switch_supported, Some(true));

    let set_res = pool
        .set_session_model("sess-rich", "claude-opus-4-1")
        .await
        .expect("set model");
    assert!(set_res.supported);
    assert!(set_res.applied_live);
    assert_eq!(set_res.current_model_id.as_deref(), Some("claude-opus-4-1"));

    // Read-only mode: engine receives session/set_mode("plan"), Read is allowed, Edit is rejected
    pool.set_session_permission_mode("sess-rich", AcpPermissionMode::ReadOnly)
        .await
        .expect("set readonly");
    pool.prompt_session("sess-rich", "MUTATE file")
        .await
        .expect("prompt mutate readonly");
    let rec_after_mut = store
        .get_acp_session("sess-rich")
        .expect("get")
        .expect("some");
    assert!(rec_after_mut.timeline.iter().any(|t| matches!(
        t,
        AcpTimelineItem::Assistant { text, .. }
            if text.contains("model=claude-opus-4-1;mode=plan;perm=reject_once")
    )));

    pool.prompt_session("sess-rich", "READ file")
        .await
        .expect("prompt read readonly");
    let rec_after_read = store
        .get_acp_session("sess-rich")
        .expect("get")
        .expect("some");
    assert!(rec_after_read.timeline.iter().any(|t| matches!(
        t,
        AcpTimelineItem::Assistant { text, .. }
            if text.contains("model=claude-opus-4-1;mode=plan;perm=allow_once")
    )));

    // Auto-session mode: engine receives session/set_mode("acceptEdits") and auto-allows edits
    pool.set_session_permission_mode("sess-rich", AcpPermissionMode::AutoSession)
        .await
        .expect("set auto");
    pool.prompt_session("sess-rich", "MUTATE auto")
        .await
        .expect("prompt auto");
    let rec_after_auto = store
        .get_acp_session("sess-rich")
        .expect("get")
        .expect("some");
    assert!(rec_after_auto.timeline.iter().any(|t| matches!(
        t,
        AcpTimelineItem::Assistant { text, .. }
            if text.contains("model=claude-opus-4-1;mode=acceptEdits;perm=allow_once")
    )));

    // Graceful degradation when engine returns -32601 on session/set_model
    pool.connect_session(make_node_session_spec(
        "sess-nomodel",
        "agy",
        "Agy · fixed",
        &dir_str,
        unsupported_agent_js,
    ))
    .await
    .expect("connect nomodel");

    let nomodel_res = pool
        .set_session_model("sess-nomodel", "other-model")
        .await
        .expect("graceful set model");
    assert!(!nomodel_res.supported);
    assert!(!nomodel_res.applied_live);
    let st = pool.session_status("sess-nomodel").await.expect("status");
    assert_ne!(st.status, AcpSessionStatus::Error);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_acp_pool_archive_and_restore_via_load_and_context_fallback() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-e2e-archive-restore");
    let dir_str = dir.to_string_lossy().to_string();

    let load_capable_js = r#"
const readline = require('readline');
let resumedViaLoad = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-load-777' } }) + '\n');
  } else if (method === 'session/load') {
    resumedViaLoad = params.sessionId === 'remote-load-777';
    // Real ACP load replays old chunks; client must suppress duplicates!
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REPLAYED_OLD_CHUNK' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: params.sessionId } }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'remote-load-777', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `loaded=${resumedViaLoad}|prompt=${promptText}` } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let ctx_only_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }) + '\n');
  } else if (method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'remote-fresh-888' } }) + '\n');
  } else if (method === 'session/prompt') {
    const promptText = params.prompt[0].text;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'remote-fresh-888', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `received=${promptText}` } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    store
        .create_canvas("canvas-work", "Work")
        .expect("create canvas");
    let now = EventBus::now_ms();
    for (sid, x, script) in [
        ("sess-load", 90.0, load_capable_js),
        ("sess-ctx", 560.0, ctx_only_js),
    ] {
        store
            .upsert_acp_session(&AcpSessionCardRecord {
                args: vec!["-e".into(), script.into()],
                x,
                y: 220.0,
                z_index: 3,
                model_switch_supported: true,
                created_at: now,
                updated_at: now,
                ..make_acp_card(
                    sid,
                    "canvas-work",
                    &format!("Codex · {sid}"),
                    "codex",
                    &dir_str,
                )
            })
            .expect("insert");
    }

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    ));

    pool.register_session(make_node_session_spec(
        "sess-load",
        "codex",
        "Codex · sess-load",
        &dir_str,
        load_capable_js,
    ))
    .await;

    pool.register_session(make_node_session_spec(
        "sess-ctx",
        "codex",
        "Codex · sess-ctx",
        &dir_str,
        ctx_only_js,
    ))
    .await;

    pool.prompt_session("sess-load", "Turn 1 on load")
        .await
        .expect("turn 1 load");
    pool.prompt_session("sess-ctx", "Remember secret=42")
        .await
        .expect("turn 1 ctx");

    // Archive both
    let arch_load = pool
        .archive_session("sess-load", None)
        .await
        .expect("arch load")
        .expect("some arch load");
    let arch_ctx = pool
        .archive_session("sess-ctx", None)
        .await
        .expect("arch ctx")
        .expect("some arch ctx");
    assert!(!arch_load.visible);
    assert!(arch_load.archived_at.is_some());
    assert_eq!(arch_load.canvas_id, "canvas-work");
    assert_eq!(arch_load.x, 90.0);
    assert_eq!(
        arch_load.remote_session_id.as_deref(),
        Some("remote-load-777")
    );
    assert!(!arch_ctx.visible);
    assert!(arch_ctx.archived_at.is_some());

    // Restore both
    let rest_load = pool
        .restore_session("sess-load", None)
        .await
        .expect("rest load")
        .expect("some rest load");
    let rest_ctx = pool
        .restore_session("sess-ctx", None)
        .await
        .expect("rest ctx")
        .expect("some rest ctx");
    assert!(rest_load.visible);
    assert!(rest_load.archived_at.is_none());
    assert_eq!(rest_load.canvas_id, "canvas-work");
    assert_eq!(rest_load.x, 90.0);
    assert!(rest_ctx.visible);

    // Follow-up prompts after restore
    pool.prompt_session("sess-load", "Turn 2 after restore")
        .await
        .expect("turn 2 load");
    let rec_load = store
        .get_acp_session("sess-load")
        .expect("get")
        .expect("some");
    let full_load_text: String = rec_load
        .timeline
        .iter()
        .filter_map(|t| match t {
            AcpTimelineItem::User { text, .. } | AcpTimelineItem::Assistant { text, .. } => {
                Some(text.as_str())
            }
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(full_load_text.contains("loaded=true|prompt=Turn 2 after restore"));
    assert!(!full_load_text.contains("REPLAYED_OLD_CHUNK"));

    pool.prompt_session("sess-ctx", "What was the secret?")
        .await
        .expect("turn 2 ctx");
    let rec_ctx = store
        .get_acp_session("sess-ctx")
        .expect("get")
        .expect("some");
    let full_ctx_text: String = rec_ctx
        .timeline
        .iter()
        .filter_map(|t| match t {
            AcpTimelineItem::User { text, .. } | AcpTimelineItem::Assistant { text, .. } => {
                Some(text.as_str())
            }
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(full_ctx_text.contains("[Resumed session context from earlier messages]"));
    assert!(full_ctx_text.contains("Remember secret=42"));
    assert!(full_ctx_text.contains("What was the secret?"));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}
