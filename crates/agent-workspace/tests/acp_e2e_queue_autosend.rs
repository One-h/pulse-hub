mod common;

use agent_workspace::AcpSessionPool;
use common::{assistant_texts, create_temp_dir, in_memory_bus, make_node_session_spec, wait_until};
use hub_contracts::acp::{AcpPermissionMode, AcpSessionStatus};
use hub_contracts::ipc::AcpTimelineItemRecord;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

fn user_texts(items: &[AcpTimelineItemRecord]) -> Vec<String> {
    items
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItemRecord::User { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

const FIFO_MOCK_AGENT_JS: &str = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function extractUserText(raw) {
  const idx = raw.lastIndexOf('User request:');
  if (idx >= 0) {
    return raw.slice(idx + 'User request:'.length).trim();
  }
  return raw.trim();
}

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-fifo-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const clean = extractUserText(msg.params.prompt[0].text);
    const delayMs = clean.includes('HOLD_TURN') ? 160 : 40;
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'reply:' + clean }
          }
        }
      }) + '\n');
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { stopReason: 'end_turn' }
      }) + '\n');
    }, delayMs);
  }
});
"#;

#[tokio::test]
async fn e2e_queued_prompts_autosend_fifo_when_forwarder_delays_over_200ms() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-issue270-slow-fwd");
    let dir_str = dir.to_string_lossy().to_string();

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));
    // Reproduces the >200ms lifecycle forwarder delay that previously triggered the
    // 200ms turn_settled_notify timeout race and stranded queued prompts in Done state.
    pool.set_forwarder_turn_finished_delay_for_test(Duration::from_millis(350));

    // 1. Verify `send_prompt` (`run_turn_loop` path) with 2 queued prompts.
    pool.register_session(make_node_session_spec(
        "sess-slow-loop",
        "claude",
        "Slow Forwarder Loop",
        &dir_str,
        FIFO_MOCK_AGENT_JS,
    ))
    .await;

    let first = pool
        .send_prompt("sess-slow-loop", "HOLD_TURN initial", None)
        .await
        .expect("send initial");
    assert!(!first.queued);

    let q1 = pool
        .send_prompt("sess-slow-loop", "排队 #1", None)
        .await
        .expect("queue #1");
    assert!(q1.queued, "expected 排队 #1 to enter queue");

    let q2 = pool
        .send_prompt("sess-slow-loop", "排队 #2", None)
        .await
        .expect("queue #2");
    assert!(q2.queued, "expected 排队 #2 to enter queue");

    wait_until(
        Duration::from_secs(8),
        Duration::from_millis(30),
        "all 3 turns completed in FIFO order despite 350ms forwarder delay",
        || async {
            let snap = pool
                .get_session_timeline("sess-slow-loop")
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Done
                && snap.queued_prompts.is_empty()
                && assistant_texts(&snap.items).len() == 3
        },
    )
    .await;

    let snap = pool
        .get_session_timeline("sess-slow-loop")
        .await
        .expect("final timeline");
    assert_eq!(snap.status, AcpSessionStatus::Done);
    assert!(snap.queued_prompts.is_empty());
    assert_eq!(
        user_texts(&snap.items),
        vec![
            "HOLD_TURN initial".to_string(),
            "排队 #1".to_string(),
            "排队 #2".to_string(),
        ]
    );
    assert_eq!(
        assistant_texts(&snap.items),
        vec![
            "reply:HOLD_TURN initial".to_string(),
            "reply:排队 #1".to_string(),
            "reply:排队 #2".to_string(),
        ]
    );

    // 2. Verify `prompt_session` (`prompt_session_internal` path) also auto-drains queued prompts.
    pool.register_session(make_node_session_spec(
        "sess-slow-direct",
        "codex",
        "Slow Forwarder Direct",
        &dir_str,
        FIFO_MOCK_AGENT_JS,
    ))
    .await;

    let pool_direct = pool.clone();
    let direct_task = tokio::spawn(async move {
        pool_direct
            .prompt_session("sess-slow-direct", "HOLD_TURN direct-0")
            .await
    });

    wait_until(
        Duration::from_secs(3),
        Duration::from_millis(15),
        "direct prompt enters Running",
        || async {
            pool.session_status("sess-slow-direct")
                .await
                .is_some_and(|st| st.status == AcpSessionStatus::Running)
        },
    )
    .await;

    let dq1 = pool
        .send_prompt("sess-slow-direct", "排队 #A", None)
        .await
        .expect("queue #A");
    assert!(dq1.queued);
    let dq2 = pool
        .send_prompt("sess-slow-direct", "排队 #B", None)
        .await
        .expect("queue #B");
    assert!(dq2.queued);

    let direct_res = timeout(Duration::from_secs(5), direct_task)
        .await
        .expect("direct prompt timeout")
        .expect("join direct")
        .expect("direct ok");
    assert_eq!(direct_res["stopReason"], "end_turn");

    wait_until(
        Duration::from_secs(8),
        Duration::from_millis(30),
        "direct session queued prompts auto-drained in FIFO order",
        || async {
            let snap = pool
                .get_session_timeline("sess-slow-direct")
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Done
                && snap.queued_prompts.is_empty()
                && assistant_texts(&snap.items).len() == 3
        },
    )
    .await;

    let direct_snap = pool
        .get_session_timeline("sess-slow-direct")
        .await
        .expect("final direct timeline");
    assert_eq!(
        assistant_texts(&direct_snap.items),
        vec![
            "reply:HOLD_TURN direct-0".to_string(),
            "reply:排队 #A".to_string(),
            "reply:排队 #B".to_string(),
        ]
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_queued_prompts_autosend_when_forwarder_delay_exceeds_drain_window() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-issue270-extreme-slow-fwd");
    let dir_str = dir.to_string_lossy().to_string();

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));
    // Delay exceeds the 1000ms drain timeout: `run_single_turn` must settle deterministically,
    // advance the queue, and ignore stale TurnFinished from turn 1 when turn 2 is running.
    pool.set_forwarder_turn_finished_delay_for_test(Duration::from_millis(1250));

    pool.register_session(make_node_session_spec(
        "sess-extreme-slow",
        "claude",
        "Extreme Slow Forwarder",
        &dir_str,
        FIFO_MOCK_AGENT_JS,
    ))
    .await;

    let first = pool
        .send_prompt("sess-extreme-slow", "HOLD_TURN first", None)
        .await
        .expect("send first");
    assert!(!first.queued);

    let q1 = pool
        .send_prompt("sess-extreme-slow", "排队 #1", None)
        .await
        .expect("queue #1");
    assert!(q1.queued);

    let q2 = pool
        .send_prompt("sess-extreme-slow", "排队 #2", None)
        .await
        .expect("queue #2");
    assert!(q2.queued);

    wait_until(
        Duration::from_secs(12),
        Duration::from_millis(40),
        "all 3 turns completed even when forwarder exceeds drain timeout",
        || async {
            let snap = pool
                .get_session_timeline("sess-extreme-slow")
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Done
                && snap.queued_prompts.is_empty()
                && assistant_texts(&snap.items)
                    .iter()
                    .any(|t| t.contains("reply:排队 #2"))
        },
    )
    .await;

    let snap = pool
        .get_session_timeline("sess-extreme-slow")
        .await
        .expect("timeline");
    assert_eq!(snap.status, AcpSessionStatus::Done);
    assert!(snap.queued_prompts.is_empty());
    assert_eq!(
        user_texts(&snap.items),
        vec![
            "HOLD_TURN first".to_string(),
            "排队 #1".to_string(),
            "排队 #2".to_string(),
        ]
    );
    let replies = assistant_texts(&snap.items).join("\n");
    let idx0 = replies
        .find("reply:HOLD_TURN first")
        .unwrap_or_else(|| panic!("missing first reply in: {replies}"));
    let idx1 = replies
        .find("reply:排队 #1")
        .unwrap_or_else(|| panic!("missing 排队 #1 reply in: {replies}"));
    let idx2 = replies
        .find("reply:排队 #2")
        .unwrap_or_else(|| panic!("missing 排队 #2 reply in: {replies}"));
    assert!(
        idx0 < idx1 && idx1 < idx2,
        "expected FIFO reply order, got: {replies}"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_queued_prompts_autosend_when_turn_finished_missing_or_broadcast_lagged() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-issue270-no-turn-finished");
    let dir_str = dir.to_string_lossy().to_string();

    // Part A: `prompt()` returns Ok while no independent TurnFinished event reaches the forwarder.
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));
    pool.set_suppress_forwarder_turn_finished_for_test(true);

    pool.register_session(make_node_session_spec(
        "sess-no-turn-finished",
        "claude",
        "No TurnFinished",
        &dir_str,
        FIFO_MOCK_AGENT_JS,
    ))
    .await;

    let first = pool
        .send_prompt("sess-no-turn-finished", "HOLD_TURN alpha", None)
        .await
        .expect("send alpha");
    assert!(!first.queued);

    let q1 = pool
        .send_prompt("sess-no-turn-finished", "排队 #1", None)
        .await
        .expect("queue #1");
    assert!(q1.queued);

    let q2 = pool
        .send_prompt("sess-no-turn-finished", "排队 #2", None)
        .await
        .expect("queue #2");
    assert!(q2.queued);

    wait_until(
        Duration::from_secs(10),
        Duration::from_millis(40),
        "queued prompts auto-sent even when TurnFinished event is never emitted",
        || async {
            let snap = pool
                .get_session_timeline("sess-no-turn-finished")
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Done
                && snap.queued_prompts.is_empty()
                && assistant_texts(&snap.items).len() == 3
        },
    )
    .await;

    let snap = pool
        .get_session_timeline("sess-no-turn-finished")
        .await
        .expect("final timeline");
    assert_eq!(snap.status, AcpSessionStatus::Done);
    assert!(snap.queued_prompts.is_empty());
    assert_eq!(
        assistant_texts(&snap.items),
        vec![
            "reply:HOLD_TURN alpha".to_string(),
            "reply:排队 #1".to_string(),
            "reply:排队 #2".to_string(),
        ]
    );
    pool.shutdown_all().await;

    // Part B: Real broadcast channel lag (>512 rapid chunks in turn 1) must not kill the
    // forwarder or strand queued prompts.
    let burst_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

