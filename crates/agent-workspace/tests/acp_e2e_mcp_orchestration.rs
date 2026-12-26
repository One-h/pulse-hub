mod common;

use agent_workspace::{AcpSessionPool, AcpSessionSpec, JsonRpcResponse};
use common::{
    assistant_texts, call_mcp_tool, create_temp_dir, file_bus, in_memory_bus, make_acp_card,
    make_node_session_spec, pool_with_node_mock, spawn_mcp_http_server, spawned_session_id,
    structured_content, test_mcp_server_with_pool, wait_for_assistant_reply_containing, wait_until,
};
use hub_contracts::acp::{AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::DesktopSettings;
use hub_contracts::events::HUB_NOTIFICATION_ROUTED_TOPIC;
use hub_contracts::ipc::{AcpEvent, AcpTimelineItemRecord};
use hub_contracts::notifications::{
    AcpRouteStatus, ConditionMatchMode, ConditionOperator, NotificationActions,
    NotificationCondition, NotificationRule, NotificationSettings, RouteToAcpSessionAction,
};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn e2e_mcp_acp_spawn_enforces_concurrency_limit_and_parallel_race_guardrail() {
    let tmp_root = create_temp_dir("pulse-hub-e2e-mcp-limit");
    let cwd = tmp_root.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'mock-sess' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
    }, 3000);
  }
});
"#;

    let (store, bus) = in_memory_bus();
    let settings = DesktopSettings {
        max_concurrent_acp_sessions: 2,
        ..DesktopSettings::default()
    };
    store
        .save_desktop_settings(&settings, 100)
        .expect("save settings");

    let token = "e2e-limit-token".to_string();
    let pool = pool_with_node_mock(store.clone(), bus.clone(), &token, "claude", mock_agent_js);
    let mcp =
        test_mcp_server_with_pool(&store, &bus, tmp_root.join("exports"), token, pool.clone());

    let spawn_args = |title: &str| {
        json!({
            "title": title,
            "engine": "claude",
            "cwd": cwd,
            "initialPrompt": "HOLD"
        })
    };

    let r1 = call_mcp_tool(&mcp, 1, "acp_spawn", spawn_args("Session 1")).await;
    assert!(r1.error.is_none(), "spawn 1 error: {:?}", r1.error);
    let sid1 = spawned_session_id(&r1);

    let r2 = call_mcp_tool(&mcp, 2, "acp_spawn", spawn_args("Session 2")).await;
    assert!(r2.error.is_none(), "spawn 2 error: {:?}", r2.error);
    let sid2 = spawned_session_id(&r2);

    assert_eq!(pool.active_running_session_count().await, 2);

    // 3rd spawn must be rejected cleanly with CONCURRENCY_LIMIT_REACHED
    let r3 = call_mcp_tool(&mcp, 3, "acp_spawn", spawn_args("Session 3")).await;
    let err3 = r3.error.expect("expected CONCURRENCY_LIMIT_REACHED");
    assert!(err3.message.contains("CONCURRENCY_LIMIT_REACHED"));
    assert_eq!(
        err3.data,
        Some(json!({ "code": "CONCURRENCY_LIMIT_REACHED" }))
    );

    // Cancel one running session -> frees slot so another spawn succeeds
    let c1 = call_mcp_tool(&mcp, 4, "acp_cancel", json!({ "sessionId": sid1 })).await;
    assert!(c1.error.is_none(), "cancel 1 failed: {:?}", c1.error);
    assert_eq!(pool.active_running_session_count().await, 1);

    let r4 = call_mcp_tool(&mcp, 5, "acp_spawn", spawn_args("Session 4")).await;
    assert!(
        r4.error.is_none(),
        "spawn 4 failed after cancel: {:?}",
        r4.error
    );
    let sid4 = spawned_session_id(&r4);

    for sid in [&sid2, &sid4] {
        let _ = pool.destroy_session(sid).await;
    }

    // Parallel TOCTOU race check: with limit = 1, two concurrent acp_spawn calls must yield 1 ok + 1 CONCURRENCY_LIMIT_REACHED
    let (store2, bus2) = in_memory_bus();
    let settings2 = DesktopSettings {
        max_concurrent_acp_sessions: 1,
        ..DesktopSettings::default()
    };
    store2
        .save_desktop_settings(&settings2, 100)
        .expect("save settings2");
    let pool2 = pool_with_node_mock(
        store2.clone(),
        bus2.clone(),
        "race-tok",
        "claude",
        mock_agent_js,
    );
    let mcp2 = test_mcp_server_with_pool(
        &store2,
        &bus2,
        tmp_root.join("exports2"),
        "race-tok",
        pool2.clone(),
    );

    let (p1, p2) = tokio::join!(
        call_mcp_tool(&mcp2, 101, "acp_spawn", spawn_args("Race 1")),
        call_mcp_tool(&mcp2, 102, "acp_spawn", spawn_args("Race 2")),
    );
    let responses = [p1, p2];
    let successes: Vec<&JsonRpcResponse> = responses.iter().filter(|r| r.error.is_none()).collect();
    let rejections: Vec<&JsonRpcResponse> =
        responses.iter().filter(|r| r.error.is_some()).collect();
    assert_eq!(
        successes.len(),
        1,
        "expected strictly 1 parallel spawn success"
    );
    assert_eq!(
        rejections.len(),
        1,
        "expected strictly 1 parallel spawn rejection"
    );
    assert_eq!(
        rejections[0].error.as_ref().unwrap().data,
        Some(json!({ "code": "CONCURRENCY_LIMIT_REACHED" }))
    );

    let winner_sid = spawned_session_id(successes[0]);
    let _ = pool2.destroy_session(&winner_sid).await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_mcp_acp_send_queues_with_source_and_cancel_preserves_history() {
    let tmp_root = create_temp_dir("pulse-hub-e2e-mcp-send-cancel");
    let cwd = tmp_root.to_string_lossy().to_string();
    let cancel_marker = tmp_root.join("cancelled.txt");

    let mock_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const cancelFile = {};
const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', (line) => {{
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1 }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'mock-ctrl-sess' }} }}) + '\n');
  }} else if (msg.method === 'session/cancel') {{
    fs.writeFileSync(cancelFile, 'cancelled\n', 'utf8');
  }} else if (msg.method === 'session/prompt') {{
    const text = msg.params.prompt[0].text;
    const emit = (reply) => {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{ sessionId: 'mock-ctrl-sess', update: {{ sessionUpdate: 'agent_message_chunk', content: {{ type: 'text', text: reply }} }} }}
      }}) + '\n');
      process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
    }};
    if (text.includes('SHORT_HOLD')) {{
      setTimeout(() => emit('reply-short'), 250);
    }} else if (text.includes('LONG_HOLD')) {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {{ sessionId: 'mock-ctrl-sess', update: {{ sessionUpdate: 'agent_thought_chunk', content: {{ type: 'text', text: 'LONG_STARTED' }} }} }}
      }}) + '\n');
      setTimeout(() => emit('reply-long'), 15000);
    }} else {{
      emit('reply-' + text);
    }}
  }}
}});
"#,
        serde_json::to_string(&cancel_marker.to_string_lossy().to_string()).expect("json")
    );

    let (store, bus) = in_memory_bus();
    store
        .save_desktop_settings(&DesktopSettings::default(), 100)
        .expect("save");
    let token = "e2e-send-cancel-tok".to_string();
    let pool = pool_with_node_mock(store.clone(), bus.clone(), &token, "claude", &mock_agent_js);
    let mcp =
        test_mcp_server_with_pool(&store, &bus, tmp_root.join("exports"), token, pool.clone());

    // 1. Spawn Coordinator card (idle parent)
    let parent_resp = call_mcp_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "title": "Coordinator",
            "engine": "claude",
            "cwd": cwd
        }),
    )
    .await;
    assert!(parent_resp.error.is_none());
    let parent_id = spawned_session_id(&parent_resp);

    // 2. Spawn Worker card with parentSessionId + SHORT_HOLD initialPrompt
    let child_resp = call_mcp_tool(
        &mcp,
        2,
        "acp_spawn",
        json!({
            "title": "Worker",
            "engine": "claude",
            "cwd": cwd,
            "parentSessionId": parent_id,
            "initialPrompt": "SHORT_HOLD step-1"
        }),
    )
    .await;
    assert!(
        child_resp.error.is_none(),
        "child spawn error: {:?}",
        child_resp.error
    );
    let child_id = spawned_session_id(&child_resp);

    // 3. Immediately queue a follow-up command via acp_send while running
    let queued_send = timeout(
        Duration::from_millis(500),
        call_mcp_tool(
            &mcp,
            3,
            "acp_send",
            json!({
                "sessionId": child_id,
                "prompt": "FAST step-2",
                "source": { "sessionId": parent_id }
            }),
        ),
    )
    .await
    .expect("acp_send should be non-blocking");
    assert!(queued_send.error.is_none());
    let send_out = structured_content(&queued_send);
    assert_eq!(send_out["ok"], true);
    assert_eq!(send_out["sessionId"], child_id);
    assert_eq!(send_out["queued"], true);

    // 4. Wait until both step-1 and queued step-2 complete naturally in FIFO order
    wait_until(
        Duration::from_secs(5),
        Duration::from_millis(30),
        "queued step-2 completion",
        || async {
            let snap = pool
                .get_session_timeline(&child_id)
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Done
                && snap.queued_prompts.is_empty()
                && assistant_texts(&snap.items)
                    .iter()
                    .any(|t| t.contains("reply-FAST step-2"))
        },
    )
    .await;

    let snap_after_queue = pool.get_session_timeline(&child_id).await.expect("snap");
    let user_sources: Vec<(String, Option<String>, Option<String>)> = snap_after_queue
        .items
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItemRecord::User { text, source, .. } => Some((
                text.clone(),
                source.as_ref().map(|s| s.kind.clone()),
                source.as_ref().and_then(|s| s.label.clone()),
            )),
            _ => None,
        })
        .collect();
    assert_eq!(
        user_sources,
        vec![
            (
                "SHORT_HOLD step-1".into(),
                Some("acp_spawn".into()),
                Some("Coordinator".into())
            ),
            (
                "FAST step-2".into(),
                Some("acp_send".into()),
                Some("Coordinator".into())
            ),
        ]
    );

    // 5. Trigger a slow turn + queued step-4, wait until started, then cancel via acp_cancel
    let long_send = call_mcp_tool(
        &mcp,
        4,
        "acp_send",
        json!({
            "sessionId": child_id,
            "prompt": "LONG_HOLD step-3",
            "source": "scheduler"
        }),
    )
    .await;
    assert!(long_send.error.is_none());
    assert_eq!(structured_content(&long_send)["queued"], false);

    let step4_queued = call_mcp_tool(
        &mcp,
        5,
        "acp_send",
        json!({
            "sessionId": child_id,
            "prompt": "PENDING step-4"
        }),
    )
    .await;
    assert_eq!(structured_content(&step4_queued)["queued"], true);

    wait_until(
        Duration::from_secs(3),
        Duration::from_millis(20),
        "LONG_HOLD did not start",
        || async {
            let snap = pool
                .get_session_timeline(&child_id)
                .await
                .expect("timeline");
            snap.items.iter().any(|item| {
                matches!(item, AcpTimelineItemRecord::Thought { text, .. } if text.contains("LONG_STARTED"))
            })
        },
    )
    .await;

    let cancel_resp = call_mcp_tool(&mcp, 6, "acp_cancel", json!({ "sessionId": child_id })).await;
    assert!(
        cancel_resp.error.is_none(),
        "acp_cancel error: {:?}",
        cancel_resp.error
    );
    let cancel_out = structured_content(&cancel_resp);
    assert_eq!(cancel_out["ok"], true);
    assert_eq!(cancel_out["cancelled"], true);
    assert_eq!(cancel_out["status"], "idle");

    assert!(
        cancel_marker.exists(),
        "expected session/cancel delivered to mock agent"
    );
    assert_eq!(pool.active_running_session_count().await, 0);

    // History and pending queue are preserved intact after cancel
    let snap_final = pool
        .get_session_timeline(&child_id)
        .await
        .expect("final timeline");
    let assistant_replies = assistant_texts(&snap_final.items);
    assert!(assistant_replies.iter().any(|t| t.contains("reply-short")));
    assert!(assistant_replies
        .iter()
        .any(|t| t.contains("reply-FAST step-2")));
    assert_eq!(snap_final.queued_prompts.len(), 1);
    assert_eq!(snap_final.queued_prompts[0].text, "PENDING step-4");

    let persisted_rows = store
        .list_acp_timeline_entries(&child_id)
        .expect("list persisted messages");
    assert!(
        persisted_rows.len() >= 4,
        "expected persisted message history"
    );

    let _ = pool.destroy_session(&child_id).await;
    let _ = pool.destroy_session(&parent_id).await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_cross_canvas_acp_pool_populates_mcp_acp_list_and_acp_read() {
    let (store, bus) = in_memory_bus();
    store
        .create_canvas("canvas-b", "Backend")
        .expect("create canvas-b");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "canvas-b".into(),
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("settings");

    let token = "e2e-acp-mcp-tok".to_string();
    let (addr, _server_task) = spawn_mcp_http_server(
        store.clone(),
        bus.clone(),
        std::env::temp_dir().join("pulse-hub-e2e-acp-mcp-exports"),
        token.clone(),
    )
    .await;

    let tmp_root = create_temp_dir("pulse-hub-e2e-cross-canvas-acp");
    let dir_a = tmp_root.join("alpha");
    let dir_b = tmp_root.join("beta");
    let dir_c = tmp_root.join("gamma");
    std::fs::create_dir_all(&dir_a).expect("dir_a");
    std::fs::create_dir_all(&dir_b).expect("dir_b");
    std::fs::create_dir_all(&dir_c).expect("dir_c");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let mcpUrl = '';
let mcpAuth = '';
let sessionId = 'remote-default';

async function callMcp(name, args) {
  const res = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': mcpAuth },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now() + Math.floor(Math.random() * 1000),
      method: 'tools/call',
      params: { name, arguments: args }
    })
  });
  return res.json();
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    const cwd = (msg.params && msg.params.cwd) || '';
    const servers = (msg.params && msg.params.mcpServers) || [];
    mcpUrl = servers[0]?.url || '';
    mcpAuth = servers[0]?.headers?.[0]?.value || '';
    const isAlpha = cwd.endsWith('alpha');
    const isBeta = cwd.endsWith('beta');
    sessionId = isAlpha ? 'remote-claude-alpha' : isBeta ? 'remote-codex-beta' : 'remote-agy-gamma';
    const model = isAlpha ? 'claude-sonnet-4' : isBeta ? 'gpt-5-codex' : 'gemini-2.5-pro';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId, model }
    }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const promptText = msg.params?.prompt?.[0]?.text || '';
    if (promptText.includes('PEER_AWARE_AUDIT')) {
      const listRpc = await callMcp('acp_list', { excludeSessionId: 'card-agy-c' });
      const listData = listRpc.result.structuredContent;
      const firstId = listData.sessions[0].sessionId;
      const readCompactRpc = await callMcp('acp_read', { sessionId: firstId, includeToolCalls: false });
      const readFullRpc = await callMcp('acp_read', { sessionId: firstId, includeToolCalls: true });
      const summary = JSON.stringify({
        activeCanvasId: listData.activeCanvasId,
        orderedIds: listData.sessions.map(s => ({ id: s.sessionId, cur: s.isCurrentCanvas, model: s.model, prompt: s.lastUserPrompt })),
        compactHasInput: readCompactRpc.result.structuredContent.messages.some(m => m.input !== undefined),
        fullHasInput: readFullRpc.result.structuredContent.messages.some(m => m.input && m.input.file === 'src/auth.rs'),
      });
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } }
      }) + '\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      return;
    }

    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-inspect-1',
          title: 'Read auth module',
          kind: 'read',
          status: 'running',
          rawInput: { file: 'src/auth.rs' },
          locations: [{ path: 'src/auth.rs' }]
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-inspect-1',
          status: 'completed',
          rawOutput: { lines: 42 }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reviewed ' + sessionId } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let cards = [
        (
            "card-claude-a",
            "canvas-b",
            "Claude · Backend",
            "claude",
            &dir_a,
        ),
        (
            "card-codex-b",
            DEFAULT_CANVAS_ID,
            "Codex · Default",
            "codex",
            &dir_b,
        ),
        ("card-agy-c", "canvas-b", "AGY · Coordinator", "agy", &dir_c),
    ];
    for (sid, cid, title, engine, dir) in cards {
        store
            .upsert_acp_session(&AcpSessionCardRecord {
                args: vec!["-e".into(), mock_agent_js.into()],
                model_switch_supported: true,
                x: 0.0,
                y: 0.0,
                w: 400,
                h: 320,
                ..make_acp_card(sid, cid, title, engine, &dir.to_string_lossy())
            })
            .expect("upsert card");
    }

    let mcp_url = format!("http://{addr}/mcp");
    let pool = Arc::new(AcpSessionPool::new(store, bus.clone(), mcp_url, token));
    pool.hydrate_from_store().await;

    // Prompt card-claude-a first (canvas-b), then wait a moment and prompt card-codex-b (default, newer updatedAt)
    pool.prompt_session_with_display(
        "card-claude-a",
        "[Pulse Hub ACP Session]\nactiveCanvasId: canvas-b\nUser request:\nAudit auth.rs",
        Some("Audit auth.rs"),
    )
    .await
    .expect("prompt claude");
    tokio::time::sleep(Duration::from_millis(25)).await;
    pool.prompt_session("card-codex-b", "Inspect default canvas")
        .await
        .expect("prompt codex");

    // Subscribe to pool events so we read the exact JSON reply streamed by card-agy-c
    let mut rx = pool.subscribe();
    let pool_clone = Arc::clone(&pool);
    let agy_handle = tokio::spawn(async move {
        pool_clone
            .prompt_session("card-agy-c", "Run PEER_AWARE_AUDIT across engines")
            .await
    });

    let mut agy_reply = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline {
        match timeout(Duration::from_secs(2), rx.recv()).await {
            Ok(Ok(ev)) if ev.session_id == "card-agy-c" => match ev.event {
                AcpEvent::TextChunk { text } => agy_reply.push_str(&text),
                AcpEvent::TurnFinished { .. } => break,
                _ => {}
            },
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }
    agy_handle
        .await
        .expect("join")
        .expect("agy prompt succeeded");

    let parsed: Value = serde_json::from_str(&agy_reply).expect("valid JSON summary from AGY");
    assert_eq!(parsed["activeCanvasId"], "canvas-b");
    let ordered = parsed["orderedIds"].as_array().expect("orderedIds");
    assert_eq!(ordered.len(), 2);
    // card-claude-a is on active canvas-b -> pinned BEFORE card-codex-b even though codex ran later!
    assert_eq!(ordered[0]["id"], "card-claude-a");
    assert_eq!(ordered[0]["cur"], true);
    assert_eq!(ordered[0]["model"], "claude-sonnet-4");
    assert_eq!(ordered[0]["prompt"], "Audit auth.rs");
    assert_eq!(ordered[1]["id"], "card-codex-b");
    assert_eq!(ordered[1]["cur"], false);
    assert_eq!(ordered[1]["model"], "gpt-5-codex");
    assert_eq!(parsed["compactHasInput"], false);
    assert_eq!(parsed["fullHasInput"], true);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_rule_event_routes_to_target_acp_session_with_dedup_pause_and_archived_guard() {
    let tmp_root = create_temp_dir("pulse-hub-rule-acp-e2e");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: false } }
    }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id,
      result: { sessionId: 'mock-acp-95' }
    }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'mock-acp-95',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Handled: ' + text } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' }
    }) + '\n');
  }
});
"#;

    let (store, bus) = in_memory_bus();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:0/mcp".into(),
        "tok".into(),
    ));
    bus.set_acp_route_deliverer(pool.clone());

    let cwd_str = tmp_root.to_string_lossy().to_string();
    let live_card = AcpSessionCardRecord {
        args: vec!["-e".into(), mock_agent_js.into()],
        x: 120.0,
        y: 120.0,
        h: 360,
        model_switch_supported: true,
        ..make_acp_card(
            "sess-route-live",
            DEFAULT_CANVAS_ID,
            "Ops Responder",
            "claude",
            &cwd_str,
        )
    };
    store
        .upsert_acp_session(&live_card)
        .expect("save live card");
    pool.register_session(make_node_session_spec(
        &live_card.session_id,
        &live_card.engine,
        &live_card.title,
        &cwd_str,
        mock_agent_js,
    ))
    .await;

    let archived_card = AcpSessionCardRecord {
        session_id: "sess-route-archived".into(),
        title: "Archived Card".into(),
        visible: false,
        archived: true,
        archived_at: Some(1500),
        ..live_card.clone()
    };
    store
        .upsert_acp_session(&archived_card)
        .expect("save archived card");

    let mut bus_rx = bus.subscribe();
    let mut acp_rx = pool.subscribe();
    let mut routing_rx = bus.notifications().subscribe_routing_updates();

    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Auto Triage".into(),
            enabled: true,
            topic: "ops.error".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "level".into(),
                op: ConditionOperator::Eq,
                value: Some(json!("critical")),
            }],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: Some("{{fingerprint}}".into()),
            dedup_ttl_sec: 300,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "sess-route-live".into(),
                    prompt_template: "Diagnose {{fingerprint}} in {{component}}".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
            source_widget_id: Some("com.example.sentry-like".into()),
            created_at: 0,
            updated_at: 0,
        })
        .expect("save live rule");

    bus.publish(
        "ops.error",
        json!({ "level": "critical", "fingerprint": "FP-101", "component": "payments" }),
        "widget:com.example.sentry-like",
    );

    let mut saw_user_prompt = false;
    let mut saw_handled_chunk = false;
    timeout(Duration::from_secs(5), async {
        while !saw_user_prompt || !saw_handled_chunk {
            if let Ok(ev) = acp_rx.recv().await {
                if ev.session_id != "sess-route-live" {
                    continue;
                }
                match ev.event {
                    AcpEvent::UserPrompt {
                        text, source_label, ..
                    } if text == "Diagnose FP-101 in payments"
                        && source_label.as_deref() == Some("Auto Triage") =>
                    {
                        saw_user_prompt = true;
                    }
                    AcpEvent::TextChunk { text }
                        if text.starts_with("Handled:")
                            && text.contains("Diagnose FP-101 in payments") =>
                    {
                        saw_handled_chunk = true;
                    }
                    _ => {}
                }
            }
        }
    })
    .await
    .expect("live ACP turn timeout");

    let routed_evt = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("routed bus event timeout");
    assert_eq!(
        routed_evt
            .payload
            .get("targetSessionId")
            .and_then(|v| v.as_str()),
        Some("sess-route-live")
    );

    bus.notifications()
        .save_rule(&NotificationRule {
            id: String::new(),
            name: "Route To Archived".into(),
            enabled: true,
            topic: "ops.archived".into(),
            match_mode: ConditionMatchMode::All,
            conditions: Vec::new(),
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions {
                route_to_acp_session: Some(RouteToAcpSessionAction {
                    enabled: true,
                    target_session_id: "sess-route-archived".into(),
                    prompt_template: "Never arrives".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        })
        .expect("save archived rule");

    bus.publish("ops.archived", json!({}), "push:http");
    let archived_fail = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(entry) = routing_rx.recv().await {
                if entry.target_session_id == "sess-route-archived"
                    && entry.status == AcpRouteStatus::Failed
                {
                    return entry;
                }
            }
        }
    })
    .await
    .expect("archived failure entry");
    assert!(archived_fail
        .error_message
        .as_deref()
        .unwrap_or_default()
        .contains("archived"));

    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: true,
            ..NotificationSettings::default()
        })
        .expect("pause routing");
    let before_count = bus
        .notifications()
        .list_acp_routing_history(50)
        .expect("history before")
        .len();
    bus.publish(
        "ops.error",
        json!({ "level": "critical", "fingerprint": "FP-999", "component": "auth" }),
        "push:http",
    );
    tokio::time::sleep(Duration::from_millis(120)).await;
    let after_count = bus
        .notifications()
        .list_acp_routing_history(50)
        .expect("history after")
        .len();
    assert_eq!(after_count, before_count);

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_spawn_system_prompt_persists_injects_first_turn_and_reapplies_on_reset_and_reopen()
{
    let tmp_root = create_temp_dir("pulse-hub-e2e-sys-prompt");
    let cwd = tmp_root.to_string_lossy().to_string();
    let db_path = tmp_root.join("state.sqlite");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: false } }
    }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId: 'remote-sys-' + process.pid }
    }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'WIRE>>' + text + '<<WIRE' }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let (store, bus) = file_bus(&db_path);
    store
        .create_canvas("canvas-ops", "Ops Patrol")
        .expect("create canvas");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "canvas-ops".into(),
                ..DesktopSettings::default()
            },
            100,
        )
        .expect("settings");

    let pool = pool_with_node_mock(
        store.clone(),
        bus.clone(),
        "tok-sys",
        "claude",
        mock_agent_js,
    );
    let mcp = test_mcp_server_with_pool(
        &store,
        &bus,
        tmp_root.join("exports"),
        "tok-sys",
        pool.clone(),
    );

    // 1. acp_spawn with systemPrompt + initialPrompt injects <=3-line default context + systemPrompt on Turn 1
    let spawn_resp = call_mcp_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "canvasId": "canvas-ops",
            "title": "CI Watcher",
            "engine": "claude",
            "cwd": cwd,
            "systemPrompt": "Role: Release Guard.\nAlways verify CI logs before approving.",
            "initialPrompt": "Check CI status"
        }),
    )
    .await;
    assert!(
        spawn_resp.error.is_none(),
        "spawn err: {:?}",
        spawn_resp.error
    );
    let sid = spawned_session_id(&spawn_resp);

    let turn1_wire = wait_for_assistant_reply_containing(
        &pool,
        &sid,
        "Check CI status",
        Duration::from_secs(5),
        false,
    )
    .await;
    assert!(turn1_wire.contains("[Pulse Hub Context]"));
    assert!(turn1_wire.contains(&format!(
        "canvasId: canvas-ops | activeCanvasId: canvas-ops | sessionId: {sid}"
    )));
    for tool in [
        "acp_list",
        "acp_read",
        "acp_spawn",
        "acp_send",
        "canvas_context",
        "ui_ask",
    ] {
        assert!(
            turn1_wire.contains(tool),
            "missing MCP tool {tool} in Turn 1 wire"
        );
    }
    assert!(turn1_wire.contains(
        "[System Prompt]\nRole: Release Guard.\nAlways verify CI logs before approving."
    ));
    assert!(turn1_wire.contains("User request: Check CI status"));
    let ctx_block = turn1_wire
        .split("WIRE>>")
        .nth(1)
        .unwrap()
        .split("\n\n[System Prompt]")
        .next()
        .unwrap();
    assert!(
        ctx_block.lines().count() <= 3,
        "default context block must be <= 3 lines, got:\n{ctx_block}"
    );

    // acp_read strips injected system & context prefixes cleanly
    let read_resp = call_mcp_tool(&mcp, 2, "acp_read", json!({ "sessionId": sid })).await;
    let read_msgs = structured_content(&read_resp)["messages"]
        .as_array()
        .unwrap();
    assert_eq!(read_msgs[0]["kind"], "user");
    assert_eq!(read_msgs[0]["text"], "Check CI status");

    // 2. Turn 2 on live process sends user prompt without repeating systemPrompt or context header
    call_mcp_tool(
        &mcp,
        3,
        "acp_send",
        json!({ "sessionId": sid, "prompt": "Follow up build" }),
    )
    .await;
    let turn2_wire = wait_for_assistant_reply_containing(
        &pool,
        &sid,
        "Follow up build",
        Duration::from_secs(5),
        false,
    )
    .await;
    assert_eq!(turn2_wire, "WIRE>>Follow up build<<WIRE");

    // 3. Reset session clears timeline while preserving persisted systemPrompt; next prompt re-injects both
    pool.reset_session(&sid).await.expect("reset session");
    let saved_after_reset = store
        .get_acp_session(&sid)
        .expect("get after reset")
        .expect("exists");
    assert_eq!(
        saved_after_reset.system_prompt.as_deref(),
        Some("Role: Release Guard.\nAlways verify CI logs before approving.")
    );
    assert!(saved_after_reset.timeline.is_empty());

    call_mcp_tool(
        &mcp,
        4,
        "acp_send",
        json!({ "sessionId": sid, "prompt": "Fresh round task" }),
    )
    .await;
    let reset_turn_wire = wait_for_assistant_reply_containing(
        &pool,
        &sid,
        "Fresh round task",
        Duration::from_secs(5),
        false,
    )
    .await;
    assert!(reset_turn_wire.contains("[Pulse Hub Context]"));
    assert!(reset_turn_wire.contains(
        "[System Prompt]\nRole: Release Guard.\nAlways verify CI logs before approving."
    ));
    assert!(reset_turn_wire.contains("User request: Fresh round task"));

    // 4. Archive + reopen via fresh SQLite StateStore & hydrated pool preserves systemPrompt and re-injects on reopen
    pool.archive_session(&sid, None).await.expect("archive");
    pool.shutdown_all().await;
    drop(pool);
    drop(mcp);
    drop(bus);
    drop(store);

    let (reopened_store, reopened_bus) = file_bus(&db_path);
    let reopened_pool = pool_with_node_mock(
        reopened_store,
        reopened_bus.clone(),
        "tok-sys",
        "claude",
        mock_agent_js,
    );
    reopened_pool.hydrate_from_store().await;
    let restored = reopened_pool
        .restore_session(&sid, None)
        .await
        .expect("restore")
        .expect("restored card");
    assert_eq!(
        restored.system_prompt.as_deref(),
        Some("Role: Release Guard.\nAlways verify CI logs before approving.")
    );

    reopened_pool
        .send_prompt(&sid, "After reopen turn", None)
        .await
        .expect("send after reopen");
    let reopen_wire = wait_for_assistant_reply_containing(
        &reopened_pool,
        &sid,
        "After reopen turn",
        Duration::from_secs(5),
        false,
    )
    .await;
    assert!(reopen_wire.contains("[Pulse Hub Context]"));
    assert!(reopen_wire.contains(
        "[System Prompt]\nRole: Release Guard.\nAlways verify CI logs before approving."
    ));
    assert!(reopen_wire.contains("[Resumed session context from earlier messages]"));
    assert!(reopen_wire.contains("Fresh round task"));
    assert!(reopen_wire.contains("After reopen turn"));

    // 5. Manually created card (no systemPrompt) with pre-wrapped frontend first-turn prompt avoids double-injection and keeps timeline clean
    reopened_pool
        .register_session_in_canvas(
            AcpSessionSpec {
                canvas_id: "canvas-ops".into(),
                ..make_node_session_spec(
                    "manual-card-1",
                    "claude",
                    "Manual Card",
                    &cwd,
                    mock_agent_js,
                )
            },
            Some("canvas-ops"),
        )
        .await;
    let fe_wrapped = "[Pulse Hub Context]\ncanvasId: canvas-ops | activeCanvasId: canvas-ops | sessionId: manual-card-1\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\nUser request: Inspect manually";
    reopened_pool
        .send_prompt_with_display("manual-card-1", fe_wrapped, Some("Inspect manually"), None)
        .await
        .expect("manual turn 1");
    let manual_wire = wait_for_assistant_reply_containing(
        &reopened_pool,
        "manual-card-1",
        "Inspect manually",
        Duration::from_secs(5),
        false,
    )
    .await;
    assert_eq!(manual_wire.matches("[Pulse Hub Context]").count(), 1);
    assert!(!manual_wire.contains("[System Prompt]"));
    assert!(manual_wire.contains("User request: Inspect manually"));
    let manual_snap = reopened_pool
        .get_session_timeline("manual-card-1")
        .await
        .expect("manual snap");
    assert!(matches!(
        &manual_snap.items[0],
        AcpTimelineItemRecord::User { text, .. } if text == "Inspect manually"
    ));

    reopened_pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}
