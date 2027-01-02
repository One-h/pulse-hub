use core_bus::agent_monitor::{
    collect_agent_snapshot, AgentMonitorRegistry, ProbeRoots, ProbeRootsCache, ProcessSnapshot,
    DEFAULT_PROBE_ROOTS_CACHE_TTL,
};
use core_bus::bus::{
    effective_agent_monitor_poll_interval, EventBus, AGENT_MONITOR_HIDDEN_MIN_INTERVAL,
};
use core_bus::proxy::{MemorySecretResolver, NetworkProxy};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::notifications::{ConditionMatchMode, NotificationActions, NotificationRule};
use hub_store::StateStore;
use rusqlite::Connection;
use serde_json::json;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::time::timeout;
use widget_pkg::{
    DataSourceSpec, RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-agent-cache-{name}-{}",
        uuid::Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn in_memory_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("in-memory sqlite");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("epoch time")
        .as_millis() as i64
}

fn write_and_bump_mtime(path: &Path, content: &[u8], bumped_mtime: SystemTime) {
    fs::write(path, content).expect("write file");
    let file = OpenOptions::new().write(true).open(path).expect("open");
    file.set_modified(bumped_mtime).expect("set_modified");
}

fn make_agent_monitor_widget(
    id: &str,
    topic: &str,
    interval_ms: u64,
    priority: Option<&str>,
) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: id.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec![topic.into()],
            sources: vec![DataSourceSpec {
                id: "agents".into(),
                source_type: "agent_monitor".into(),
                interval_ms: Some(interval_ms),
                topic: topic.into(),
                engines: vec!["claude".into()],
                stale_ttl_sec: Some(120),
                priority: priority.map(ToString::to_string),
                ..DataSourceSpec::default()
            }],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

