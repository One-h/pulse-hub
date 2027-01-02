#[path = "common/mod.rs"]
mod common;

use agent_workspace::{AcpLiveStore, AcpToolCallDelta};
use common::{create_temp_dir, file_bus, test_services};
use core_bus::EventBus;
use hub_contracts::acp::{
    AcpPermissionDecision, AcpSessionCardRecord, AcpTimelineEntry, AcpTimelineItem,
    AcpTimelineMessageKind, DEFAULT_TOOL_DETAIL_MAX_BYTES,
};
use hub_contracts::desktop::{
    StorageCompactMode, StorageCompactOptionsDto, DEFAULT_TOOL_DEEP_COMPACT_DETAIL_MAX_BYTES,
    DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS,
};
use serde_json::json;

fn seed_session(store: &hub_store::StateStore, session_id: &str) {
    let rec = AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: "default".into(),
        title: "Compaction test".into(),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 0.0,
        y: 0.0,
        w: 360,
        h: 440,
        visible: true,
        z_index: 1,
        pinned: false,
        status: Default::default(),
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: Default::default(),
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1_000,
        updated_at: 1_000,
    };
    rec.validate().expect("valid session record");
    store.upsert_acp_session(&rec).expect("upsert session");
}

fn read_raw_item_jsons(
    db_path: &std::path::Path,
    session_id: &str,
) -> std::collections::BTreeMap<u64, (String, String)> {
    let conn = rusqlite::Connection::open(db_path).expect("open raw sqlite");
    let mut stmt = conn
        .prepare("SELECT seq, kind, item_json FROM acp_timeline_items WHERE session_id = ?1 ORDER BY seq ASC")
        .expect("prepare");
    let rows = stmt
        .query_map([session_id], |r| {
            Ok((
                r.get::<_, i64>(0)? as u64,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .expect("query");
    let mut out = std::collections::BTreeMap::new();
    for row in rows {
        let (seq, kind, raw) = row.expect("row");
        out.insert(seq, (kind, raw));
    }
    out
}

#[test]
fn compact_tool_history_preserves_dialogs_and_reclaims_disk_space() {
    let dir = create_temp_dir("pulse-hub-storage-compact");
    let db_path = dir.join("pulse-hub.sqlite");
    let (store, bus) = file_bus(&db_path);
    let services = test_services(&store, &bus, &dir.join("exports"), "tok-compact");
    let session_id = "acp-compact-1";
    seed_session(&store, session_id);

    let mut entries = Vec::new();
    let mut seq = 1u64;

    // Non-tool entries (including oversized assistant/user/thought/error) must remain byte-for-byte intact.
    let long_user_text = format!("USER_START_{}_USER_END", "用户需求".repeat(5_000));
    entries.push(AcpTimelineEntry::from_timeline_item(
        seq,
        &AcpTimelineItem::User {
            id: format!("u-{seq}"),
            text: long_user_text,
            attachments: Vec::new(),
            ts: 1_000 + seq as i64,
        },
    ));
    seq += 1;

    let long_thought_text = format!("THOUGHT_START_{}_THOUGHT_END", "思考过程".repeat(5_000));
    entries.push(AcpTimelineEntry::from_timeline_item(
        seq,
        &AcpTimelineItem::Thought {
            id: format!("th-{seq}"),
            text: long_thought_text,
            ts: 1_000 + seq as i64,
        },
    ));
    seq += 1;

    let long_assistant_text = format!("ASST_START_{}_ASST_END", "完整回复".repeat(6_000));
    entries.push(AcpTimelineEntry::from_timeline_item(
        seq,
        &AcpTimelineItem::Assistant {
            id: format!("a-{seq}"),
            text: long_assistant_text,
            ts: 1_000 + seq as i64,
        },
    ));
    seq += 1;

    entries.push(AcpTimelineEntry::from_timeline_item(
        seq,
        &AcpTimelineItem::Permission {
            id: format!("p-{seq}"),
            request_id: "perm-1".into(),
            title: "Run tests".into(),
            tool_kind: Some("execute".into()),
            raw_input_summary: Some("cargo test".into()),
            options: Vec::new(),
            resolution: Some(AcpPermissionDecision::AllowOnce),
            ts: 1_000 + seq as i64,
        },
    ));
    seq += 1;

    entries.push(AcpTimelineEntry::from_timeline_item(
        seq,
        &AcpTimelineItem::Error {
            id: format!("e-{seq}"),
            summary: "Command failed".into(),
            hint: String::new(),
            detail: format!("ERR_START_{}_ERR_END", "报错".repeat(5_000)),
            ts: 1_000 + seq as i64,
        },
    ));
    seq += 1;

    // 30 oversized tool rows (~200 KB detail each, mix of ASCII and Chinese UTF-8)
    let mut detail_tool_seqs = Vec::new();
    for i in 0..30u64 {
        let detail = if i % 2 == 0 {
            format!("ASCII_HEAD_{i}_{}_ASCII_TAIL_{i}", "A".repeat(200_000))
        } else {
            format!(
                "中文开头_{i}_{}_中文结尾_{i}",
                "工具输出中文测试内容".repeat(7_000)
            )
        };
        entries.push(AcpTimelineEntry {
            id: format!("tc-{seq}"),
            seq,
            kind: AcpTimelineMessageKind::Tool,
            text: None,
            tool_call_id: Some(format!("call-detail-{i}")),
            title: Some(format!("Run command #{i}")),
            status: Some("completed".into()),
            tool_kind: Some("execute".into()),
            detail: Some(detail),
            raw_input: None,
            raw_output: None,
            locations: vec![format!("src/file_{i}.rs")],
            request_id: None,
            options: Vec::new(),
            decision: None,
            error_summary: None,
            prompt_id: None,
            source: None,
            attachments: Vec::new(),
            ts: 2_000 + seq as i64,
        });
        detail_tool_seqs.push((seq, i));
        seq += 1;
    }

    // 5 oversized tool rows whose bloat is in raw_output (real-world vector)
    for i in 0..5u64 {
        let huge_raw = json!({
            "stdout": format!("RAW_HEAD_{i}_{}_RAW_TAIL_{i}", "Z".repeat(200_000))
        });
        entries.push(AcpTimelineEntry {
            id: format!("tc-{seq}"),
            seq,
            kind: AcpTimelineMessageKind::Tool,
            text: None,
            tool_call_id: Some(format!("call-raw-{i}")),
            title: Some(format!("Read large output #{i}")),
            status: Some("completed".into()),
            tool_kind: Some("read".into()),
            detail: Some("short summary".into()),
            raw_input: Some(json!({ "path": "Cargo.lock" })),
            raw_output: Some(huge_raw),
            locations: Vec::new(),
            request_id: None,
            options: Vec::new(),
            decision: None,
            error_summary: None,
            prompt_id: None,
            source: None,
            attachments: Vec::new(),
            ts: 3_000 + seq as i64,
        });
        seq += 1;
    }

    // 2 oversized tool rows with artifact link metadata in raw_output
    let mut artifact_tool_seqs = Vec::new();
    for i in 0..2u64 {
        let raw_output = json!({
            "ok": true,
            "isError": false,
            "widgetId": format!("widget-demo-{i}"),
            "title": "Report Card",
            "content": "H".repeat(120_000)
        });
        entries.push(AcpTimelineEntry {
            id: format!("tc-{seq}"),
            seq,
            kind: AcpTimelineMessageKind::Tool,
            text: None,
            tool_call_id: Some(format!("call-artifact-{i}")),
            title: Some("canvas_deliver".into()),
            status: Some("completed".into()),
            tool_kind: Some("other".into()),
            detail: Some("delivered".into()),
            raw_input: None,
            raw_output: Some(raw_output),
            locations: Vec::new(),
            request_id: None,
            options: Vec::new(),
            decision: None,
            error_summary: None,
            prompt_id: None,
            source: None,
            attachments: Vec::new(),
            ts: 4_000 + seq as i64,
        });
        artifact_tool_seqs.push((seq, i));
        seq += 1;
    }

    // 3 normal small tool rows must stay untouched
    let mut small_tool_seqs = Vec::new();
    for i in 0..3u64 {
        entries.push(AcpTimelineEntry {
            id: format!("tc-{seq}"),
            seq,
            kind: AcpTimelineMessageKind::Tool,
            text: None,
            tool_call_id: Some(format!("call-small-{i}")),
            title: Some(format!("Small tool #{i}")),
            status: Some("completed".into()),
            tool_kind: Some("read".into()),
            detail: Some(format!("tiny detail #{i}")),
            raw_input: Some(json!({ "line": i })),
            raw_output: Some(json!({ "ok": true })),
            locations: Vec::new(),
            request_id: None,
            options: Vec::new(),
            decision: None,
            error_summary: None,
            prompt_id: None,
            source: None,
            attachments: Vec::new(),
            ts: 5_000 + seq as i64,
        });
        small_tool_seqs.push(seq);
        seq += 1;
    }

    store
        .upsert_acp_timeline_items_batch(session_id, &entries, 10_000)
        .expect("insert timeline entries");

    let before_rows = read_raw_item_jsons(&db_path, session_id);
    let before_stats = services
        .acp_session
        .get_storage_stats()
        .expect("stats before");
    assert_eq!(before_stats.tool_item_count, 40);
    assert_eq!(before_stats.oversized_tool_item_count, 37);
    assert!(before_stats.estimated_reclaimable_bytes > 0);
    assert_eq!(
        before_stats.total_bytes,
        before_stats.db_bytes + before_stats.wal_bytes
    );

    let result = services
        .acp_session
        .compact_tool_history()
        .expect("compact tool history");
    assert_eq!(result.trimmed_tool_items, 37);
    assert!(
        result.after_bytes < result.before_bytes,
        "expected DB size to shrink: before={}, after={}",
        result.before_bytes,
        result.after_bytes
    );
    assert_eq!(
        result.reclaimed_bytes,
        result.before_bytes - result.after_bytes
    );

    let after_rows = read_raw_item_jsons(&db_path, session_id);
    assert_eq!(after_rows.len(), before_rows.len());

    // Non-tool rows and small tool rows must be byte-for-byte unchanged.
    for (s, (kind, raw_before)) in &before_rows {
        let (kind_after, raw_after) = after_rows.get(s).expect("row still exists");
        assert_eq!(kind, kind_after);
        if kind != "tool" || small_tool_seqs.contains(s) {
            assert_eq!(
                raw_before, raw_after,
                "row seq={s} kind={kind} must remain byte-for-byte identical"
            );
        }
    }

    // Verify all tool entries keep count, title, status, toolCallId, and bounded detail/raw payloads.
    let persisted = store
        .list_acp_timeline_entries(session_id)
        .expect("list after compact");
    let tool_entries: Vec<&AcpTimelineEntry> = persisted
        .iter()
        .filter(|e| e.kind == AcpTimelineMessageKind::Tool)
        .collect();
    assert_eq!(tool_entries.len(), 40);
    for entry in &tool_entries {
        if let Some(d) = entry.detail.as_deref() {
            assert!(
                d.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES,
                "tool detail seq={} exceeded 16KB: {} bytes",
                entry.seq,
                d.len()
            );
        }
        if let Some(ref ri) = entry.raw_input {
            let len = serde_json::to_string(ri).expect("ser raw_input").len();
            assert!(len <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
        }
        if let Some(ref ro) = entry.raw_output {
            let len = serde_json::to_string(ro).expect("ser raw_output").len();
            assert!(len <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
        }
    }

    for (s, i) in detail_tool_seqs {
        let entry = persisted.iter().find(|e| e.seq == s).expect("detail tool");
        assert_eq!(
            entry.title.as_deref(),
            Some(format!("Run command #{i}")).as_deref()
        );
        assert_eq!(entry.status.as_deref(), Some("completed"));
        assert_eq!(
            entry.tool_call_id.as_deref(),
            Some(format!("call-detail-{i}")).as_deref()
        );
        let d = entry.detail.as_deref().expect("detail");
        assert!(d.contains("已省略中间"));
        if i % 2 == 0 {
            assert!(d.starts_with(&format!("ASCII_HEAD_{i}_")));
            assert!(d.ends_with(&format!("_ASCII_TAIL_{i}")));
        } else {
            assert!(d.starts_with(&format!("中文开头_{i}_")));
            assert!(d.ends_with(&format!("_中文结尾_{i}")));
        }
    }

    for (s, i) in artifact_tool_seqs {
        let entry = persisted
            .iter()
            .find(|e| e.seq == s)
            .expect("artifact tool");
        let ro = entry.raw_output.as_ref().expect("artifact raw_output");
        assert_eq!(ro["widgetId"], format!("widget-demo-{i}"));
        assert_eq!(ro["isError"], false);
        assert!(ro.get("content").is_none());
    }

    let after_stats = services
        .acp_session
        .get_storage_stats()
        .expect("stats after");
    assert_eq!(after_stats.tool_item_count, 40);
    assert_eq!(after_stats.oversized_tool_item_count, 0);
    assert_eq!(after_stats.estimated_reclaimable_bytes, 0);

    // Second compaction is a safe no-op for rows.
    let second = services
        .acp_session
        .compact_tool_history()
        .expect("second compact");
    assert_eq!(second.trimmed_tool_items, 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn live_store_bounds_tool_writes_and_sync_without_truncating_user_or_assistant() {
    let dir = create_temp_dir("pulse-hub-live-tool-cap");
    let db_path = dir.join("pulse-hub.sqlite");
    let (store, _bus) = file_bus(&db_path);
    let session_id = "acp-live-cap";
    seed_session(&store, session_id);

    let live = AcpLiveStore::new(store.clone());
    let huge_detail = format!("LIVE_HEAD_{}_LIVE_TAIL", "日志".repeat(12_000));
    let huge_raw_out = json!({ "stdout": format!("OUT_{}_END", "B".repeat(40_000)) });
    live.record_tool_call(
        session_id,
        AcpToolCallDelta {
            tool_call_id: Some("tc-live".into()),
            title: "Run tests".into(),
            title_explicit: true,
            status: "running".into(),
            tool_kind: Some("execute".into()),
            detail: Some(huge_detail.clone()),
            raw_input: Some(json!({ "cmd": "cargo test" })),
            raw_output: Some(huge_raw_out),
            locations: Vec::new(),
        },
        1_000,
    );

    let raw_rows = read_raw_item_jsons(&db_path, session_id);
    assert_eq!(raw_rows.len(), 1);
    let (_kind, raw_json) = raw_rows.get(&1).expect("raw row 1");
    assert!(
        raw_json.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES,
        "live tool item_json exceeded 16KB total cap: {} bytes",
        raw_json.len()
    );

    let entries = store
        .list_acp_timeline_entries(session_id)
        .expect("read live entry");
    assert_eq!(entries.len(), 1);
    let d = entries[0].detail.as_deref().expect("detail");
    assert!(d.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
    assert!(d.starts_with("LIVE_HEAD_"));
    assert!(d.ends_with("_LIVE_TAIL"));
    if let Some(ro) = entries[0].raw_output.as_ref() {
        let ro_len = serde_json::to_string(ro).expect("ser").len();
        assert!(ro_len <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
    }

    let huge_user = format!("USER_{}_END", "u".repeat(30_000));
    let huge_assistant = format!("ASST_{}_END", "a".repeat(30_000));
    live.sync_timeline_items(
        session_id,
        &[
            AcpTimelineItem::User {
                id: "u-1".into(),
                text: huge_user.clone(),
                attachments: Vec::new(),
                ts: 1_100,
            },
            AcpTimelineItem::Tool {
                id: "tc-sync".into(),
                tool_call_id: Some("call-sync".into()),
                title: "Build".into(),
                status: "completed".into(),
                tool_kind: Some("execute".into()),
                detail: Some(huge_detail),
                ts: 1_200,
            },
            AcpTimelineItem::Assistant {
                id: "a-1".into(),
                text: huge_assistant.clone(),
                ts: 1_300,
            },
        ],
        1_400,
    )
    .expect("sync timeline");

    let synced = store
        .list_acp_timeline_entries(session_id)
        .expect("read synced");
    assert_eq!(synced.len(), 3);
    assert_eq!(synced[0].text.as_deref(), Some(huge_user.as_str()));
    let sync_detail = synced[1].detail.as_deref().expect("sync tool detail");
    assert!(sync_detail.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
    assert!(sync_detail.starts_with("LIVE_HEAD_"));
    assert!(sync_detail.ends_with("_LIVE_TAIL"));
    assert_eq!(synced[2].text.as_deref(), Some(huge_assistant.as_str()));

    let _ = std::fs::remove_dir_all(&dir);
}

fn seed_session_with_archive_flag(
    store: &hub_store::StateStore,
    session_id: &str,
    archived: bool,
    archived_at: Option<i64>,
    ts: i64,
) {
    let rec = AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: "default".into(),
        title: format!("Session {session_id}"),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived,
        x: 0.0,
        y: 0.0,
        w: 360,
        h: 440,
        visible: true,
        z_index: 1,
        pinned: false,
        status: Default::default(),
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: Default::default(),
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at,
        created_at: ts,
        updated_at: ts,
    };
    rec.validate().expect("valid session record");
    store.upsert_acp_session(&rec).expect("upsert session");
}

#[test]
fn live_store_caps_double_written_read_file_and_preserves_artifact_links() {
    let dir = create_temp_dir("pulse-hub-issue-492-cap");
    let db_path = dir.join("pulse-hub.sqlite");
    let (store, _bus) = file_bus(&db_path);
    let session_id = "acp-492-cap";
    seed_session(&store, session_id);
    let live = AcpLiveStore::new(store.clone());

    // 1. read_file with 50 KB detail + 50 KB identical raw_output + 20 KB raw_input.
    let shared_body = format!("FILE_HEAD_{}_FILE_TAIL", "L".repeat(50_000));
    let raw_out_obj = json!({ "content": shared_body.clone() });
    let raw_in_obj = json!({
        "path": "src/large.rs",
        "context": "I".repeat(20_000),
    });
    live.record_tool_call(
        session_id,
        AcpToolCallDelta {
            tool_call_id: Some("tc-read-50k".into()),
            title: "read_file".into(),
            title_explicit: true,
            status: "completed".into(),
            tool_kind: Some("read".into()),
            detail: Some(shared_body.clone()),
            raw_input: Some(raw_in_obj),
            raw_output: Some(raw_out_obj),
            locations: vec!["src/large.rs".into()],
        },
        10_000,
    );

    // 2. canvas_deliver with 50 KB detail + 50 KB raw_output containing artifactId/widgetId + 20 KB raw_input.
    let huge_deliver_text = format!("DELIVER_HEAD_{}_DELIVER_TAIL", "D".repeat(50_000));
    live.record_tool_call(
        session_id,
        AcpToolCallDelta {
            tool_call_id: Some("tc-deliver-50k".into()),
            title: "canvas_deliver".into(),
            title_explicit: true,
            status: "completed".into(),
            tool_kind: Some("other".into()),
            detail: Some(huge_deliver_text),
            raw_input: Some(json!({
                "artifactId": "report-492",
                "title": "Issue 492 Report",
                "kind": "markdown",
                "content": "M".repeat(20_000),
            })),
            raw_output: Some(json!({
                "ok": true,
                "isError": false,
                "widgetId": "artifact-report-492",
                "artifactId": "report-492",
                "canvasId": "default",
                "title": "Issue 492 Report",
                "kind": "markdown",
                "version": 2,
                "content": shared_body.clone(),
            })),
            locations: Vec::new(),
        },
        10_100,
    );

    // 3. Moderate double-write (~6 KB detail + ~6 KB identical raw_output = ~12 KB) should dedup raw_output.
    let moderate_body = format!("MOD_HEAD_{}_MOD_TAIL", "X".repeat(6_000));
    live.record_tool_call(
        session_id,
        AcpToolCallDelta {
            tool_call_id: Some("tc-read-6k".into()),
            title: "read_file".into(),
            title_explicit: true,
            status: "completed".into(),
            tool_kind: Some("read".into()),
            detail: Some(moderate_body.clone()),
            raw_input: Some(json!({ "path": "src/mid.rs" })),
            raw_output: Some(json!({ "content": moderate_body })),
            locations: Vec::new(),
        },
        10_200,
    );

    let raw_rows = read_raw_item_jsons(&db_path, session_id);
    assert_eq!(raw_rows.len(), 3);
    for (seq, (_kind, raw_json)) in &raw_rows {
        assert!(
            raw_json.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES,
            "seq={seq} item_json exceeded 16,384 bytes: {} bytes",
            raw_json.len()
        );
    }

    let entries = store
        .list_acp_timeline_entries(session_id)
        .expect("list capped entries");

    // read_file 50KB: raw_output deduplicated away, detail keeps head+tail, total <= 16,384.
    let read_50k = entries.iter().find(|e| e.seq == 1).expect("read 50k");
    assert_eq!(read_50k.tool_call_id.as_deref(), Some("tc-read-50k"));
    assert_eq!(read_50k.raw_output, None);
    let read_detail = read_50k.detail.as_deref().expect("detail");
    assert!(read_detail.starts_with("FILE_HEAD_"));
    assert!(read_detail.ends_with("_FILE_TAIL"));
    assert!(read_detail.contains("已省略中间"));

    // canvas_deliver 50KB: artifactId/widgetId preserved in both raw_input/raw_output while content stripped.
    let deliver_50k = entries.iter().find(|e| e.seq == 2).expect("deliver 50k");
    let d_ro = deliver_50k
        .raw_output
        .as_ref()
        .expect("artifact raw_output preserved");
    assert_eq!(d_ro["widgetId"], "artifact-report-492");
    assert_eq!(d_ro["artifactId"], "report-492");
    assert_eq!(d_ro["canvasId"], "default");
    assert_eq!(d_ro["isError"], false);
    assert!(d_ro.get("content").is_none());
    let d_ri = deliver_50k
        .raw_input
        .as_ref()
        .expect("artifact raw_input preserved");
    assert_eq!(d_ri["artifactId"], "report-492");
    assert!(d_ri.get("content").is_none());

    // Moderate 6KB double-write: redundant raw_output dropped immediately, small raw_input preserved.
    let read_6k = entries.iter().find(|e| e.seq == 3).expect("read 6k");
    assert_eq!(read_6k.raw_output, None);
    assert_eq!(read_6k.raw_input, Some(json!({ "path": "src/mid.rs" })));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn deep_archived_compact_trims_archived_and_old_tools_while_preserving_dialogs_and_active_sessions()
{
    let dir = create_temp_dir("pulse-hub-issue-492-deep");
    let db_path = dir.join("pulse-hub.sqlite");
    let (store, bus) = file_bus(&db_path);
    let services = test_services(&store, &bus, &dir.join("exports"), "tok-deep-492");

    let now_ms = EventBus::now_ms();
    let ms_per_day = 86_400_000i64;
    let recent_ts = now_ms - 60_000;
    let old_ts = now_ms - 10 * ms_per_day;

    let archived_sid = "acp-archived";
    let old_sid = "acp-old";
    let active_sid = "acp-active";
    seed_session_with_archive_flag(&store, archived_sid, true, Some(recent_ts), recent_ts);
    seed_session_with_archive_flag(&store, old_sid, false, None, old_ts);
    seed_session_with_archive_flag(&store, active_sid, false, None, recent_ts);

    let make_dialog_and_tools = |prefix: &str, ts_base: i64, tool_count: u64| {
        let mut entries = Vec::new();
        let mut seq = 1u64;
        entries.push(AcpTimelineEntry::from_timeline_item(
            seq,
            &AcpTimelineItem::User {
                id: format!("{prefix}-u-{seq}"),
                text: format!("USER_{prefix}_{}", "对话内容".repeat(400)),
                attachments: Vec::new(),
                ts: ts_base,
            },
        ));
        seq += 1;
        entries.push(AcpTimelineEntry::from_timeline_item(
            seq,
            &AcpTimelineItem::Thought {
                id: format!("{prefix}-th-{seq}"),
                text: format!("THOUGHT_{prefix}_{}", "推理过程".repeat(400)),
                ts: ts_base + 1,
            },
        ));
        seq += 1;
        entries.push(AcpTimelineEntry::from_timeline_item(
            seq,
            &AcpTimelineItem::Assistant {
                id: format!("{prefix}-a-{seq}"),
                text: format!("ASST_{prefix}_{}", "回答正文".repeat(400)),
                ts: ts_base + 2,
            },
        ));
        seq += 1;

        for i in 0..tool_count {
            let detail = format!("DETAIL_{prefix}_{i}_{}_END", "R".repeat(8_000));
            let is_artifact = i == 0;
            entries.push(AcpTimelineEntry {
                id: format!("{prefix}-tc-{seq}"),
                seq,
                kind: AcpTimelineMessageKind::Tool,
                text: None,
                tool_call_id: Some(format!("call-{prefix}-{i}")),
                title: Some(if is_artifact {
                    "canvas_deliver".into()
                } else {
                    format!("run_command #{i}")
                }),
                status: Some("completed".into()),
                tool_kind: Some("execute".into()),
                detail: Some(detail),
                raw_input: Some(if is_artifact {
                    json!({
                        "artifactId": format!("art-{prefix}"),
                        "title": format!("Artifact {prefix}"),
                        "kind": "markdown",
                        "content": "P".repeat(2_000),
                    })
                } else {
                    json!({ "cmd": format!("echo {i}"), "extra": "K".repeat(1_500) })
                }),
                raw_output: Some(if is_artifact {
                    json!({
                        "ok": true,
                        "isError": false,
                        "widgetId": format!("artifact-art-{prefix}"),
                        "artifactId": format!("art-{prefix}"),
                        "canvasId": "default",
                        "title": format!("Artifact {prefix}"),
                        "content": "Q".repeat(2_000),
                    })
                } else {
                    json!({ "stdout": "S".repeat(2_000) })
                }),
                locations: vec![format!("src/{prefix}_{i}.rs")],
                request_id: None,
                options: Vec::new(),
                decision: None,
                error_summary: None,
                prompt_id: None,
                source: None,
                attachments: Vec::new(),
                ts: ts_base + 10 + i as i64,
            });
            seq += 1;
        }
        entries
    };

    let archived_entries = make_dialog_and_tools("arch", recent_ts, 40);
    let old_entries = make_dialog_and_tools("old", old_ts, 40);
    let active_entries = make_dialog_and_tools("active", recent_ts, 5);

    store
        .upsert_acp_timeline_items_batch(archived_sid, &archived_entries, recent_ts + 100)
        .expect("insert archived");
    store
        .upsert_acp_timeline_items_batch(old_sid, &old_entries, old_ts + 100)
        .expect("insert old");
    store
        .upsert_acp_timeline_items_batch(active_sid, &active_entries, recent_ts + 100)
        .expect("insert active");

    let before_archived = read_raw_item_jsons(&db_path, archived_sid);
    let before_old = read_raw_item_jsons(&db_path, old_sid);
    let before_active = read_raw_item_jsons(&db_path, active_sid);

    let before_stats = services
        .acp_session
        .get_storage_stats()
        .expect("stats before");
    assert_eq!(before_stats.tool_item_count, 85);
    assert_eq!(
        before_stats.archive_older_than_days,
        DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS
    );
    assert_eq!(before_stats.deep_compact_tool_item_count, 80);
    assert!(before_stats.deep_estimated_reclaimable_bytes > 500_000);
    assert!(
        before_stats.deep_estimated_reclaimable_bytes > before_stats.estimated_reclaimable_bytes
    );

    let result = services
        .acp_session
        .compact_tool_history_with_options(StorageCompactOptionsDto {
            mode: StorageCompactMode::DeepArchived,
            archive_older_than_days: Some(DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS),
        })
        .expect("deep compact");
    assert_eq!(result.mode, StorageCompactMode::DeepArchived);
    assert_eq!(result.trimmed_tool_items, 80);
    assert!(
        result.after_bytes < result.before_bytes,
        "expected deep compact to shrink DB: before={}, after={}",
        result.before_bytes,
        result.after_bytes
    );

    let after_archived = read_raw_item_jsons(&db_path, archived_sid);
    let after_old = read_raw_item_jsons(&db_path, old_sid);
    let after_active = read_raw_item_jsons(&db_path, active_sid);

    // Every user/assistant/thought row across all sessions must be byte-for-byte unchanged.
    for (before, after, label) in [
        (&before_archived, &after_archived, "archived"),
        (&before_old, &after_old, "old"),
        (&before_active, &after_active, "active"),
    ] {
        for (seq, (kind, raw_before)) in before {
            let (kind_after, raw_after) = after.get(seq).expect("row preserved");
            assert_eq!(kind, kind_after);
            if kind != "tool" {
                assert_eq!(
                    raw_before, raw_after,
                    "{label} seq={seq} kind={kind} must stay byte-for-byte identical"
                );
            }
        }
    }

    // Recent active session's moderate tool rows must stay completely untouched.
    assert_eq!(after_active, before_active);

    // Archived and old tool rows: detail <= 1 KB, title/status/toolCallId preserved, artifact links preserved, non-artifact raw payloads stripped.
    for (sid, prefix) in [(archived_sid, "arch"), (old_sid, "old")] {
        let persisted = store.list_acp_timeline_entries(sid).expect("list after");
        let tools: Vec<&AcpTimelineEntry> = persisted
            .iter()
            .filter(|e| e.kind == AcpTimelineMessageKind::Tool)
            .collect();
        assert_eq!(tools.len(), 40);
        for (idx, entry) in tools.iter().enumerate() {
            let d = entry.detail.as_deref().expect("detail");
            assert!(
                d.len() <= DEFAULT_TOOL_DEEP_COMPACT_DETAIL_MAX_BYTES,
                "{prefix} tool {idx} detail exceeded 1KB: {} bytes",
                d.len()
            );
            assert_eq!(entry.status.as_deref(), Some("completed"));
            assert_eq!(
                entry.tool_call_id.as_deref(),
                Some(format!("call-{prefix}-{idx}")).as_deref()
            );
            if idx == 0 {
                assert_eq!(entry.title.as_deref(), Some("canvas_deliver"));
                let ro = entry.raw_output.as_ref().expect("artifact raw_output kept");
                assert_eq!(ro["artifactId"], format!("art-{prefix}"));
                assert_eq!(ro["widgetId"], format!("artifact-art-{prefix}"));
                assert!(ro.get("content").is_none());
                let ri = entry.raw_input.as_ref().expect("artifact raw_input kept");
                assert_eq!(ri["artifactId"], format!("art-{prefix}"));
                assert!(ri.get("content").is_none());
            } else {
                assert_eq!(
                    entry.title.as_deref(),
                    Some(format!("run_command #{idx}")).as_deref()
                );
                assert_eq!(entry.raw_input, None);
                assert_eq!(entry.raw_output, None);
            }
        }
    }

    let after_stats = services
        .acp_session
        .get_storage_stats()
        .expect("stats after");
    assert_eq!(after_stats.oversized_tool_item_count, 0);
    assert_eq!(after_stats.estimated_reclaimable_bytes, 0);
    assert_eq!(after_stats.deep_compact_tool_item_count, 0);
    assert_eq!(after_stats.deep_estimated_reclaimable_bytes, 0);

    // Second deep compact is idempotent.
    let second = services
        .acp_session
        .compact_tool_history_with_options(StorageCompactOptionsDto {
            mode: StorageCompactMode::DeepArchived,
            archive_older_than_days: Some(DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS),
        })
        .expect("second deep compact");
    assert_eq!(second.trimmed_tool_items, 0);

    let _ = std::fs::remove_dir_all(&dir);
}
