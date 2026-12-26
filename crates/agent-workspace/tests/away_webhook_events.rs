use agent_workspace::{AcpSessionPool, AcpSpawnParams, HitlCoordinator};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{AcpPermissionDecision, AcpPermissionMode};
use hub_contracts::hitl::{
    HitlAskRequest, HitlOption, HitlOptionTone, HitlResponseKind, HitlResponseSpec, HitlUrgency,
};
use hub_contracts::notifications::NotificationSettings;
use hub_contracts::webhooks::{AWAY_APPROVAL_TIMEOUT_TOPIC, AWAY_LONG_TASK_FINISHED_TOPIC};
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;

#[tokio::test]
async fn hitl_ui_ask_emits_approval_timeout_event_once_with_minimal_payload() {
    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    bus.notifications()
        .update_settings(&NotificationSettings {
            away_approval_timeout_enabled: true,
            away_approval_timeout_threshold_sec: 1,
            ..NotificationSettings::default()
        })
        .expect("save settings");

    let hitl =
        Arc::new(HitlCoordinator::new(store, bus.event_sender()).with_event_bus(bus.clone()));
    let mut rx = bus.subscribe();

    let hitl_task = tokio::spawn({
        let hitl = Arc::clone(&hitl);
        async move {
            hitl.ask(HitlAskRequest {
                title: "Confirm Production Migration".into(),
                source_agent: "DeployBot".into(),
                urgency: HitlUrgency::Attention,
                timeout_sec: 3.0,
                body: json!({
                    "blocks": [{
                        "type": "markdown",
                        "content": "SENSITIVE_PRIVATE_BODY_DO_NOT_SEND"
                    }]
                }),
                response: HitlResponseSpec {
                    kind: HitlResponseKind::Choice,
                    options: vec![
                        HitlOption {
                            id: "approve".into(),
                            label: "Approve".into(),
                            tone: HitlOptionTone::Primary,
                        },
                        HitlOption {
                            id: "reject".into(),
                            label: "Reject".into(),
                            tone: HitlOptionTone::Danger,
                        },
                    ],
                    ..HitlResponseSpec::default()
                },
            })
            .await
        }
    });

    let mut received = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(2600);
    while tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(300), rx.recv()).await {
            Ok(Ok(evt)) if evt.topic == AWAY_APPROVAL_TIMEOUT_TOPIC => {
                received.push(evt);
            }
            _ => {}
        }
    }

    assert_eq!(
        received.len(),
        1,
        "HITL ui_ask must emit away.approval.timeout exactly once"
    );
    let payload_str = received[0].payload.to_string();
    assert_eq!(received[0].payload["kind"], "hitl_ask");
    assert_eq!(received[0].payload["title"], "Confirm Production Migration");
    assert!(!payload_str.contains("SENSITIVE_PRIVATE_BODY_DO_NOT_SEND"));

    let _ = hitl_task.await;
}

#[tokio::test]
async fn acp_long_task_and_permission_timeout_emit_away_events_without_raw_input() {
    let script_dir =
        std::env::temp_dir().join(format!("ph-away-mock-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&script_dir).expect("temp dir");
    let script_path = script_dir.join("mock_acp.mjs");
    let script = r#"
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
let permCounter = 0;

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-away-1' } });
  } else if (msg.method === 'session/prompt') {
    const promptText = JSON.stringify(msg.params?.prompt ?? []);
    if (promptText.includes('TRIGGER_PERM')) {
      permCounter += 1;
      send({
        jsonrpc: '2.0',
        id: 900 + permCounter,
        method: 'session/request_permission',
        params: {
          sessionId: msg.params.sessionId,
          toolCall: {
            toolCallId: 'tc-' + permCounter,
            title: 'Execute secret command',
            kind: 'execute',
            rawInput: { cmd: 'cat /etc/shadow SECRET_RAW_INPUT' }
          },
          options: [
            { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
          ]
        }
      });
      setTimeout(() => {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }, 1800);
    } else {
      setTimeout(() => {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }, 1250);
    }
  } else if (msg.result && msg.id >= 900) {
    // permission resolved
  } else if (msg.method === 'session/cancel') {
    // ignore
  }
});
"#;
    std::fs::write(&script_path, script).expect("write mock script");

    let store = StateStore::open_in_memory().expect("store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    bus.notifications()
        .update_settings(&NotificationSettings {
            away_long_task_enabled: true,
            away_long_task_threshold_sec: 1,
            away_approval_timeout_enabled: true,
            away_approval_timeout_threshold_sec: 1,
            ..NotificationSettings::default()
        })
        .expect("update settings");

    let pool = AcpSessionPool::new(
        store,
        bus.clone(),
        "http://127.0.0.1:0/mcp".into(),
        "tok".into(),
    );
    pool.set_engine_command_override(
        "claude",
        "node",
        vec![script_path.to_string_lossy().to_string()],
    );
    let mut rx = bus.subscribe();
    let created = pool
        .spawn_session_card(AcpSpawnParams {
            canvas_id: "default".into(),
            title: "Refactor Auth".into(),
            engine: "claude".into(),
            cwd: script_dir.to_string_lossy().to_string(),
            initial_prompt: None,
            system_prompt: None,
            permission_mode: Some(AcpPermissionMode::Ask),
            auto_deliver_artifacts: Some(false),
            model: None,
            thought_level: None,
            parent_session_id: None,
            parent_label: None,
        })
        .await
        .expect("spawn session");

    pool.send_prompt(&created.session_id, "TRIGGER_PERM", None)
        .await
        .expect("send prompt");

    let mut got_perm_timeout = Vec::new();
    let mut got_long_task = Vec::new();
    let mut perm_resolved = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline
        && (got_perm_timeout.is_empty() || got_long_task.is_empty())
    {
        if let Ok(Ok(evt)) = tokio::time::timeout(Duration::from_millis(250), rx.recv()).await {
            if evt.topic == AWAY_APPROVAL_TIMEOUT_TOPIC {
                let req_id = evt.payload["requestId"].as_str().map(ToString::to_string);
                got_perm_timeout.push(evt);
                if !perm_resolved {
                    if let Some(rid) = req_id {
                        pool.respond_permission(
                            &created.session_id,
                            &rid,
                            AcpPermissionDecision::AllowOnce,
                        )
                        .await
                        .expect("respond permission");
                        perm_resolved = true;
                    }
                }
            } else if evt.topic == AWAY_LONG_TASK_FINISHED_TOPIC {
                got_long_task.push(evt);
            }
        }
    }

    assert_eq!(got_perm_timeout.len(), 1);
    let perm_str = got_perm_timeout[0].payload.to_string();
    assert_eq!(got_perm_timeout[0].payload["kind"], "acp_permission");
    assert_eq!(got_perm_timeout[0].payload["title"], "Refactor Auth");
    assert!(!perm_str.contains("SECRET_RAW_INPUT"));

    assert_eq!(got_long_task.len(), 1);
    assert_eq!(got_long_task[0].payload["eventType"], "long_task_finished");
    assert_eq!(got_long_task[0].payload["status"], "done");
    assert!(
        got_long_task[0].payload["durationSec"]
            .as_u64()
            .unwrap_or(0)
            >= 1
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&script_dir);
}