fn mark_visible(store: &StateStore, pkg: &WidgetPackage) {
    store.upsert_widget(pkg, 1000).expect("upsert widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: 0.0,
            y: 0.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("upsert visible layout");
}

fn make_rule(id: &str, topic: &str, enabled: bool) -> NotificationRule {
    NotificationRule {
        id: id.into(),
        name: id.into(),
        enabled,
        topic: topic.into(),
        match_mode: ConditionMatchMode::All,
        conditions: vec![],
        for_sec: 0,
        cooldown_sec: 0,
        dedup_key_template: None,
        dedup_ttl_sec: 0,
        actions: NotificationActions::default(),
        source_widget_id: None,
        created_at: 0,
        updated_at: 0,
    }
}

fn create_agy_db(dir: &Path, conv_id: &str, status: &str, not_fully_idle: i64, wal_mode: bool) {
    fs::create_dir_all(dir.join("conversations")).expect("create agy conversations dir");
    fs::write(
        dir.join("conversations").join(format!("{conv_id}.pb")),
        b"pb-1",
    )
    .expect("write agy pb");
    let conn = Connection::open(dir.join("conversation_summaries.db")).expect("open agy db");
    if wal_mode {
        conn.pragma_update(None, "journal_mode", "WAL")
            .expect("enable WAL");
    }
    conn.execute_batch(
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
    .expect("create schema");
    conn.execute(
        "INSERT INTO conversation_summaries VALUES (?1, 'PRIVATE_TITLE', 'PRIVATE_PREVIEW', ?2, ?3, 0, '0001-01-01 00:00:00+00:00', X'0102')",
        rusqlite::params![conv_id, status, not_fully_idle],
    )
    .expect("insert agy row");
}

#[test]
fn probe_roots_cache_detects_once_within_ttl_and_invalidates_cleanly() {
    assert!(DEFAULT_PROBE_ROOTS_CACHE_TTL >= Duration::from_secs(60));
    assert!(DEFAULT_PROBE_ROOTS_CACHE_TTL <= Duration::from_secs(120));

    let mut cache = ProbeRootsCache::with_ttl(Duration::from_secs(90));
    let t0 = Instant::now();

    let r1 = cache.get_or_detect_with(t0, || {
        let mut r = ProbeRoots::empty();
        r.installed_engines.insert("claude".into(), true);
        r
    });
    assert_eq!(cache.detect_count(), 1);
    assert_eq!(r1.installed_engines.get("claude"), Some(&true));

    // Repeated calls inside TTL reuse cached result without invoking detector.
    let r2 = cache.get_or_detect_with(t0 + Duration::from_secs(30), ProbeRoots::empty);
    let r3 = cache.get_or_detect_with(t0 + Duration::from_secs(89), ProbeRoots::empty);
    assert_eq!(cache.detect_count(), 1);
    assert_eq!(r2.installed_engines.get("claude"), Some(&true));
    assert_eq!(r3.installed_engines.get("claude"), Some(&true));

    // TTL expiration triggers a single re-detection.
    let r4 = cache.get_or_detect_with(t0 + Duration::from_secs(90), || {
        let mut r = ProbeRoots::empty();
        r.installed_engines.insert("codex".into(), true);
        r
    });
    assert_eq!(cache.detect_count(), 2);
    assert_eq!(r4.installed_engines.get("codex"), Some(&true));

    // Manual invalidation forces immediate re-detection inside TTL.
    cache.invalidate();
    let r5 = cache.get_or_detect_with(t0 + Duration::from_secs(95), ProbeRoots::empty);
    assert_eq!(cache.detect_count(), 3);
    assert!(r5.installed_engines.is_empty());

    // EventBus integration reuses ProbeRootsCache across repeated snapshots.
    let (_store, bus) = in_memory_bus();
    let _ = bus.collect_agent_monitor_snapshot(&[], Some(60));
    let _ = bus.collect_agent_monitor_snapshot(&[], Some(60));
    let _ = bus.collect_agent_monitor_snapshot(&[], Some(60));
    assert_eq!(bus.agent_probe_roots_detect_count(), 1);

    bus.invalidate_agent_probe_roots_cache();
    let _ = bus.collect_agent_monitor_snapshot(&[], Some(60));
    assert_eq!(bus.agent_probe_roots_detect_count(), 2);
}

#[test]
fn claude_probe_caches_by_mtime_len_checks_live_pids_and_evicts_removed_files() {
    let root = make_temp_dir("claude");
    let sessions_dir = root.join("sessions");
    fs::create_dir_all(&sessions_dir).expect("create sessions dir");

    let now = SystemTime::now();
    let now_ms = now_epoch_ms();
    let live_pid = std::process::id();
    let live_path = sessions_dir.join(format!("{live_pid}.json"));
    let dead_path = sessions_dir.join("99999999.json");
    let corrupt_path = sessions_dir.join("corrupt.json");

    write_and_bump_mtime(
        &live_path,
        json!({
            "pid": live_pid,
            "sessionId": "claude-s1",
            "cwd": "/tmp/pulse-hub",
            "status": "running",
            "updatedAt": now_ms,
            "prompt": "SENSITIVE_PROMPT_TEXT"
        })
        .to_string()
        .as_bytes(),
        now,
    );
    write_and_bump_mtime(
        &dead_path,
        json!({
            "pid": 99_999_999u32,
            "sessionId": "claude-dead",
            "status": "running",
            "updatedAt": now_ms
        })
        .to_string()
        .as_bytes(),
        now,
    );
    write_and_bump_mtime(&corrupt_path, b"{not-json", now);

    let roots = ProbeRoots {
        claude_dir: Some(root.clone()),
        ..ProbeRoots::empty()
    };
    let mut procs = ProcessSnapshot::default();
    procs.live_pids.insert(live_pid);
    procs.counts.insert("claude".into(), 1);
    let engines = vec!["claude".to_string()];
    let mut reg = AgentMonitorRegistry::default();

    // Poll 1: reads all 3 JSON files once (including dead + corrupt).
    let s1 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms);
    assert_eq!(s1.total_running, 1);
    assert_eq!(s1.total_waiting, 0);
    assert_eq!(reg.probe_stats().claude_file_reads, 3);
    assert_eq!(reg.probe_stats().claude_cache_hits, 0);
    assert_eq!(reg.probe_cache_lens().0, 3);

    // Poll 2: unchanged files -> zero re-reads, 3 cache hits.
    let s2 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 500);
    assert_eq!(s2.total_running, 1);
    assert_eq!(reg.probe_stats().claude_file_reads, 3);
    assert_eq!(reg.probe_stats().claude_cache_hits, 3);

    // Poll 3: live_pid exits while file stays untouched -> still hits cache, drops session.
    procs.live_pids.clear();
    let s3 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 1000);
    assert_eq!(s3.total_running, 0);
    assert_eq!(reg.probe_stats().claude_file_reads, 3);
    assert_eq!(reg.probe_stats().claude_cache_hits, 6);

    // Poll 4: live_pid returns and file updates to waiting -> invalidates single entry immediately.
    procs.live_pids.insert(live_pid);
    write_and_bump_mtime(
        &live_path,
        json!({
            "pid": live_pid,
            "sessionId": "claude-s1",
            "cwd": "/tmp/pulse-hub",
            "status": "waiting",
            "updatedAt": now_ms + 1500
        })
        .to_string()
        .as_bytes(),
        now + Duration::from_secs(2),
    );
    let s4 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 2000);
    assert_eq!(s4.total_running, 0);
    assert_eq!(s4.total_waiting, 1);
    assert_eq!(reg.probe_stats().claude_file_reads, 4);
    assert_eq!(reg.probe_stats().claude_cache_hits, 8);

    // Poll 5: removed files are evicted from cache so memory stays bounded.
    fs::remove_file(&dead_path).expect("remove dead");
    fs::remove_file(&corrupt_path).expect("remove corrupt");
    let _ = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 2500);
    assert_eq!(reg.probe_cache_lens().0, 1);

    // Removing the entire directory clears the remaining cache entry.
    let _ = fs::remove_dir_all(&root);
    let s6 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 3000);
    assert_eq!(s6.total_waiting, 0);
    assert_eq!(reg.probe_cache_lens().0, 0);
}

