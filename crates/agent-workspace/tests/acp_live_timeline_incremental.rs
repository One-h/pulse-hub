use agent_workspace::{AcpLiveSessionMeta, AcpLiveStore, AcpPermissionDelta, AcpToolCallDelta};
use hub_contracts::acp::{
    AcpAttachmentKind, AcpPermissionDecision, AcpPermissionMode, AcpPermissionOption,
    AcpPromptAttachment, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry, AcpTimelineItem,
    AcpTimelineMessageKind, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_store::StateStore;
use rusqlite::Connection;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_db_path(tag: &str) -> (std::path::PathBuf, std::path::PathBuf) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("pulse-hub-issue193-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    let db_path = dir.join("state.sqlite");
    (dir, db_path)
}

fn make_session(session_id: &str, timeline: Vec<AcpTimelineItem>) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        title: format!("Session {session_id}"),
        engine: "codex".to_string(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp/repo".to_string(),
        remote_session_id: Some(format!("remote-{session_id}")),
        model: Some("gpt-5.4".to_string()),
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 360,
        h: 440,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: Some("gpt-5.4".to_string()),
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline,
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1_000,
        updated_at: 1_000,
    }
}

fn make_entry(seq: u64, kind: AcpTimelineMessageKind, text: &str, ts: i64) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: format!("e-{seq}"),
        seq,
        kind,
        text: Some(text.to_string()),
        tool_call_id: None,
        title: None,
        status: None,
        tool_kind: None,
        detail: None,
        raw_input: None,
        raw_output: None,
        locations: Vec::new(),
        request_id: None,
        options: Vec::new(),
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: Vec::new(),
        ts,
    }
}

fn read_raw_timeline_json(db_path: &std::path::Path, session_id: &str) -> String {
    let conn = Connection::open(db_path).expect("open raw sqlite");
    conn.query_row(
        "SELECT timeline_json FROM acp_sessions WHERE session_id = ?1",
        [session_id],
        |r| r.get::<_, String>(0),
    )
    .expect("read raw timeline_json")
}

fn count_raw_timeline_rows(db_path: &std::path::Path, session_id: &str) -> i64 {
    let conn = Connection::open(db_path).expect("open raw sqlite");
    conn.query_row(
        "SELECT COUNT(*) FROM acp_timeline_items WHERE session_id = ?1",
        [session_id],
        |r| r.get::<_, i64>(0),
    )
    .expect("count raw timeline rows")
}