function extractUserText(raw) {
  const idx = raw.lastIndexOf('User request:');
  return idx >= 0 ? raw.slice(idx + 'User request:'.length).trim() : raw.trim();
}

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-burst-' + process.pid } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const clean = extractUserText(msg.params.prompt[0].text);
    if (clean.includes('BURST_TURN')) {
      setTimeout(() => {
        for (let i = 0; i < 650; i += 1) {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: msg.params.sessionId,
              update: {
                sessionUpdate: 'agent_thought_chunk',
                content: { type: 'text', text: 'c' + i + ' ' }
              }
            }
          }) + '\n');
        }
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'burst-done' }
            }
          }
        }) + '\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      }, 120);
    } else {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'after-burst:' + clean }
            }
          }
        }) + '\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
      }, 40);
    }
  }
});
"#;

    let pool_burst = Arc::new(AcpSessionPool::new(
        store,
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));
    pool_burst
        .register_session(make_node_session_spec(
            "sess-burst-lag",
            "claude",
            "Burst Lag Session",
            &dir_str,
            burst_agent_js,
        ))
        .await;

    let b0 = pool_burst
        .send_prompt("sess-burst-lag", "BURST_TURN", None)
        .await
        .expect("send burst");
    assert!(!b0.queued);

    let b1 = pool_burst
        .send_prompt("sess-burst-lag", "排队 #1", None)
        .await
        .expect("queue b1");
    assert!(b1.queued);

    let b2 = pool_burst
        .send_prompt("sess-burst-lag", "排队 #2", None)
        .await
        .expect("queue b2");
    assert!(b2.queued);

    wait_until(
        Duration::from_secs(10),
        Duration::from_millis(40),
        "queued prompts auto-sent after broadcast burst",
        || async {
            let snap = pool_burst
                .get_session_timeline("sess-burst-lag")
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Done
                && snap.queued_prompts.is_empty()
                && assistant_texts(&snap.items)
                    .iter()
                    .any(|t| t.contains("after-burst:排队 #2"))
        },
    )
    .await;

    let burst_snap = pool_burst
        .get_session_timeline("sess-burst-lag")
        .await
        .expect("burst snap");
    assert_eq!(burst_snap.status, AcpSessionStatus::Done);
    assert!(burst_snap.queued_prompts.is_empty());
    let burst_replies = assistant_texts(&burst_snap.items);
    assert!(
        burst_replies
            .iter()
            .any(|t| t.contains("after-burst:排队 #1")),
        "missing 排队 #1 reply: {burst_replies:?}"
    );
    assert!(
        burst_replies
            .iter()
            .any(|t| t.contains("after-burst:排队 #2")),
        "missing 排队 #2 reply: {burst_replies:?}"
    );

    pool_burst.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_queued_prompts_do_not_autosend_on_cancel_error_or_pending_permission() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-issue270-guards");
    let dir_str = dir.to_string_lossy().to_string();

    let guard_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let activeCancelTimer = null;