#[test]
fn codex_probe_caches_by_mtime_len_invalidates_on_append_and_bounds_entries() {
    let root = make_temp_dir("codex");
    let day_dir = root.join("sessions/2027/01/02");
    fs::create_dir_all(&day_dir).expect("create codex day dir");

    let now = SystemTime::now();
    let now_ms = now_epoch_ms();
    let running_path = day_dir.join("rollout-run1.jsonl");
    let empty_path = day_dir.join("rollout-empty.jsonl");

    write_and_bump_mtime(
        &running_path,
        b"{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n",
        now,
    );
    write_and_bump_mtime(&empty_path, b"", now);

    let roots = ProbeRoots {
        codex_dir: Some(root.clone()),
        ..ProbeRoots::empty()
    };
    let mut procs = ProcessSnapshot::default();
    procs.counts.insert("codex".into(), 1);
    let engines = vec!["codex".to_string()];
    let mut reg = AgentMonitorRegistry::default();

    // Poll 1: reads both files once (empty file cached as Some(None)).
    let s1 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms);
    assert_eq!(s1.total_running, 1);
    assert_eq!(s1.total_waiting, 0);
    assert_eq!(reg.probe_stats().codex_file_reads, 2);
    assert_eq!(reg.probe_stats().codex_cache_hits, 0);
    assert_eq!(reg.probe_cache_lens().1, 2);

    // Poll 2: unchanged -> zero re-reads, 2 cache hits.
    let s2 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 500);
    assert_eq!(s2.total_running, 1);
    assert_eq!(reg.probe_stats().codex_file_reads, 2);
    assert_eq!(reg.probe_stats().codex_cache_hits, 2);

    // Poll 3: append approval request -> only modified file re-read, empty stays cached.
    {
        let mut f = OpenOptions::new()
            .append(true)
            .open(&running_path)
            .expect("append codex");
        writeln!(
            f,
            "{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"exec_approval_request\"}}}}"
        )
        .expect("write line");
        f.set_modified(now + Duration::from_secs(2))
            .expect("bump mtime");
    }
    let s3 = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 2000);
    assert_eq!(s3.total_running, 0);
    assert_eq!(s3.total_waiting, 1);
    assert_eq!(reg.probe_stats().codex_file_reads, 3);
    assert_eq!(reg.probe_stats().codex_cache_hits, 3);

    // Poll 4: remove empty file -> evicted cleanly.
    fs::remove_file(&empty_path).expect("remove empty");
    let _ = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 2500);
    assert_eq!(reg.probe_cache_lens().1, 1);

    // Poll 5: > 20 recent files -> cache remains strictly capped at 20.
    for i in 0..24u64 {
        let p = day_dir.join(format!("rollout-extra-{i:02}.jsonl"));
        write_and_bump_mtime(
            &p,
            b"{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n",
            now + Duration::from_secs(3) + Duration::from_millis(i * 10),
        );
    }
    let _ = collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 5000);
    assert_eq!(reg.probe_cache_lens().1, 20);

    // Stopping codex clears its cache cleanly.
    procs.counts.clear();
    let s_stopped =
        collect_agent_snapshot(&mut reg, &engines, Some(300), &roots, &procs, now_ms + 6000);
    assert_eq!(s_stopped.total_running, 0);
    assert_eq!(reg.probe_cache_lens().1, 0);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn agy_probe_caches_by_db_wal_and_conversations_fingerprint_and_respects_ttl() {
    let root = make_temp_dir("agy");
    create_agy_db(&root, "agy-1", "CASCADE_RUN_STATUS_RUNNING", 1, true);
    let now_ms = now_epoch_ms();

    let roots = ProbeRoots {
        agy_dir: Some(root.clone()),
        ..ProbeRoots::empty()
    };
    let mut procs = ProcessSnapshot::default();
    procs.counts.insert("agy".into(), 1);
    let engines = vec!["agy".to_string()];
    let mut reg = AgentMonitorRegistry::default();

    // Poll 1: opens SQLite once and caches raw rows.
    let s1 = collect_agent_snapshot(&mut reg, &engines, Some(60), &roots, &procs, now_ms);
    assert_eq!(s1.total_running, 1);
    assert_eq!(s1.total_waiting, 0);
    assert_eq!(reg.probe_stats().agy_db_opens, 1);
    assert_eq!(reg.probe_stats().agy_cache_hits, 0);
    assert_eq!(reg.probe_cache_lens().2, 1);

    // Poll 2: unchanged DB, WAL, and conversations/ dir -> zero SQLite opens.
    let s2 = collect_agent_snapshot(&mut reg, &engines, Some(60), &roots, &procs, now_ms + 1000);
    assert_eq!(s2.total_running, 1);
    assert_eq!(reg.probe_stats().agy_db_opens, 1);
    assert_eq!(reg.probe_stats().agy_cache_hits, 1);

    // Poll 3: advancing past stale TTL still drops expired rows without reopening SQLite.
    let s3 = collect_agent_snapshot(
        &mut reg,
        &engines,
        Some(60),
        &roots,
        &procs,
        now_ms + 120_000,
    );
    assert_eq!(s3.total_running, 0);
    assert_eq!(reg.probe_stats().agy_db_opens, 1);
    assert_eq!(reg.probe_stats().agy_cache_hits, 2);

    // Poll 4: hold an active WAL writer open so the update stays in -wal without touching main .db.
    let writer_conn = Connection::open(root.join("conversation_summaries.db")).expect("reopen");
    writer_conn
        .execute(
            "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_WAITING_FOR_INPUT' WHERE conversation_id = 'agy-1'",
            [],
        )
        .expect("update wal row");
    let wal_path = root.join("conversation_summaries.db-wal");
    assert!(
        wal_path.is_file() && fs::metadata(&wal_path).expect("wal meta").len() > 0,
        "WAL update must write frames to -wal"
    );
    let s4 = collect_agent_snapshot(&mut reg, &engines, Some(60), &roots, &procs, now_ms + 2000);
    assert_eq!(s4.total_running, 0);
    assert_eq!(s4.total_waiting, 1);
    assert_eq!(reg.probe_stats().agy_db_opens, 2);
    assert_eq!(reg.probe_stats().agy_cache_hits, 2);
    drop(writer_conn);

    // Poll 5: adding a .pb file changes conversations/ directory fingerprint -> invalidates cache.
    let pb_new = root.join("conversations").join("agy-2.pb");
    File::create(&pb_new).expect("create new pb");
    let _ = collect_agent_snapshot(&mut reg, &engines, Some(60), &roots, &procs, now_ms + 2500);
    assert_eq!(reg.probe_stats().agy_db_opens, 3);

    // Deleting the DB clears the cached AGY entry cleanly.
    let _ = fs::remove_dir_all(&root);
    let s6 = collect_agent_snapshot(&mut reg, &engines, Some(60), &roots, &procs, now_ms + 3000);
    assert_eq!(s6.total_waiting, 0);
    assert_eq!(reg.probe_cache_lens().2, 0);
}

