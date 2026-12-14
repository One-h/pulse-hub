mod common;

use agent_workspace::AcpSessionPool;
use common::{create_temp_dir, in_memory_bus, make_node_session_spec};
use hub_contracts::acp::{
    AcpAttachmentKind, AcpDispatchSource, AcpPromptAttachment, AcpSessionStatus,
};
use hub_contracts::ipc::AcpEvent;
use std::sync::Arc;
use tokio::time::{timeout, Duration};

fn make_text_attachment(id: &str, name: &str, path: &std::path::Path) -> AcpPromptAttachment {
    std::fs::write(path, format!("attachment payload for {name}")).expect("write attachment");
    AcpPromptAttachment {
        id: id.to_string(),
        kind: AcpAttachmentKind::File,
        name: name.to_string(),
        mime_type: "text/plain".to_string(),
        size_bytes: std::fs::metadata(path).expect("stat").len(),
        path: Some(path.to_string_lossy().to_string()),
        width: None,
        height: None,
    }
}

#[tokio::test]
async fn force_run_queued_prompt_promotes_non_head_interrupts_and_preserves_queue_and_attachments()
{
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-acp-force-send");
    let att_first = make_text_attachment("att-1", "first.txt", &dir.join("first.txt"));
    let att_urgent = make_text_attachment("att-2", "urgent.txt", &dir.join("urgent.txt"));

    // Mock ACP agent:
    // - Holds any prompt containing "HOLD_TURN" open until `session/cancel` arrives, then replies `cancelled`.
    // - Completes all other prompts immediately, echoing prompt text + whether attachment path is present.
    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let activeHold = null;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const combined = (msg.params.prompt || [])
      .map((b) => (b.type === 'text' ? b.text : JSON.stringify(b)))
      .join(' | ');
    if (combined.includes('HOLD_TURN')) {
      activeHold = { id: msg.id, sessionId: msg.params.sessionId };
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-hold',
            title: 'Long running task',
            kind: 'execute',
            status: 'in_progress'
          }
        }
      }) + '\n');
      return;
    }
    const label = combined.includes('URGENT_SECOND')
      ? 'RAN:URGENT_SECOND' + (combined.includes('urgent.txt') ? ':ATT_OK' : ':ATT_MISSING')
      : combined.includes('QUEUED_FIRST')
        ? 'RAN:QUEUED_FIRST' + (combined.includes('first.txt') ? ':ATT_OK' : ':ATT_MISSING')
        : combined.includes('QUEUED_THIRD')
          ? 'RAN:QUEUED_THIRD'
          : 'RAN:OTHER';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: label } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { stopReason: 'end_turn' }
    }) + '\n');
    return;
  }
  if (msg.method === 'session/cancel' && activeHold) {
    const hold = activeHold;
    activeHold = null;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: hold.id,
      result: { stopReason: 'cancelled' }
    }) + '\n');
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
        "sess-force-1",
        "claude",
        "Force Queue Session",
        &dir.to_string_lossy(),
        mock_agent_js,
    ))
    .await;

    // 1. Start Turn 1 (long-running HOLD_TURN)
    let first = pool
        .send_prompt("sess-force-1", "HOLD_TURN initial long job", None)
        .await
        .expect("send initial");
    assert!(!first.queued);

    // Wait until mock agent emits its in_progress tool call so Turn 1 is actively executing
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    let mut saw_hold_tool = false;
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-force-1" && matches!(ev.event, AcpEvent::ToolCall { .. }) {
                saw_hold_tool = true;
                break;
            }
        }
    }
    assert!(saw_hold_tool, "expected Turn 1 tool call before queuing");

    // 2. Enqueue #1 (with source + attachment), #2 (urgent with attachment), #3
    let q1 = pool
        .send_prompt_with_attachments(
            "sess-force-1",
            "QUEUED_FIRST follow up",
            Some("QUEUED_FIRST follow up"),
            vec![att_first.clone()],
            Some(AcpDispatchSource {
                kind: "acp_send".into(),
                session_id: Some("parent-sess".into()),
                label: Some("Parent".into()),
            }),
        )
        .await
        .expect("queue #1");
    assert!(q1.queued);

    let q2 = pool
        .send_prompt_with_attachments(
            "sess-force-1",
            "URGENT_SECOND hotfix",
            Some("URGENT_SECOND hotfix"),
            vec![att_urgent.clone()],
            None,
        )
        .await
        .expect("queue #2");
    assert!(q2.queued);

    let q3 = pool
        .send_prompt("sess-force-1", "QUEUED_THIRD cleanup", None)
        .await
        .expect("queue #3");
    assert!(q3.queued);

    // 3. Default run_queued_prompt (force=false) must refuse while active
    let non_force = pool
        .run_queued_prompt("sess-force-1", 1)
        .await
        .expect("non-force run");
    assert!(
        non_force.is_none(),
        "run_queued_prompt without force should return None while session is running"
    );

    // 4. Force-send non-head index 1 (URGENT_SECOND)
    let forced = pool
        .run_queued_prompt_with_force("sess-force-1", 1, true)
        .await
        .expect("force run #2")
        .expect("expected Some outcome for force run");
    assert_eq!(forced.prompt_id, q2.prompt_id);
    assert!(!forced.queued);

    // 5. Collect events until all 3 queued prompts finish in order: #2 -> #1 -> #3
    let mut saw_promoted_queue_order = false;
    let mut executed_labels: Vec<String> = Vec::new();
    let mut recorded_user_prompts: Vec<(String, usize)> = Vec::new();
    let mut saw_cancelled_turn = false;

    let collect_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < collect_deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id != "sess-force-1" {
                continue;
            }
            match ev.event {
                AcpEvent::QueueUpdated { queued_prompts } => {
                    let texts: Vec<&str> = queued_prompts.iter().map(|q| q.text.as_str()).collect();
                    if texts
                        == vec![
                            "URGENT_SECOND hotfix",
                            "QUEUED_FIRST follow up",
                            "QUEUED_THIRD cleanup",
                        ]
                    {
                        assert_eq!(queued_prompts[0].attachments.len(), 1);
                        assert_eq!(queued_prompts[0].attachments[0].name, "urgent.txt");
                        assert_eq!(queued_prompts[1].attachments.len(), 1);
                        assert_eq!(queued_prompts[1].attachments[0].name, "first.txt");
                        assert_eq!(
                            queued_prompts[1]
                                .source
                                .as_ref()
                                .and_then(|s| s.session_id.as_deref()),
                            Some("parent-sess")
                        );
                        saw_promoted_queue_order = true;
                    }
                }
                AcpEvent::TurnFinished { stop_reason } if stop_reason == "cancelled" => {
                    saw_cancelled_turn = true;
                }
                AcpEvent::UserPrompt {
                    text, attachments, ..
                } => {
                    recorded_user_prompts.push((text, attachments.len()));
                }
                AcpEvent::TextChunk { text } => {
                    executed_labels.push(text);
                }
                _ => {}
            }
        }
        if executed_labels.len() >= 3 {
            let snap = pool
                .get_session_timeline("sess-force-1")
                .await
                .expect("snapshot");
            if snap.status == AcpSessionStatus::Done && snap.queued_prompts.is_empty() {
                break;
            }
        }
    }

    assert!(
        saw_promoted_queue_order,
        "expected immediate QueueUpdated with #2 promoted to front and #1/#3 preserved"
    );
    assert!(
        saw_cancelled_turn,
        "expected interrupted Turn 1 to finish with stop_reason=cancelled"
    );
    assert_eq!(
        executed_labels,
        vec![
            "RAN:URGENT_SECOND:ATT_OK".to_string(),
            "RAN:QUEUED_FIRST:ATT_OK".to_string(),
            "RAN:QUEUED_THIRD".to_string(),
        ]
    );
    assert_eq!(
        recorded_user_prompts,
        vec![
            ("URGENT_SECOND hotfix".to_string(), 1),
            ("QUEUED_FIRST follow up".to_string(), 1),
            ("QUEUED_THIRD cleanup".to_string(), 0),
        ]
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn force_run_queued_prompt_is_idempotent_under_rapid_double_clicks() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-acp-force-idempotent");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let activeHold = null;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = msg.params.prompt[0].text;
    if (text.includes('HOLD_TURN')) {
      activeHold = { id: msg.id, sessionId: msg.params.sessionId };
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'thought_chunk', content: { type: 'text', text: 'holding' } }
        }
      }) + '\n');
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Holding', kind: 'execute', status: 'in_progress' }
        }
      }) + '\n');
      return;
    }
    const label = text.includes('ITEM_B') ? 'DONE:B' : text.includes('ITEM_A') ? 'DONE:A' : 'DONE:C';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: label } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
    return;
  }
  if (msg.method === 'session/cancel' && activeHold) {
    const hold = activeHold;
    activeHold = null;
    // Slight delay so concurrent second click hits while force-switch is still in flight
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: hold.id, result: { stopReason: 'cancelled' } }) + '\n');
    }, 120);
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
        "sess-idem",
        "claude",
        "Idempotent Force Session",
        &dir.to_string_lossy(),
        mock_agent_js,
    ))
    .await;

    pool.send_prompt("sess-idem", "HOLD_TURN", None)
        .await
        .expect("start hold");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-idem" && matches!(ev.event, AcpEvent::ToolCall { .. }) {
                break;
            }
        }
    }

    let _qa = pool
        .send_prompt("sess-idem", "ITEM_A", None)
        .await
        .expect("queue A");
    let qb = pool
        .send_prompt("sess-idem", "ITEM_B", None)
        .await
        .expect("queue B");
    let _qc = pool
        .send_prompt("sess-idem", "ITEM_C", None)
        .await
        .expect("queue C");

    // Simulate rapid double-click on index 1 (ITEM_B) before UI updates
    let (r1, r2) = tokio::join!(
        pool.force_run_queued_prompt("sess-idem", 1),
        pool.force_run_queued_prompt("sess-idem", 1),
    );
    let out1 = r1.expect("first force").expect("outcome 1");
    let out2 = r2.expect("second force").expect("outcome 2");
    assert_eq!(out1.prompt_id, qb.prompt_id);
    assert_eq!(
        out2.prompt_id, qb.prompt_id,
        "concurrent second click must be idempotent and return the in-flight promoted prompt_id"
    );

    let mut executed: Vec<String> = Vec::new();
    let collect_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < collect_deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-idem" {
                if let AcpEvent::TextChunk { text } = ev.event {
                    executed.push(text);
                }
            }
        }
        if executed.len() >= 3 {
            let snap = pool
                .get_session_timeline("sess-idem")
                .await
                .expect("snapshot");
            if snap.status == AcpSessionStatus::Done && snap.queued_prompts.is_empty() {
                break;
            }
        }
    }

    // ITEM_B runs once, followed by ITEM_A and ITEM_C with zero duplicates or losses
    assert_eq!(
        executed,
        vec![
            "DONE:B".to_string(),
            "DONE:A".to_string(),
            "DONE:C".to_string(),
        ]
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn normal_cancel_session_still_stops_without_auto_draining_queue() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-acp-normal-cancel");

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
let activeHold = null;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = msg.params.prompt[0].text;
    if (text.includes('HOLD_TURN')) {
      activeHold = { id: msg.id, sessionId: msg.params.sessionId };
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'tc-hold', title: 'Working', kind: 'execute', status: 'in_progress' }
        }
      }) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'MANUAL_RUN_OK' } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
    return;
  }
  if (msg.method === 'session/cancel' && activeHold) {
    const hold = activeHold;
    activeHold = null;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: hold.id, result: { stopReason: 'cancelled' } }) + '\n');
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
        "sess-cancel-keep",
        "claude",
        "Normal Cancel Session",
        &dir.to_string_lossy(),
        mock_agent_js,
    ))
    .await;

    pool.send_prompt("sess-cancel-keep", "HOLD_TURN", None)
        .await
        .expect("send hold");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-cancel-keep" && matches!(ev.event, AcpEvent::ToolCall { .. })
            {
                break;
            }
        }
    }

    pool.send_prompt("sess-cancel-keep", "STAY_IN_QUEUE", None)
        .await
        .expect("queue item");

    let cancelled = pool
        .cancel_session("sess-cancel-keep")
        .await
        .expect("cancel");
    assert!(cancelled);

    tokio::time::sleep(Duration::from_millis(180)).await;
    let snap = pool
        .get_session_timeline("sess-cancel-keep")
        .await
        .expect("snapshot");
    assert_eq!(snap.status, AcpSessionStatus::Idle);
    assert_eq!(snap.queued_prompts.len(), 1);
    assert_eq!(snap.queued_prompts[0].text, "STAY_IN_QUEUE");

    // Manual non-force run after Idle still works
    let manual = pool
        .run_queued_prompt("sess-cancel-keep", 0)
        .await
        .expect("manual run")
        .expect("outcome");
    assert!(!manual.queued);

    let mut saw_manual_ok = false;
    let manual_deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < manual_deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-cancel-keep" {
                if let AcpEvent::TextChunk { text } = ev.event {
                    if text.contains("MANUAL_RUN_OK") {
                        saw_manual_ok = true;
                        break;
                    }
                }
            }
        }
    }
    assert!(saw_manual_ok, "expected manual run after Idle to succeed");

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn force_run_queued_prompt_recovers_when_agent_ignores_graceful_cancel() {
    let (store, bus) = in_memory_bus();
    let dir = create_temp_dir("pulse-hub-acp-force-hung");

    // Mock ACP agent that deliberately IGNORES `session/cancel` for HUNG_TURN,
    // verifying that the 1200ms cancel timeout tears down the hung process and
    // respawns cleanly to deliver the forced queued prompt.
    let hung_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
    return;
  }
  if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-' + process.pid } }) + '\n');
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = msg.params.prompt[0].text;
    if (text.includes('HUNG_TURN') && !text.includes('FORCED_AFTER_HUNG')) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'tc-hung', title: 'Stuck step', kind: 'execute', status: 'in_progress' }
        }
      }) + '\n');
      // Never respond, even if session/cancel arrives!
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'RECOVERED_PID:' + process.pid } }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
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
        "sess-hung",
        "claude",
        "Hung Recovery Session",
        &dir.to_string_lossy(),
        hung_agent_js,
    ))
    .await;

    pool.send_prompt("sess-hung", "HUNG_TURN", None)
        .await
        .expect("send hung");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-hung" && matches!(ev.event, AcpEvent::ToolCall { .. }) {
                break;
            }
        }
    }

    pool.send_prompt("sess-hung", "FORCED_AFTER_HUNG", None)
        .await
        .expect("queue forced");

    let forced = pool
        .force_run_queued_prompt("sess-hung", 0)
        .await
        .expect("force run")
        .expect("outcome");
    assert!(!forced.queued);

    let mut saw_recovered = false;
    let recover_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < recover_deadline {
        if let Ok(Ok(ev)) = timeout(Duration::from_millis(200), evt_rx.recv()).await {
            if ev.session_id == "sess-hung" {
                if let AcpEvent::TextChunk { text } = ev.event {
                    if text.contains("RECOVERED_PID:") {
                        saw_recovered = true;
                        break;
                    }
                }
            }
        }
    }

    assert!(
        saw_recovered,
        "expected force-send to recover via timeout teardown and deliver forced prompt on fresh process"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&dir);
}