let activeCancelId = null;

function extractUserText(raw) {
  const idx = raw.lastIndexOf('User request:');
  return idx >= 0 ? raw.slice(idx + 'User request:'.length).trim() : raw.trim();
}

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-guard-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const clean = extractUserText(msg.params.prompt[0].text);
    if (clean.includes('LONG_CANCEL')) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'CANCEL_ARMED' } }
        }
      }) + '\n');
      activeCancelId = msg.id;
      activeCancelTimer = setTimeout(() => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
        activeCancelTimer = null;
        activeCancelId = null;
      }, 15000);
      return;
    }
    if (clean.includes('FAIL_ERROR')) {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: 'simulated agent error' }
        }) + '\n');
      }, 140);
      return;
    }
    if (clean.includes('PENDING_PERM')) {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: 9001,
          method: 'session/request_permission',
          params: {
            toolCall: { toolCallId: 'tc-perm-1', title: 'Run dangerous command', kind: 'execute' },
            options: [
              { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
            ]
          }
        }) + '\n');
        // Return Ok from session/prompt while the permission request remains unresolved.
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
        }, 60);
      }, 100);
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'UNEXPECTED:' + clean } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  } else if (msg.method === 'session/cancel') {
    if (activeCancelTimer) {
      clearTimeout(activeCancelTimer);
      activeCancelTimer = null;
      const id = activeCancelId;
      activeCancelId = null;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } }) + '\n');
    }
  }
});
"#;

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "test-token".into(),
    ));

    // A. Active cancellation must preserve queued items and never auto-send them.
    pool.register_session(make_node_session_spec(
        "sess-guard-cancel",
        "claude",
        "Guard Cancel",
        &dir_str,
        guard_agent_js,
    ))
    .await;
    pool.send_prompt("sess-guard-cancel", "LONG_CANCEL", None)
        .await
        .expect("send cancel turn");
    let cq1 = pool
        .send_prompt("sess-guard-cancel", "排队-cancel-1", None)
        .await
        .expect("queue cancel 1");
    assert!(cq1.queued);
    let cq2 = pool
        .send_prompt("sess-guard-cancel", "排队-cancel-2", None)
        .await
        .expect("queue cancel 2");
    assert!(cq2.queued);

    wait_until(
        Duration::from_secs(3),
        Duration::from_millis(20),
        "LONG_CANCEL armed",
        || async {
            let snap = pool
                .get_session_timeline("sess-guard-cancel")
                .await
                .expect("timeline");
            snap.items.iter().any(|item| {
                matches!(item, AcpTimelineItemRecord::Thought { text, .. } if text.contains("CANCEL_ARMED"))
            })
        },
    )
    .await;

    let cancel_out = pool
        .cancel_session_with_outcome("sess-guard-cancel")
        .await
        .expect("cancel");
    assert!(cancel_out.cancelled);
    assert_eq!(cancel_out.status, AcpSessionStatus::Idle);

    tokio::time::sleep(Duration::from_millis(350)).await;
    let cancel_snap = pool
        .get_session_timeline("sess-guard-cancel")
        .await
        .expect("cancel snap");
    assert_eq!(cancel_snap.status, AcpSessionStatus::Idle);
    assert_eq!(cancel_snap.queued_prompts.len(), 2);
    assert_eq!(cancel_snap.queued_prompts[0].text, "排队-cancel-1");
    assert_eq!(cancel_snap.queued_prompts[1].text, "排队-cancel-2");
    assert!(
        assistant_texts(&cancel_snap.items)
            .iter()
            .all(|t| !t.contains("UNEXPECTED")),
        "queued prompts must not run after cancel"
    );

    // B. Turn error (`AcpSessionStatus::Error`) must preserve queued items and not auto-send.
    pool.register_session(make_node_session_spec(
        "sess-guard-error",
        "claude",
        "Guard Error",
        &dir_str,
        guard_agent_js,
    ))
    .await;
    pool.send_prompt("sess-guard-error", "FAIL_ERROR", None)
        .await
        .expect("send error turn");
    let eq1 = pool
        .send_prompt("sess-guard-error", "排队-error-1", None)
        .await
        .expect("queue error 1");
    assert!(eq1.queued);

    wait_until(
        Duration::from_secs(5),
        Duration::from_millis(25),
        "error turn enters Error status",
        || async {
            pool.session_status("sess-guard-error")
                .await
                .is_some_and(|st| st.status == AcpSessionStatus::Error)
        },
    )
    .await;

    tokio::time::sleep(Duration::from_millis(350)).await;
    let err_snap = pool
        .get_session_timeline("sess-guard-error")
        .await
        .expect("error snap");
    assert_eq!(err_snap.status, AcpSessionStatus::Error);
    assert_eq!(err_snap.queued_prompts.len(), 1);
    assert_eq!(err_snap.queued_prompts[0].text, "排队-error-1");
    assert!(
        assistant_texts(&err_snap.items)
            .iter()
            .all(|t| !t.contains("UNEXPECTED")),
        "queued prompt must not run after error"
    );

    // C. Pending permission request must keep status Waiting and never auto-send queued items.
    let mut perm_spec = make_node_session_spec(
        "sess-guard-perm",
        "claude",
        "Guard Permission",
        &dir_str,
        guard_agent_js,
    );
    perm_spec.permission_mode = AcpPermissionMode::Ask;
    perm_spec.interactive_permissions = true;
    pool.register_session(perm_spec).await;

    pool.send_prompt("sess-guard-perm", "PENDING_PERM", None)
        .await
        .expect("send perm turn");
    let pq1 = pool
        .send_prompt("sess-guard-perm", "排队-perm-1", None)
        .await
        .expect("queue perm 1");
    assert!(pq1.queued);

    wait_until(
        Duration::from_secs(5),
        Duration::from_millis(25),
        "permission turn settles into Waiting status",
        || async {
            let snap = pool
                .get_session_timeline("sess-guard-perm")
                .await
                .expect("timeline");
            snap.status == AcpSessionStatus::Waiting
                && snap
                    .items
                    .iter()
                    .any(|item| matches!(item, AcpTimelineItemRecord::Permission { .. }))
        },
    )
    .await;

    tokio::time::sleep(Duration::from_millis(350)).await;
    let perm_snap = pool
        .get_session_timeline("sess-guard-perm")
        .await
        .expect("perm snap");
    assert_eq!(perm_snap.status, AcpSessionStatus::Waiting);
    assert_eq!(perm_snap.queued_prompts.len(), 1);
    assert_eq!(perm_snap.queued_prompts[0].text, "排队-perm-1");
    assert!(
        assistant_texts(&perm_snap.items)
            .iter()
            .all(|t| !t.contains("UNEXPECTED")),
        "queued prompt must not run while permission request is pending"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}