#[test]
fn effective_agent_monitor_poll_interval_respects_priority_and_rules() {
    assert_eq!(AGENT_MONITOR_HIDDEN_MIN_INTERVAL, Duration::from_secs(15));
    assert_eq!(
        effective_agent_monitor_poll_interval(Duration::from_secs(3), false, None, false),
        Duration::from_secs(3)
    );
    assert_eq!(
        effective_agent_monitor_poll_interval(Duration::from_secs(3), true, None, false),
        Duration::from_secs(15)
    );
    assert_eq!(
        effective_agent_monitor_poll_interval(Duration::from_secs(3), true, Some("high"), false),
        Duration::from_secs(3)
    );
    assert_eq!(
        effective_agent_monitor_poll_interval(Duration::from_secs(3), true, None, true),
        Duration::from_secs(3)
    );
    assert_eq!(
        effective_agent_monitor_poll_interval(Duration::from_secs(10), true, None, false),
        Duration::from_secs(50)
    );
}

async fn recv_topic_count(
    rx: &mut tokio::sync::broadcast::Receiver<hub_contracts::bus::BusEvent>,
    topic: &str,
    window: Duration,
) -> usize {
    let deadline = tokio::time::Instant::now() + window;
    let mut count = 0usize;
    while tokio::time::Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        match timeout(rem, rx.recv()).await {
            Ok(Ok(evt)) if evt.topic == topic => count += 1,
            Ok(Ok(_)) => {}
            _ => break,
        }
    }
    count
}