#[test]
fn incremental_batch_upsert_and_dirty_update_never_rewrites_timeline_json() {
    let (dir, db_path) = temp_db_path("batch-upsert");
    let store = StateStore::open_file(&db_path).expect("open store");
    store
        .upsert_acp_session(&make_session("acp-batch", Vec::new()))
        .expect("upsert session");

    let initial_entries: Vec<AcpTimelineEntry> = (1..=1_200)
        .map(|seq| {
            let kind = if seq % 2 == 1 {
                AcpTimelineMessageKind::User
            } else {
                AcpTimelineMessageKind::Assistant
            };
            make_entry(seq, kind, &format!("Message #{seq}"), 10_000 + seq as i64)
        })
        .collect();

    let written = store
        .upsert_acp_timeline_items_batch("acp-batch", &initial_entries, 20_000)
        .expect("batch upsert 1200");
    assert_eq!(written, 1_200);
    assert_eq!(read_raw_timeline_json(&db_path, "acp-batch"), "[]");
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-batch"), 1_200);

    // Dirty update on seq 1200 + append seq 1201 in a single batch
    let mut dirty_1200 = make_entry(
        1_200,
        AcpTimelineMessageKind::Assistant,
        "Message #1200 (streamed complete)",
        25_000,
    );
    dirty_1200.id = "e-1200".to_string();
    let new_1201 = make_entry(1_201, AcpTimelineMessageKind::User, "Follow-up", 25_010);
    let updated = store
        .upsert_acp_timeline_items_batch("acp-batch", &[dirty_1200, new_1201], 25_010)
        .expect("incremental batch update");
    assert_eq!(updated, 2);

    // timeline_json remains empty; acp_timeline_items holds all 1201 rows with updated #1200
    assert_eq!(read_raw_timeline_json(&db_path, "acp-batch"), "[]");
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-batch"), 1_201);

    let latest = store
        .list_acp_timeline_page("acp-batch", None, 2)
        .expect("latest 2");
    assert_eq!(latest.total_count, 1_201);
    assert!(latest.has_more);
    assert_eq!(latest.oldest_seq, Some(1_200));
    assert_eq!(latest.newest_seq, Some(1_201));
    assert_eq!(
        latest.entries[0].text.as_deref(),
        Some("Message #1200 (streamed complete)")
    );
    assert_eq!(latest.entries[1].text.as_deref(), Some("Follow-up"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn legacy_timeline_json_auto_migrates_on_open_and_lazy_read_without_data_loss() {
    let (dir, db_path) = temp_db_path("legacy-migrate");
    let legacy_items = vec![
        AcpTimelineItem::User {
            id: "u-1".into(),
            text: "Inspect build".into(),
            attachments: vec![AcpPromptAttachment {
                id: "att-1".into(),
                kind: AcpAttachmentKind::File,
                name: "Cargo.toml".into(),
                mime_type: "text/plain".into(),
                size_bytes: 128,
                path: Some("/tmp/Cargo.toml".into()),
                width: None,
                height: None,
            }],
            ts: 1_000,
        },
        AcpTimelineItem::Thought {
            id: "th-2".into(),
            text: "Checking dependencies".into(),
            ts: 1_100,
        },
        AcpTimelineItem::Tool {
            id: "tc-3".into(),
            tool_call_id: Some("call-3".into()),
            title: "cargo test".into(),
            status: "completed".into(),
            tool_kind: Some("execute".into()),
            detail: Some("ok".into()),
            ts: 1_200,
        },
        AcpTimelineItem::Permission {
            id: "perm-4".into(),
            request_id: "req-4".into(),
            title: "Run cargo test".into(),
            tool_kind: Some("execute".into()),
            raw_input_summary: Some("cargo test".into()),
            options: vec![AcpPermissionOption {
                option_id: "allow".into(),
                name: "Allow".into(),
                kind: "allow_once".into(),
            }],
            resolution: Some(AcpPermissionDecision::AllowOnce),
            ts: 1_250,
        },
        AcpTimelineItem::Assistant {
            id: "a-5".into(),
            text: "All green!".into(),
            ts: 1_300,
        },
        AcpTimelineItem::Error {
            id: "err-6".into(),
            summary: "Minor warning".into(),
            hint: String::new(),
            detail: "warning detail".into(),
            ts: 1_400,
        },
    ];
    let legacy_json = serde_json::to_string(&legacy_items).expect("serialize legacy timeline");

    // Seed raw SQLite file as if created by an older Pulse Hub version
    {
        let store = StateStore::open_file(&db_path).expect("init schema");
        store
            .upsert_acp_session(&make_session("acp-legacy-startup", Vec::new()))
            .expect("insert base session");
        drop(store);

        let raw = Connection::open(&db_path).expect("open raw");
        raw.execute(
            "UPDATE acp_sessions SET timeline_json = ?1 WHERE session_id = 'acp-legacy-startup'",
            [&legacy_json],
        )
        .expect("inject legacy timeline_json");
        assert_eq!(count_raw_timeline_rows(&db_path, "acp-legacy-startup"), 0);
    }

    // Re-open store: startup migration should move all 6 items and clear timeline_json
    let store = StateStore::open_file(&db_path).expect("reopen store");
    assert_eq!(read_raw_timeline_json(&db_path, "acp-legacy-startup"), "[]");
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-legacy-startup"), 6);

    let migrated_rec = store
        .get_acp_session("acp-legacy-startup")
        .expect("get migrated")
        .expect("session exists");
    assert_eq!(migrated_rec.total_timeline_count, Some(6));
    assert_eq!(migrated_rec.has_more_history, Some(false));
    assert_eq!(migrated_rec.oldest_timeline_seq, Some(1));
    assert_eq!(migrated_rec.timeline, legacy_items);

    // Also test lazy migration when a legacy row is injected after startup
    store
        .upsert_acp_session(&make_session("acp-legacy-lazy", Vec::new()))
        .expect("insert second session");
    {
        let raw = Connection::open(&db_path).expect("open raw");
        raw.execute(
            "UPDATE acp_sessions SET timeline_json = ?1 WHERE session_id = 'acp-legacy-lazy'",
            [&legacy_json],
        )
        .expect("inject lazy legacy timeline_json");
    }
    let lazy_page = store
        .list_acp_timeline_page("acp-legacy-lazy", None, 10)
        .expect("lazy page");
    assert_eq!(lazy_page.total_count, 6);
    assert_eq!(lazy_page.entries.len(), 6);
    assert_eq!(read_raw_timeline_json(&db_path, "acp-legacy-lazy"), "[]");
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-legacy-lazy"), 6);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn windowed_list_sessions_and_before_seq_pagination_on_large_timeline() {
    let store = StateStore::open_in_memory().expect("open store");
    store
        .upsert_acp_session(&make_session("acp-long", Vec::new()))
        .expect("upsert");

    let mut entries: Vec<AcpTimelineEntry> = (1..=1_250)
        .map(|seq| {
            let kind = if seq % 3 == 0 {
                AcpTimelineMessageKind::Assistant
            } else if seq % 3 == 1 {
                AcpTimelineMessageKind::User
            } else {
                AcpTimelineMessageKind::Tool
            };
            let mut entry = make_entry(seq, kind, &format!("Entry {seq}"), 50_000 + seq as i64);
            if kind == AcpTimelineMessageKind::Tool {
                entry.text = None;
                entry.title = Some(format!("Tool #{seq}"));
                entry.status = Some("completed".into());
            }
            entry
        })
        .collect();

    // Add a pending permission far back at seq 15 to verify indexed pending lookup
    entries[14] = AcpTimelineEntry {
        id: "perm-15".into(),
        seq: 15,
        kind: AcpTimelineMessageKind::Permission,
        text: None,
        tool_call_id: Some("tc-15".into()),
        title: Some("Approve deploy".into()),
        status: Some("pending".into()),
        tool_kind: Some("execute".into()),
        detail: None,
        raw_input: Some(json!({ "cmd": "deploy" })),
        raw_output: None,
        locations: Vec::new(),
        request_id: Some("req-15".into()),
        options: vec![AcpPermissionOption {
            option_id: "allow".into(),
            name: "Allow".into(),
            kind: "allow_once".into(),
        }],
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: Vec::new(),
        ts: 50_015,
    };

    store
        .upsert_acp_timeline_items_batch("acp-long", &entries, 60_000)
        .expect("seed 1250 items");

    // list_acp_sessions defaults to recent window (80) + accurate metadata
    let listed = store.list_acp_sessions(None).expect("list sessions");
    assert_eq!(listed.len(), 1);
    let rec = &listed[0];
    assert_eq!(rec.timeline.len(), DEFAULT_ACP_TIMELINE_WINDOW_LIMIT);
    assert_eq!(rec.total_timeline_count, Some(1_250));
    assert_eq!(rec.has_more_history, Some(true));
    assert_eq!(
        rec.oldest_timeline_seq,
        Some((1_250 - DEFAULT_ACP_TIMELINE_WINDOW_LIMIT + 1) as u64)
    );

    // Metadata-only list skips timeline loading entirely
    let meta_only = store
        .list_acp_sessions_with_timeline_limit(None, 0)
        .expect("meta only");
    assert!(meta_only[0].timeline.is_empty());
    assert_eq!(meta_only[0].total_timeline_count, None);

    // Page backwards from newest to oldest via before_seq and reconstruct the full 1..=1250 timeline
    let mut collected_seqs: Vec<u64> = Vec::new();
    let mut cursor: Option<u64> = None;
    let mut pages = 0usize;
    loop {
        let page = store
            .list_acp_timeline_page("acp-long", cursor, 100)
            .expect("page");
        pages += 1;
        assert_eq!(page.total_count, 1_250);
        // Each page must be strictly ascending
        for pair in page.entries.windows(2) {
            assert!(pair[0].seq < pair[1].seq);
        }
        let page_seqs: Vec<u64> = page.entries.iter().map(|e| e.seq).collect();
        collected_seqs.splice(0..0, page_seqs);
        if !page.has_more {
            assert_eq!(page.oldest_seq, Some(1));
            break;
        }
        cursor = page.oldest_seq;
    }
    assert_eq!(pages, 13);
    let expected_seqs: Vec<u64> = (1..=1_250).collect();
    assert_eq!(collected_seqs, expected_seqs);

    // Indexed summary & pending permission lookup without full timeline load
    let summary = store
        .get_acp_timeline_summary("acp-long")
        .expect("timeline summary");
    assert_eq!(summary.message_count, 1_250);
    assert_eq!(summary.last_ts, Some(51_250));
    assert_eq!(summary.last_user_entry.as_ref().map(|e| e.seq), Some(1_249));
    assert_eq!(
        summary
            .last_assistant_or_error_entry
            .as_ref()
            .map(|e| e.seq),
        Some(1_248)
    );

    let pending = store
        .list_acp_timeline_pending_permissions("acp-long")
        .expect("pending perms");
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].request_id.as_deref(), Some("req-15"));
}

#[test]
fn archive_restore_preserves_full_history_and_delete_reset_cascade_atomically() {
    let (dir, db_path) = temp_db_path("lifecycle-cascade");
    let store = StateStore::open_file(&db_path).expect("open store");
    store
        .upsert_acp_session(&make_session("acp-life", Vec::new()))
        .expect("upsert");

    let entries: Vec<AcpTimelineEntry> = (1..=150)
        .map(|seq| {
            make_entry(
                seq,
                AcpTimelineMessageKind::Assistant,
                &format!("Msg {seq}"),
                1_000 + seq as i64,
            )
        })
        .collect();
    store
        .upsert_acp_timeline_items_batch("acp-life", &entries, 2_000)
        .expect("seed 150");

    // Archive preserves all 150 rows and never writes timeline_json
    let archived = store
        .archive_acp_session("acp-life", None, 3_000)
        .expect("archive")
        .expect("exists");
    assert!(archived.archived);
    assert!(!archived.visible);
    assert_eq!(archived.total_timeline_count, Some(150));
    assert_eq!(archived.has_more_history, Some(true));
    assert_eq!(archived.timeline.len(), DEFAULT_ACP_TIMELINE_WINDOW_LIMIT);
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-life"), 150);
    assert_eq!(read_raw_timeline_json(&db_path, "acp-life"), "[]");

    // Restore preserves all 150 rows
    let restored = store
        .restore_acp_session("acp-life", None, 4_000)
        .expect("restore")
        .expect("exists");
    assert!(!restored.archived);
    assert!(restored.visible);
    assert_eq!(restored.total_timeline_count, Some(150));
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-life"), 150);

    // Updating session metadata via upsert_acp_session with windowed record does NOT truncate 150 -> 80!
    let mut updated_meta = restored;
    updated_meta.title = "Renamed Session".into();
    store
        .upsert_acp_session(&updated_meta)
        .expect("update meta");
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-life"), 150);

    // Transactional reset clears all timeline items + remote_session_id + status atomically
    let cleared = store
        .reset_acp_session_timeline_tx("acp-life", 5_000)
        .expect("reset tx");
    assert_eq!(cleared, 150);
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-life"), 0);
    let after_reset = store
        .get_acp_session("acp-life")
        .expect("get after reset")
        .expect("still exists");
    assert!(after_reset.timeline.is_empty());
    assert_eq!(after_reset.total_timeline_count, Some(0));
    assert_eq!(after_reset.remote_session_id, None);
    assert_eq!(after_reset.status, AcpSessionStatus::Idle);

    // Re-populate and delete -> cascade removes all acp_timeline_items with zero orphan rows
    store
        .upsert_acp_timeline_items_batch("acp-life", &entries[..40], 6_000)
        .expect("reseed 40");
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-life"), 40);
    assert!(store.delete_acp_session("acp-life").expect("delete"));
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-life"), 0);
    assert!(store
        .get_acp_session("acp-life")
        .expect("get deleted")
        .is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn acp_live_store_incremental_streaming_and_sync_dirty_only() {
    let (dir, db_path) = temp_db_path("live-store");
    let store = StateStore::open_file(&db_path).expect("open store");
    store
        .upsert_acp_session(&make_session("acp-live", Vec::new()))
        .expect("upsert");

    let live = AcpLiveStore::new(store.clone());
    live.register_session(AcpLiveSessionMeta {
        session_id: "acp-live".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Live".into(),
        engine: "codex".into(),
        model: None,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        cwd: "/tmp/repo".into(),
        remote_session_id: None,
        status: AcpSessionStatus::Running,
        last_error: None,
        archived: false,
        visible: true,
        connected: true,
        is_drawer: false,
        created_at: 1_000,
        updated_at: 1_000,
    });

    // Simulate > 250 entries (exceeds in-memory tail cache) to verify cache trimming preserves full SQLite history
    for turn in 1..=130 {
        let base_ts = 10_000 + turn * 100;
        live.append_user_prompt("acp-live", &format!("Prompt {turn}"), base_ts);
        live.append_text_chunk("acp-live", &format!("Part A {turn} "), base_ts + 10);
        live.append_text_chunk("acp-live", &format!("Part B {turn}"), base_ts + 20);
        if turn == 5 {
            live.record_permission_request(
                "acp-live",
                AcpPermissionDelta {
                    request_id: "old-perm-5".into(),
                    tool_call_id: Some("tc-5".into()),
                    title: "Early permission".into(),
                    tool_kind: Some("execute".into()),
                    raw_input: None,
                    options: Vec::new(),
                },
                base_ts + 25,
            );
        }
        if turn == 130 {
            live.record_tool_call(
                "acp-live",
                AcpToolCallDelta {
                    tool_call_id: Some("tc-last".into()),
                    title: "Final tool".into(),
                    title_explicit: true,
                    status: "completed".into(),
                    tool_kind: Some("read".into()),
                    detail: Some("done".into()),
                    raw_input: None,
                    raw_output: None,
                    locations: Vec::new(),
                },
                base_ts + 30,
            );
        }
    }
    live.flush_session("acp-live");

    // 130 user + 130 assistant + 1 permission + 1 tool = 262 rows
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-live"), 262);
    assert_eq!(read_raw_timeline_json(&db_path, "acp-live"), "[]");

    // Resolving an older permission outside the 200-item in-memory cache still resolves it in SQLite
    live.record_permission_resolved(
        "acp-live",
        "old-perm-5",
        AcpPermissionDecision::AllowOnce,
        99_000,
    );
    assert!(live
        .get_pending_permissions("acp-live")
        .expect("pending")
        .is_empty());

    // sync_timeline_items only writes dirty/new items and truncates trailing rows when shrunk
    let items: Vec<AcpTimelineItem> = live
        .get_timeline("acp-live")
        .expect("all")
        .into_iter()
        .take(5)
        .map(AcpTimelineEntry::into_timeline_item)
        .collect();
    let dirty_written = live
        .sync_timeline_items("acp-live", &items, 100_000)
        .expect("sync shrink");
    assert_eq!(
        dirty_written, 0,
        "unchanged prefix should write 0 dirty rows"
    );
    assert_eq!(count_raw_timeline_rows(&db_path, "acp-live"), 5);
    assert_eq!(read_raw_timeline_json(&db_path, "acp-live"), "[]");

    let _ = std::fs::remove_dir_all(&dir);
}
