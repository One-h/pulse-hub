use super::*;
use rusqlite::Connection;
use serde_json::json;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn make_temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-agent-monitor-{name}-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

#[test]
fn aggregates_running_waiting_push_merge_and_ttl_expiry() {
    let mut reg = AgentMonitorRegistry::default();
    let roots = ProbeRoots::empty();
    let procs = ProcessSnapshot::default();
    let all_engines: Vec<String> = SUPPORTED_AGENT_MONITOR_ENGINES
        .iter()
        .map(|s| (*s).to_string())
        .collect();

    let t0 = 1_765_000_000_000i64;
    assert!(reg.ingest_push_value(
        &json!({
            "engine": "claude",
            "sessionId": "sess-1",
            "status": "running",
            "label": "auth refactor",
            "updatedAt": t0
        }),
        t0
    ));
    assert!(reg.ingest_push_value(
        &json!({
            "engine": "codex",
            "sessionId": "sess-2",
            "status": "waiting",
            "label": "Approve migration",
            "updatedAt": t0 - 5000
        }),
        t0
    ));

    let snap1 = collect_agent_snapshot(&mut reg, &all_engines, Some(60), &roots, &procs, t0);
    assert_eq!(snap1.total_running, 1);
    assert_eq!(snap1.total_waiting, 1);
    assert_eq!(snap1.active_engines, 2);
    assert_eq!(snap1.waiting_items.len(), 1);
    assert_eq!(snap1.waiting_items[0].engine, "codex");
    assert_eq!(snap1.waiting_items[0].label, "Approve migration");

    // Update same claude session to waiting, then mark codex done
    reg.ingest_push_value(
        &json!({
            "engine": "claude",
            "sessionId": "sess-1",
            "status": "waiting",
            "label": "Review diff",
            "updatedAt": t0 + 2000
        }),
        t0 + 2000,
    );
    reg.ingest_push_value(
        &json!({
            "engine": "codex",
            "sessionId": "sess-2",
            "status": "done",
            "updatedAt": t0 + 2000
        }),
        t0 + 2000,
    );
    let snap2 = collect_agent_snapshot(&mut reg, &all_engines, Some(60), &roots, &procs, t0 + 2000);
    assert_eq!(snap2.total_running, 0);
    assert_eq!(snap2.total_waiting, 1);
    assert_eq!(snap2.waiting_items[0].engine, "claude");

    // Advance past stale TTL (60s) -> expired entries drop cleanly to 0
    let snap_expired = collect_agent_snapshot(
        &mut reg,
        &all_engines,
        Some(60),
        &roots,
        &procs,
        t0 + 70_000,
    );
    assert_eq!(snap_expired.total_running, 0);
    assert_eq!(snap_expired.total_waiting, 0);
    assert!(snap_expired.waiting_items.is_empty());
}

#[test]
fn gracefully_handles_missing_engines_and_process_only_detection() {
    let mut reg = AgentMonitorRegistry::default();
    let mut roots = ProbeRoots::empty();
    roots.installed_engines.insert("claude".into(), true);
    roots.installed_engines.insert("codex".into(), false);
    roots.installed_engines.insert("agy".into(), false);
    roots.installed_engines.insert("opencode".into(), false);

    let mut procs = ProcessSnapshot::default();
    procs.counts.insert("claude".into(), 2);

    let engines: Vec<String> = SUPPORTED_AGENT_MONITOR_ENGINES
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let snap = collect_agent_snapshot(&mut reg, &engines, None, &roots, &procs, 1_765_000_000_000);

    let claude = snap
        .engines
        .iter()
        .find(|e| e.id == "claude")
        .expect("claude");
    assert!(claude.installed);
    assert_eq!(claude.active_processes, 2);
    assert_eq!(claude.status, "detected");
    assert_eq!(claude.source, "process_only");

    let codex = snap
        .engines
        .iter()
        .find(|e| e.id == "codex")
        .expect("codex");
    assert!(!codex.installed);
    assert_eq!(codex.status, "not_installed");
    assert_eq!(codex.running, 0);
    assert_eq!(codex.waiting, 0);
}