#[tokio::test]
async fn agent_monitor_throttles_when_hidden_and_wakes_immediately_on_visible() {
    let (store, bus) = in_memory_bus();
    bus.set_agent_probe_roots_for_test(Some(ProbeRoots::empty()));
    let mut rx = bus.subscribe();

    let pkg = make_agent_monitor_widget("com.test.agent-bg", "agent.bg.status", 500, None);
    mark_visible(&store, &pkg);
    bus.schedule_widget_sources(&pkg).expect("schedule bg");

    // Wait for initial snapshot while visible, then hide window immediately.
    timeout(Duration::from_secs(2), async {
        loop {
            let evt = rx.recv().await.expect("recv");
            if evt.topic == "agent.bg.status" {
                break;
            }
        }
    })
    .await
    .expect("initial snapshot");

    bus.set_window_hidden(true);
    // Allow at most one in-flight visible 500ms sleep to finish and enter the hidden throttle window.
    let _ = recv_topic_count(&mut rx, "agent.bg.status", Duration::from_millis(650)).await;

    // At 500ms base interval, 1300ms would emit >= 2 snapshots if unthrottled; hidden throttle is 15s.
    let during_hidden =
        recv_topic_count(&mut rx, "agent.bg.status", Duration::from_millis(1300)).await;
    assert_eq!(
        during_hidden, 0,
        "hidden unsubscribed non-high agent_monitor must throttle"
    );

    // Restoring visibility must wake the monitor immediately without waiting 15s.
    let wake_start = Instant::now();
    bus.set_window_hidden(false);
    timeout(Duration::from_millis(500), async {
        loop {
            let evt = rx.recv().await.expect("recv");
            if evt.topic == "agent.bg.status" {
                break;
            }
        }
    })
    .await
    .expect("visibility restore must wake agent_monitor immediately");
    assert!(wake_start.elapsed() < Duration::from_millis(500));

    bus.stop_widget_sources(&pkg.manifest.id);
}

