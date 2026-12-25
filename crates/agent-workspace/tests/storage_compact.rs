#[path = "common/mod.rs"]
mod common;

use agent_workspace::{AcpLiveStore, AcpToolCallDelta};
use common::{create_temp_dir, file_bus, test_services};
use hub_contracts::acp::{
    AcpPermissionDecision, AcpSessionCardRecord, AcpTimelineEntry, AcpTimelineItem,
    AcpTimelineMessageKind, DEFAULT_TOOL_DETAIL_MAX_BYTES,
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

    let entries = store
        .list_acp_timeline_entries(session_id)
        .expect("read live entry");
    assert_eq!(entries.len(), 1);
    let d = entries[0].detail.as_deref().expect("detail");
    assert!(d.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
    assert!(d.starts_with("LIVE_HEAD_"));
    assert!(d.ends_with("_LIVE_TAIL"));
    let ro_len = serde_json::to_string(entries[0].raw_output.as_ref().expect("raw_output"))
        .expect("ser")
        .len();
    assert!(ro_len <= DEFAULT_TOOL_DETAIL_MAX_BYTES);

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