#[test]
fn probes_all_four_engines_read_only_without_leaking_sensitive_content_and_merges_push() {
    let root = make_temp_dir("full-probe");
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("time")
        .as_millis() as i64;

    // 1. Claude session metadata JSON with extra secret fields that must never be emitted
    let claude_dir = root.join("claude");
    std::fs::create_dir_all(claude_dir.join("sessions")).expect("claude sessions");
    let live_pid = std::process::id();
    std::fs::write(
        claude_dir.join("sessions").join(format!("{live_pid}.json")),
        json!({
            "pid": live_pid,
            "sessionId": "claude-live-1",
            "cwd": "/tmp/workspace/pulse-hub",
            "status": "running",
            "updatedAt": now_ms,
            "prompt": "SECRET_PROMPT_DO_NOT_LEAK"
        })
        .to_string(),
    )
    .expect("write claude live");
    // Dead PID should be ignored
    std::fs::write(
        claude_dir.join("sessions").join("99999999.json"),
        json!({
            "pid": 99_999_999u32,
            "sessionId": "claude-dead",
            "status": "running",
            "updatedAt": now_ms
        })
        .to_string(),
    )
    .expect("write claude dead");

    // 2. Codex rollout JSONL tail (one waiting for approval, one idle)
    let codex_dir = root.join("codex");
    let codex_day = codex_dir.join("sessions/2026/12/06");
    std::fs::create_dir_all(&codex_day).expect("codex day");
    std::fs::write(
        codex_day.join("rollout-abc12345.jsonl"),
        concat!(
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"text\":\"SECRET_CODEX_PROMPT\"}}\n",
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n",
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"exec_approval_request\"}}\n"
        ),
    )
    .expect("write codex waiting");
    std::fs::write(
        codex_day.join("rollout-done9999.jsonl"),
        "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\"}}\n",
    )
    .expect("write codex idle");

    // 3. AGY conversation_summaries.db with running row and dummy secret title/raw_summary
    let agy_dir = root.join("agy");
    std::fs::create_dir_all(agy_dir.join("conversations")).expect("agy convs");
    std::fs::write(agy_dir.join("conversations/agyconv01.pb"), b"dummy").expect("pb");
    let agy_conn = Connection::open(agy_dir.join("conversation_summaries.db")).expect("agy db");
    agy_conn
        .execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                title TEXT,
                preview TEXT,
                status TEXT,
                not_fully_idle INTEGER,
                killed INTEGER,
                last_modified_time TEXT,
                raw_summary BLOB
            );",
        )
        .expect("agy schema");
    agy_conn
        .execute(
            "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, ?4, 1, 0, '0001-01-01 00:00:00+00:00', ?5)",
            rusqlite::params![
                "agyconv01",
                "SECRET_AGY_TITLE",
                "SECRET_AGY_PREVIEW",
                "CASCADE_RUN_STATUS_RUNNING",
                b"SECRET_RAW_SUMMARY".to_vec(),
            ],
        )
        .expect("insert agy");

    // 4. OpenCode opencode.db with running session_v2 + waiting job + secret message table
    let opencode_dir = root.join("opencode");
    std::fs::create_dir_all(&opencode_dir).expect("opencode dir");
    let oc_conn = Connection::open(opencode_dir.join("opencode.db")).expect("oc db");
    oc_conn
        .execute_batch(
            "CREATE TABLE session_v2 (
                id TEXT PRIMARY KEY,
                title TEXT,
                time_busy INTEGER,
                time_idle INTEGER,
                time_updated INTEGER,
                time_archived INTEGER,
                time_suspended INTEGER
            );
            CREATE TABLE job (
                notification_id TEXT PRIMARY KEY,
                id TEXT,
                session_id TEXT,
                kind TEXT,
                status TEXT,
                time_updated INTEGER
            );
            CREATE TABLE message (id TEXT PRIMARY KEY, data TEXT);",
        )
        .expect("oc schema");
    oc_conn
        .execute(
            "INSERT INTO session_v2 VALUES ('oc_sess_1', 'SECRET_OC_TITLE', ?1, NULL, ?1, NULL, NULL)",
            [now_ms],
        )
        .expect("insert oc sess");
    oc_conn
        .execute(
            "INSERT INTO job VALUES ('n1', 'j1', 'oc_sess_2', 'shell', 'waiting', ?1)",
            [now_ms],
        )
        .expect("insert oc job");
    oc_conn
        .execute(
            "INSERT INTO message VALUES ('m1', 'SECRET_MESSAGE_BODY')",
            [],
        )
        .expect("insert oc msg");

    let mut procs = ProcessSnapshot::default();
    procs.live_pids.insert(live_pid);
    procs.counts.insert("claude".into(), 1);
    procs.counts.insert("codex".into(), 1);
    procs.counts.insert("agy".into(), 1);
    procs.counts.insert("opencode".into(), 1);

    let roots = ProbeRoots {
        claude_dir: Some(claude_dir),
        codex_dir: Some(codex_dir),
        agy_dir: Some(agy_dir),
        opencode_data_dir: Some(opencode_dir),
        dsh_dir: None,
        installed_engines: HashMap::from([
            ("claude".into(), true),
            ("codex".into(), true),
            ("agy".into(), true),
            ("opencode".into(), true),
            ("dsh".into(), false),
        ]),
    };

    let mut reg = AgentMonitorRegistry::default();
    let engines: Vec<String> = SUPPORTED_AGENT_MONITOR_ENGINES
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let snap = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms);

    // Expect: claude=1 running, agy=1 running, opencode=1 running + 1 waiting, codex=1 waiting
    assert_eq!(snap.total_running, 3);
    assert_eq!(snap.total_waiting, 2);
    assert_eq!(snap.active_engines, 4);

    let serialized = serde_json::to_string(&snap).expect("serialize snap");
    assert!(!serialized.contains("SECRET_PROMPT_DO_NOT_LEAK"));
    assert!(!serialized.contains("SECRET_CODEX_PROMPT"));
    assert!(!serialized.contains("SECRET_AGY_TITLE"));
    assert!(!serialized.contains("SECRET_AGY_PREVIEW"));
    assert!(!serialized.contains("SECRET_RAW_SUMMARY"));
    assert!(!serialized.contains("SECRET_OC_TITLE"));
    assert!(!serialized.contains("SECRET_MESSAGE_BODY"));

    // Push override on exact same claude session switches it from running -> waiting without double counting
    reg.ingest_push_value(
        &json!({
            "engine": "claude",
            "sessionId": "claude-live-1",
            "status": "waiting",
            "label": "Bearer sk-secret-token-should-redact",
            "updatedAt": now_ms + 100
        }),
        now_ms + 100,
    );
    let merged_snap =
        collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 100);
    assert_eq!(merged_snap.total_running, 2);
    assert_eq!(merged_snap.total_waiting, 3);
    let merged_json = serde_json::to_string(&merged_snap).expect("serialize merged");
    assert!(!merged_json.contains("sk-secret-token-should-redact"));

    // In-app ACP session adds running count cleanly and clears on Done
    reg.update_in_app_acp(
        "agy",
        "acp-session-99",
        AgentTaskState::Running,
        Some("ACP Drawer"),
        now_ms + 200,
    );
    let acp_snap =
        collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 200);
    assert_eq!(acp_snap.total_running, 3);

    reg.update_in_app_acp(
        "agy",
        "acp-session-99",
        AgentTaskState::Done,
        None,
        now_ms + 300,
    );
    let after_acp =
        collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 300);
    assert_eq!(after_acp.total_running, 2);

    let _ = std::fs::remove_dir_all(&root);
}