#[tokio::test]
async fn agent_monitor_keeps_base_interval_when_hidden_for_high_priority_or_enabled_rule() {
    let (store, bus) = in_memory_bus();
    bus.set_agent_probe_roots_for_test(Some(ProbeRoots::empty()));
    let mut rx = bus.subscribe();

    let high_pkg = make_agent_monitor_widget(
        "com.test.agent-high",
        "agent.high.status",
        500,
        Some("high"),
    );
    let rule_pkg =
        make_agent_monitor_widget("com.test.agent-ruled", "agent.ruled.status", 500, None);
    mark_visible(&store, &high_pkg);
    mark_visible(&store, &rule_pkg);

    let rule = make_rule("rule-agent-ruled", "agent.ruled.*", true);
    bus.notifications().save_rule(&rule).expect("save rule");

    bus.set_window_hidden(true);
    bus.schedule_widget_sources(&high_pkg)
        .expect("schedule high");
    bus.schedule_widget_sources(&rule_pkg)
        .expect("schedule ruled");

    let deadline = tokio::time::Instant::now() + Duration::from_millis(1600);
    let mut high_count = 0usize;
    let mut ruled_count = 0usize;
    while tokio::time::Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        match timeout(rem, rx.recv()).await {
            Ok(Ok(evt)) if evt.topic == "agent.high.status" => high_count += 1,
            Ok(Ok(evt)) if evt.topic == "agent.ruled.status" => ruled_count += 1,
            Ok(Ok(_)) => {}
            _ => break,
        }
    }
    assert!(
        high_count >= 2,
        "high-priority agent_monitor must not throttle when hidden (got {high_count})"
    );
    assert!(
        ruled_count >= 2,
        "rule-subscribed agent_monitor must not throttle when hidden (got {ruled_count})"
    );

    // Disabling the rule allows throttling; re-enabling wakes it promptly.
    bus.notifications()
        .set_rule_enabled("rule-agent-ruled", false)
        .expect("disable rule");
    let _ = recv_topic_count(&mut rx, "agent.ruled.status", Duration::from_millis(600)).await;
    let throttled_count =
        recv_topic_count(&mut rx, "agent.ruled.status", Duration::from_millis(1200)).await;
    assert_eq!(
        throttled_count, 0,
        "disabling rule should allow hidden agent_monitor to throttle"
    );

    let wake_start = Instant::now();
    bus.notifications()
        .set_rule_enabled("rule-agent-ruled", true)
        .expect("enable rule");
    bus.sync_widget_sources_for_rule_patterns(&["agent.ruled.*".into()])
        .expect("sync rule");
    timeout(Duration::from_millis(500), async {
        loop {
            let evt = rx.recv().await.expect("recv");
            if evt.topic == "agent.ruled.status" {
                break;
            }
        }
    })
    .await
    .expect("enabling rule should wake throttled agent_monitor promptly");
    assert!(wake_start.elapsed() < Duration::from_millis(500));

    bus.stop_widget_sources(&high_pkg.manifest.id);
    bus.stop_widget_sources(&rule_pkg.manifest.id);
}

