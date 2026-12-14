mod common;

use agent_workspace::{
    AcpSessionPool, ACP_DRAWER_SESSION_ID, AUTO_RESUME_DISPATCH_KIND, MAX_AUTO_RESUME_ATTEMPTS,
};
use common::{create_temp_dir, file_bus, make_acp_card};
use hub_contracts::acp::{AcpSessionCardRecord, AcpSessionStatus, AcpTimelineItem};
use hub_contracts::desktop::DesktopSettings;
use hub_contracts::ipc::AcpTimelineItemRecord;
use hub_store::StateStore;
use serde_json::Value;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn e2e_acp_auto_resume_filters_candidates_and_resumes_via_load_and_context_fallback() {
    let tmp_root = create_temp_dir("pulse-hub-e2e-auto-resume-1");
    let cwd = tmp_root.join("repo");
    std::fs::create_dir_all(&cwd).expect("create repo cwd");
    let db_path = tmp_root.join("state.db");
    let cwd_str = cwd.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const supportsLoad = process.env.MOCK_SUPPORTS_LOAD === '1';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
let activeSession = 'fresh-rem';
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: supportsLoad },
        authMethods: []
      }
    });
  } else if (msg.method === 'session/load') {
    activeSession = msg.params?.sessionId || 'loaded-rem';
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: activeSession,
        modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] }
      }
    });
  } else if (msg.method === 'session/new') {
    activeSession = 'new-fallback-rem';
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: activeSession,
        modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] }
      }
    });
  } else if (msg.method === 'session/prompt') {
    const parts = msg.params?.prompt || [];
    const text = parts.map((p) => p.text || '').join('');
    const reply = (supportsLoad ? 'LOADED:' + activeSession : 'FALLBACK:' + activeSession) + '::' + text;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSession,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

    // Seed pre-restart SQLite state across all statuses and boundaries.
    {
        let store = StateStore::open_file(&db_path).expect("open store");
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "default".into(),
                    auto_resume_acp_sessions_on_restart: true,
                    max_concurrent_acp_sessions: 4,
                    ..DesktopSettings::default()
                },
                100,
            )
            .expect("save settings");

        let make_rec =
            |id: &str,
             visible: bool,
             archived: bool,
             status: AcpSessionStatus,
             remote: Option<&str>,
             last_err: Option<&str>,
             timeline: Vec<AcpTimelineItem>| AcpSessionCardRecord {
                args: vec![
                    "-e".into(),
                    format!(
                        "process.env.MOCK_SUPPORTS_LOAD='{}';\n{mock_agent_js}",
                        if remote.is_some() { "1" } else { "0" }
                    ),
                ],
                remote_session_id: remote.map(ToString::to_string),
                status,
                last_error: last_err.map(ToString::to_string),
                visible,
                archived,
                archived_at: archived.then_some(500),
                timeline,
                created_at: 100,
                updated_at: 500,
                ..make_acp_card(id, "default", &format!("Card {id}"), "codex", &cwd_str)
            };

        store
            .upsert_acp_session(&make_rec(
                "run-load",
                true,
                false,
                AcpSessionStatus::Running,
                Some("remote-prev-1"),
                None,
                vec![AcpTimelineItem::User {
                    id: "u1".into(),
                    text: "Implement feature Alpha".into(),
                    attachments: Vec::new(),
                    ts: 101,
                }],
            ))
            .expect("seed run-load");

        store
            .upsert_acp_session(&make_rec(
                "run-fallback",
                true,
                false,
                AcpSessionStatus::Running,
                None,
                None,
                vec![
                    AcpTimelineItem::User {
                        id: "u2".into(),
                        text: "Refactor authentication flow".into(),
                        attachments: Vec::new(),
                        ts: 201,
                    },
                    AcpTimelineItem::Assistant {
                        id: "a2".into(),
                        text: "Split middleware into guard.ts".into(),
                        ts: 202,
                    },
                ],
            ))
            .expect("seed run-fallback");

        store
            .upsert_acp_session(&make_rec(
                "wait-perm",
                true,
                false,
                AcpSessionStatus::Waiting,
                Some("rem-wait"),
                None,
                vec![],
            ))
            .expect("seed wait-perm");
        store
            .upsert_acp_session(&make_rec(
                "done-1",
                true,
                false,
                AcpSessionStatus::Done,
                None,
                None,
                vec![],
            ))
            .expect("seed done-1");
        store
            .upsert_acp_session(&make_rec(
                "idle-1",
                true,
                false,
                AcpSessionStatus::Idle,
                None,
                None,
                vec![],
            ))
            .expect("seed idle-1");
        store
            .upsert_acp_session(&make_rec(
                "err-1",
                true,
                false,
                AcpSessionStatus::Error,
                None,
                Some("previous failure"),
                vec![],
            ))
            .expect("seed err-1");
        store
            .upsert_acp_session(&make_rec(
                "hidden-run",
                false,
                false,
                AcpSessionStatus::Running,
                None,
                None,
                vec![],
            ))
            .expect("seed hidden-run");
        store
            .upsert_acp_session(&make_rec(
                "archived-run",
                false,
                true,
                AcpSessionStatus::Running,
                None,
                None,
                vec![],
            ))
            .expect("seed archived-run");
        store
            .upsert_acp_session(&make_rec(
                ACP_DRAWER_SESSION_ID,
                true,
                false,
                AcpSessionStatus::Running,
                None,
                None,
                vec![],
            ))
            .expect("seed drawer");
    }

    // Reopen fresh store + bus + pool ("after restart").
    let (store, bus) = file_bus(&db_path);
    let mut bus_rx = bus.subscribe();
    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    );

    pool.hydrate_from_store().await;

    let candidates = pool.pending_auto_resume_candidates().await;
    let candidate_ids: Vec<&str> = candidates.iter().map(|c| c.session_id.as_str()).collect();
    assert_eq!(candidates.len(), 2, "unexpected candidates: {candidates:?}");
    assert!(candidate_ids.contains(&"run-load"));
    assert!(candidate_ids.contains(&"run-fallback"));

    // Waiting and drawer were reset to Idle, Error stayed Error.
    assert_eq!(
        store.get_acp_session("wait-perm").unwrap().unwrap().status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store
            .get_acp_session(ACP_DRAWER_SESSION_ID)
            .unwrap()
            .unwrap()
            .status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store.get_acp_session("err-1").unwrap().unwrap().status,
        AcpSessionStatus::Error
    );

    let resumed = pool.resume_interrupted_sessions().await;
    assert_eq!(resumed, 2);

    // Notice drained once.
    let notice = pool.take_auto_resume_notice().expect("notice expected");
    assert_eq!(notice.count, 2);
    assert!(notice.session_ids.contains(&"run-load".to_string()));
    assert!(notice.session_ids.contains(&"run-fallback".to_string()));
    assert!(pool.take_auto_resume_notice().is_none());

    // Wait for both sessions to finish Done.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    loop {
        let s1 = store.get_acp_session("run-load").unwrap().unwrap().status;
        let s2 = store
            .get_acp_session("run-fallback")
            .unwrap()
            .unwrap()
            .status;
        if s1 == AcpSessionStatus::Done && s2 == AcpSessionStatus::Done {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for auto-resumed sessions: run-load={s1:?}, run-fallback={s2:?}"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }

    // Verify loadSession was used without injecting redundant prior history for run-load.
    let load_snap = pool
        .get_session_timeline("run-load")
        .await
        .expect("run-load snap");
    let load_user = load_snap
        .items
        .iter()
        .rev()
        .find(|item| matches!(item, AcpTimelineItemRecord::User { .. }))
        .expect("resumed user prompt");
    match load_user {
        AcpTimelineItemRecord::User { source, .. } => {
            assert_eq!(
                source.as_ref().map(|s| s.kind.as_str()),
                Some(AUTO_RESUME_DISPATCH_KIND)
            );
        }
        _ => unreachable!(),
    }
    let load_reply = load_snap
        .items
        .iter()
        .rev()
        .find_map(|item| match item {
            AcpTimelineItemRecord::Assistant { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .expect("run-load reply");
    assert!(
        load_reply.starts_with("LOADED:remote-prev-1::"),
        "expected session/load reply, got: {load_reply}"
    );
    assert!(
        !load_reply.contains("[Resumed session context"),
        "session/load path should not re-inject text history: {load_reply}"
    );

    // Verify fallback used build_restored_context_prompt + restart instruction for run-fallback.
    let fb_snap = pool
        .get_session_timeline("run-fallback")
        .await
        .expect("run-fallback snap");
    let fb_reply = fb_snap
        .items
        .iter()
        .rev()
        .find_map(|item| match item {
            AcpTimelineItemRecord::Assistant { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .expect("run-fallback reply");
    assert!(fb_reply.starts_with("FALLBACK:new-fallback-rem::"));
    assert!(fb_reply.contains("[Resumed session context from earlier messages]"));
    assert!(fb_reply.contains("Refactor authentication flow"));
    assert!(fb_reply.contains("Split middleware into guard.ts"));

    // Verify bus emitted hub.acp.auto_resumed.
    let mut saw_auto_resumed_event = false;
    while let Ok(evt) = bus_rx.try_recv() {
        if evt.topic == "hub.acp.auto_resumed" {
            saw_auto_resumed_event = true;
            assert_eq!(evt.payload.get("count").and_then(Value::as_u64), Some(2));
        }
    }
    assert!(
        saw_auto_resumed_event,
        "missing hub.acp.auto_resumed bus event"
    );

    // Verify excluded sessions stayed untouched in their non-running states.
    assert_eq!(
        store.get_acp_session("wait-perm").unwrap().unwrap().status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store.get_acp_session("idle-1").unwrap().unwrap().status,
        AcpSessionStatus::Idle
    );
    assert_eq!(
        store.get_acp_session("err-1").unwrap().unwrap().status,
        AcpSessionStatus::Error
    );

    // Normal turn completion reset auto_resume_attempts back to 0.
    assert_eq!(
        store
            .get_acp_session_auto_resume_attempts("run-load")
            .unwrap(),
        0
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_auto_resume_respects_toggle_concurrency_priority_error_isolation_and_loop_guard() {
    let tmp_root = create_temp_dir("pulse-hub-e2e-auto-resume-2");
    let cwd = tmp_root.join("repo");
    std::fs::create_dir_all(&cwd).expect("create repo cwd");
    let log_file = tmp_root.join("exec.log");
    let db_path = tmp_root.join("state.db");
    let cwd_str = cwd.to_string_lossy().to_string();
    let log_str = log_file.to_string_lossy().to_string();

    let timed_agent_js = r#"
const fs = require('fs');
const readline = require('readline');
const sid = process.env.MOCK_SESSION_LABEL || 'unknown';
const logPath = process.env.MOCK_LOG_FILE;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'rem-' + sid, modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] } } });
  } else if (msg.method === 'session/prompt') {
    if (logPath) fs.appendFileSync(logPath, 'START:' + sid + '\n');
    setTimeout(() => {
      if (logPath) fs.appendFileSync(logPath, 'END:' + sid + '\n');
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'rem-' + sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done-' + sid } } }
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }, 120);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

    let make_card = |id: &str, canvas_id: &str, card_cwd: &str, updated_at: i64| {
        AcpSessionCardRecord {
            args: vec![
                "-e".into(),
                format!(
                    "process.env.MOCK_SESSION_LABEL={}; process.env.MOCK_LOG_FILE={};\n{timed_agent_js}",
                    serde_json::to_string(id).unwrap(),
                    serde_json::to_string(&log_str).unwrap()
                ),
            ],
            status: AcpSessionStatus::Running,
            created_at: 100,
            updated_at,
            ..make_acp_card(id, canvas_id, &format!("Card {id}"), "claude", card_cwd)
        }
    };

    // Part A: Disabled switch skips auto-resume without burning auto_resume_attempts.
    {
        let (store, bus) = file_bus(&db_path);
        let _ = store.create_canvas("canvas-active", "Active Canvas");
        let _ = store.create_canvas("canvas-other", "Other Canvas");
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "canvas-active".into(),
                    auto_resume_acp_sessions_on_restart: false,
                    max_concurrent_acp_sessions: 1,
                    ..DesktopSettings::default()
                },
                100,
            )
            .expect("save settings disabled");
        store
            .upsert_acp_session(&make_card("card-off", "canvas-active", &cwd_str, 9999))
            .expect("seed disabled");
        let pool = AcpSessionPool::new(
            store.clone(),
            bus,
            "http://127.0.0.1:4820/mcp".into(),
            "tok".into(),
        );
        pool.hydrate_from_store().await;
        assert_eq!(pool.resume_interrupted_sessions().await, 0);
        assert!(pool.take_auto_resume_notice().is_none());
        assert_eq!(
            store.get_acp_session("card-off").unwrap().unwrap().status,
            AcpSessionStatus::Idle
        );
        assert_eq!(
            store
                .get_acp_session_auto_resume_attempts("card-off")
                .unwrap(),
            0
        );
        pool.shutdown_all().await;
    }

    // Part B: Re-seed with switch ON, limit=1, active canvas priority, updated_at desc, error isolation.
    {
        let (store, bus) = file_bus(&db_path);
        store
            .save_desktop_settings(
                &DesktopSettings {
                    active_canvas_id: "canvas-active".into(),
                    auto_resume_acp_sessions_on_restart: true,
                    max_concurrent_acp_sessions: 1,
                    ..DesktopSettings::default()
                },
                200,
            )
            .expect("save settings enabled");
        store
            .upsert_acp_session(&make_card("card-off", "canvas-active", &cwd_str, 100))
            .expect("update card-off Done");
        let _ = store.update_acp_session_status("card-off", AcpSessionStatus::Done, None, 100);

        store
            .upsert_acp_session(&make_card("card-other-new", "canvas-other", &cwd_str, 9000))
            .expect("seed card-other-new");
        store
            .upsert_acp_session(&make_card(
                "card-active-old",
                "canvas-active",
                &cwd_str,
                1000,
            ))
            .expect("seed card-active-old");
        store
            .upsert_acp_session(&make_card(
                "card-active-fail",
                "canvas-active",
                "/nonexistent/issue-126-invalid-dir",
                5000,
            ))
            .expect("seed card-active-fail");

        let pool = AcpSessionPool::new(
            store.clone(),
            bus,
            "http://127.0.0.1:4820/mcp".into(),
            "tok".into(),
        );
        pool.hydrate_from_store().await;

        let resumed = pool.resume_interrupted_sessions().await;
        assert_eq!(resumed, 3);

        let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
        loop {
            let s_fail = store
                .get_acp_session("card-active-fail")
                .unwrap()
                .unwrap()
                .status;
            let s_old = store
                .get_acp_session("card-active-old")
                .unwrap()
                .unwrap()
                .status;
            let s_other = store
                .get_acp_session("card-other-new")
                .unwrap()
                .unwrap()
                .status;
            if s_fail == AcpSessionStatus::Error
                && s_old == AcpSessionStatus::Done
                && s_other == AcpSessionStatus::Done
            {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out: fail={s_fail:?}, old={s_old:?}, other={s_other:?}"
            );
            tokio::time::sleep(Duration::from_millis(30)).await;
        }

        let fail_row = store.get_acp_session("card-active-fail").unwrap().unwrap();
        assert!(fail_row.last_error.is_some());
        assert_eq!(
            store
                .get_acp_session_auto_resume_attempts("card-active-fail")
                .unwrap(),
            MAX_AUTO_RESUME_ATTEMPTS
        );

        let log_raw = std::fs::read_to_string(&log_file).expect("read log");
        let events: Vec<&str> = log_raw.lines().collect();
        assert_eq!(
            events,
            vec![
                "START:card-active-old",
                "END:card-active-old",
                "START:card-other-new",
                "END:card-other-new"
            ],
            "expected serialized active-canvas-first execution, got: {events:?}"
        );

        pool.shutdown_all().await;
    }

    // Part C: Persistent crash-loop protection blocks a second auto-resume if card crashes mid-turn.
    {
        let (store, bus) = file_bus(&db_path);
        store
            .upsert_acp_session(&make_card(
                "card-crash-loop",
                "canvas-active",
                &cwd_str,
                8000,
            ))
            .expect("seed loop card");
        assert!(store
            .try_claim_acp_session_auto_resume("card-crash-loop", MAX_AUTO_RESUME_ATTEMPTS)
            .unwrap());

        let pool = AcpSessionPool::new(
            store.clone(),
            bus,
            "http://127.0.0.1:4820/mcp".into(),
            "tok".into(),
        );
        pool.hydrate_from_store().await;
        let resumed = pool.resume_interrupted_sessions().await;
        assert_eq!(resumed, 0, "crash-loop card must not auto-resume again");
        assert_eq!(
            store
                .get_acp_session("card-crash-loop")
                .unwrap()
                .unwrap()
                .status,
            AcpSessionStatus::Idle
        );
        pool.shutdown_all().await;
    }

    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn e2e_acp_auto_resume_skips_sessions_with_manual_intervention() {
    let tmp_root = create_temp_dir("pulse-hub-e2e-auto-resume-manual");
    let cwd = tmp_root.join("repo");
    std::fs::create_dir_all(&cwd).expect("create repo cwd");
    let db_path = tmp_root.join("state.db");
    let cwd_str = cwd.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const delayMs = Number(process.env.MOCK_DELAY_MS || '10');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'rem-manual', modes: { currentModeId: 'ask', availableModes: [{ modeId: 'ask', name: 'Ask' }] } } });
  } else if (msg.method === 'session/prompt') {
    const parts = msg.params?.prompt || [];
    const text = parts.map((p) => p.text || '').join('');
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'rem-manual', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ECHO:' + text } } }
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }, delayMs);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
"#;

    let make_card = |id: &str, updated_at: i64, delay_ms: &str| AcpSessionCardRecord {
        args: vec![
            "-e".into(),
            format!(
                "process.env.MOCK_DELAY_MS={};\n{mock_agent_js}",
                serde_json::to_string(delay_ms).unwrap()
            ),
        ],
        status: AcpSessionStatus::Running,
        created_at: 100,
        updated_at,
        ..make_acp_card(id, "default", &format!("Card {id}"), "claude", &cwd_str)
    };

    let (store, bus) = file_bus(&db_path);
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "default".into(),
                auto_resume_acp_sessions_on_restart: true,
                max_concurrent_acp_sessions: 1,
                ..DesktopSettings::default()
            },
            100,
        )
        .expect("save settings");
    store
        .upsert_acp_session(&make_card("card-blocker", 9000, "200"))
        .expect("seed blocker");
    store
        .upsert_acp_session(&make_card("card-manual-send", 5000, "10"))
        .expect("seed manual-send");
    store
        .upsert_acp_session(&make_card("card-manual-cancel", 3000, "10"))
        .expect("seed manual-cancel");

    let pool = AcpSessionPool::new(
        store.clone(),
        bus,
        "http://127.0.0.1:4820/mcp".into(),
        "tok".into(),
    );
    pool.hydrate_from_store().await;

    pool.cancel_session("card-manual-cancel")
        .await
        .expect("cancel card");

    let resume_handle = {
        let p = pool.clone();
        tokio::spawn(async move { p.resume_interrupted_sessions().await })
    };

    let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while store
        .get_acp_session("card-blocker")
        .unwrap()
        .unwrap()
        .status
        != AcpSessionStatus::Running
    {
        assert!(tokio::time::Instant::now() < wait_deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    pool.send_prompt("card-manual-send", "User took over manually", None)
        .await
        .expect("manual send");

    let resumed = timeout(Duration::from_secs(6), resume_handle)
        .await
        .expect("join timeout")
        .expect("join ok");
    assert_eq!(resumed, 1, "only card-blocker should be auto-resumed");

    let finish_deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while store
        .get_acp_session("card-manual-send")
        .unwrap()
        .unwrap()
        .status
        != AcpSessionStatus::Done
    {
        assert!(tokio::time::Instant::now() < finish_deadline);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let send_snap = pool
        .get_session_timeline("card-manual-send")
        .await
        .expect("manual-send snap");
    assert!(
        !send_snap.items.iter().any(|item| matches!(
            item,
            AcpTimelineItemRecord::User { source: Some(src), .. }
            if src.kind == AUTO_RESUME_DISPATCH_KIND
        )),
        "manual-send card must not receive auto-resume prompt: {:?}",
        send_snap.items
    );
    assert_eq!(
        store
            .get_acp_session("card-manual-cancel")
            .unwrap()
            .unwrap()
            .status,
        AcpSessionStatus::Idle
    );
    assert!(pool
        .get_session_timeline("card-manual-cancel")
        .await
        .unwrap()
        .items
        .is_empty());

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}