#[tokio::test]
#[ignore = "manual perf benchmark: cargo test -p core-bus --test agent_monitor_cache_perf bench_ -- --ignored --nocapture"]
async fn bench_agent_monitor_cache_vs_uncached() {
    let root = make_temp_dir("bench");
    let claude_dir = root.join("claude");
    let codex_dir = root.join("codex");
    let agy_dir = root.join("agy");
    fs::create_dir_all(claude_dir.join("sessions")).expect("claude dir");
    let codex_day = codex_dir.join("sessions/2027/01/02");
    fs::create_dir_all(&codex_day).expect("codex dir");

    let now = SystemTime::now();
    let now_ms = now_epoch_ms();
    let live_pid = std::process::id();

    for i in 0..10u32 {
        let pid = if i == 0 { live_pid } else { 90_000_000 + i };
        write_and_bump_mtime(
            &claude_dir.join("sessions").join(format!("{pid}.json")),
            json!({
                "pid": pid,
                "sessionId": format!("claude-bench-{i}"),
                "cwd": "/tmp/pulse-hub",
                "status": "running",
                "updatedAt": now_ms
            })
            .to_string()
            .as_bytes(),
            now,
        );
    }

    let padding =
        "{\"type\":\"response_item\",\"payload\":{\"type\":\"reasoning\"}}\n".repeat(1000);
    for i in 0..20u32 {
        let content = format!(
            "{padding}{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"exec_approval_request\"}}}}\n"
        );
        write_and_bump_mtime(
            &codex_day.join(format!("rollout-bench-{i:02}.jsonl")),
            content.as_bytes(),
            now,
        );
    }
    create_agy_db(
        &agy_dir,
        "agy-bench-1",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        true,
    );

    let roots = ProbeRoots {
        claude_dir: Some(claude_dir),
        codex_dir: Some(codex_dir),
        agy_dir: Some(agy_dir),
        ..ProbeRoots::empty()
    };
    let mut procs = ProcessSnapshot::default();
    procs.live_pids.insert(live_pid);
    procs.counts.insert("claude".into(), 1);
    procs.counts.insert("codex".into(), 1);
    procs.counts.insert("agy".into(), 1);
    let engines = vec!["claude".to_string(), "codex".to_string(), "agy".to_string()];

    const ITERS: u64 = 100;

    // Baseline: fresh registry per tick (simulates uncached session probes).
    let t_uncached = Instant::now();
    for step in 0..ITERS {
        let mut fresh = AgentMonitorRegistry::default();
        let _ = collect_agent_snapshot(
            &mut fresh,
            &engines,
            Some(300),
            &roots,
            &procs,
            now_ms + step as i64,
        );
    }
    let uncached_dur = t_uncached.elapsed();

    // Optimized: reused registry across ticks (incremental (mtime, len) cache).
    let mut cached = AgentMonitorRegistry::default();
    let t_cached = Instant::now();
    for step in 0..ITERS {
        let _ = collect_agent_snapshot(
            &mut cached,
            &engines,
            Some(300),
            &roots,
            &procs,
            now_ms + step as i64,
        );
    }
    let cached_dur = t_cached.elapsed();
    let stats = cached.probe_stats();

    // ProbeRoots uncached vs cached.
    let t_roots_uncached = Instant::now();
    for _ in 0..ITERS {
        let _ = ProbeRoots::detect_from_system();
    }
    let roots_uncached_dur = t_roots_uncached.elapsed();

    let mut roots_cache = ProbeRootsCache::new();
    let t_roots_cached = Instant::now();
    for _ in 0..ITERS {
        let _ = roots_cache.get_or_detect();
    }
    let roots_cached_dur = t_roots_cached.elapsed();

    println!("=== agent_monitor benchmark ({ITERS} polls) ===");
    println!(
        "session probes (10 claude + 20 codex 64KB + 1 agy WAL db): uncached={:.2} ms ({:.2} ms/poll), cached={:.2} ms ({:.2} ms/poll), speedup={:.2}x",
        uncached_dur.as_secs_f64() * 1000.0,
        uncached_dur.as_secs_f64() * 1000.0 / ITERS as f64,
        cached_dur.as_secs_f64() * 1000.0,
        cached_dur.as_secs_f64() * 1000.0 / ITERS as f64,
        uncached_dur.as_secs_f64() / cached_dur.as_secs_f64().max(1e-9),
    );
    println!(
        "cache stats: claude reads={} hits={}, codex reads={} hits={}, agy db_opens={} hits={}",
        stats.claude_file_reads,
        stats.claude_cache_hits,
        stats.codex_file_reads,
        stats.codex_cache_hits,
        stats.agy_db_opens,
        stats.agy_cache_hits,
    );
    println!(
        "ProbeRoots::detect_from_system: uncached={:.2} ms ({:.2} ms/poll), cached={:.2} ms ({:.4} ms/poll), detects={}, speedup={:.1}x",
        roots_uncached_dur.as_secs_f64() * 1000.0,
        roots_uncached_dur.as_secs_f64() * 1000.0 / ITERS as f64,
        roots_cached_dur.as_secs_f64() * 1000.0,
        roots_cached_dur.as_secs_f64() * 1000.0 / ITERS as f64,
        roots_cache.detect_count(),
        roots_uncached_dur.as_secs_f64() / roots_cached_dur.as_secs_f64().max(1e-9),
    );

    let _ = fs::remove_dir_all(&root);
}
