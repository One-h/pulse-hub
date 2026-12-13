mod common;

use agent_workspace::*;
use common::test_mcp_server_with_store;
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    AcpPermissionMode, AcpPermissionOption, AcpSessionCardRecord, AcpSessionStatus,
    AcpTimelineEntry, AcpTimelineMessageKind, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

fn make_temp_dir(tag: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("pulse-hub-proto-193-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_session_record(session_id: &str, cwd: &str) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        title: format!("Worker {session_id}"),
        engine: "claude".to_string(),
        command: None,
        args: Vec::new(),
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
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
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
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
    }
}

async fn call_tool(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> Value {
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(id)),
            method: "tools/call".into(),
            params: json!({
                "name": name,
                "arguments": arguments,
            }),
        })
        .await;
    assert!(resp.error.is_none(), "MCP error: {:?}", resp.error);
    let result = resp.result.expect("MCP result");
    if let Some(sc) = result.get("structuredContent") {
        return sc.clone();
    }
    let text = result["content"][0]["text"]
        .as_str()
        .expect("MCP content[0].text");
    serde_json::from_str(text).expect("parse MCP tool JSON")
}

fn write_mock_acp_script(dir: &std::path::Path) -> std::path::PathBuf {
    let script_path = dir.join("mock_acp_incremental.py");
    let script = r#"#!/usr/bin/env python3
import json, sys

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

turn = 0
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    req_id = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}}})
    elif method in ("session/new", "session/load"):
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": "remote-inc-1"}})
    elif method == "session/prompt":
        turn += 1
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "remote-inc-1",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": f"tc-{turn}",
                "title": f"Inspect #{turn}",
                "kind": "read",
                "status": "in_progress"
            }
        }})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "remote-inc-1",
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": f"tc-{turn}",
                "status": "completed",
                "rawOutput": {"ok": True}
            }
        }})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "remote-inc-1",
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": f"Reply chunk 1 for turn {turn}. "}
            }
        }})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "remote-inc-1",
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": f"Reply chunk 2 for turn {turn}."}
            }
        }})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
"#;
    std::fs::write(&script_path, script).expect("write mock script");
    script_path
}

#[tokio::test]
async fn pool_turns_persist_incrementally_without_rewriting_timeline_json() {
    let dir = make_temp_dir("pool-turns");
    let db_path = dir.join("state.sqlite");
    let script_path = write_mock_acp_script(&dir);

    let store = StateStore::open_file(&db_path).expect("open file store");
    let bus = EventBus::new(
        store.clone(),
        NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy"),
    );
    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:1/mcp".into(),
        "tok".into(),
    );
    pool.set_engine_command_override(
        "claude",
        "python3",
        vec!["-u".into(), script_path.to_string_lossy().to_string()],
    );

    let rec = make_session_record("acp-inc-turn", dir.to_str().expect("dir str"));
    store.upsert_acp_session(&rec).expect("upsert session");
    pool.hydrate_from_store().await;

    pool.prompt_session("acp-inc-turn", "Turn one request")
        .await
        .expect("turn 1");
    pool.prompt_session("acp-inc-turn", "Turn two request")
        .await
        .expect("turn 2");
    pool.disconnect_session("acp-inc-turn")
        .await
        .expect("disconnect");

    // Verify raw SQLite: timeline_json stayed '[]', while acp_timeline_items holds all 6 incremental entries
    let timeline_json = store
        .get_acp_session_raw_timeline_json("acp-inc-turn")
        .expect("raw timeline_json")
        .expect("row exists");
    assert_eq!(timeline_json, "[]");

    let item_count = store
        .count_acp_timeline_entries("acp-inc-turn")
        .expect("raw item count");
    // 2 turns * (user + tool + assistant) = 6
    assert_eq!(item_count, 6);

    let snap = pool
        .get_session_timeline("acp-inc-turn")
        .await
        .expect("snapshot");
    assert_eq!(snap.items.len(), 6);
    assert_eq!(snap.total_timeline_count, 6);
    assert!(!snap.has_more_history);
    assert_eq!(snap.oldest_timeline_seq, Some(1));

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mcp_read_list_and_pool_pagination_handle_large_timeline_and_cleanup() {
    let dir = make_temp_dir("large-mcp");
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let pool = mcp.acp_pool().clone();

    let sid = "acp-huge-1100";
    store
        .upsert_acp_session(&make_session_record(sid, dir.to_str().expect("dir str")))
        .expect("upsert");

    let mut entries: Vec<AcpTimelineEntry> = (1..=1_100)
        .map(|seq| {
            let kind = if seq % 2 == 1 {
                AcpTimelineMessageKind::User
            } else {
                AcpTimelineMessageKind::Assistant
            };
            AcpTimelineEntry {
                id: format!("m-{seq}"),
                seq,
                kind,
                text: Some(format!("Turn message #{seq}")),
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
                ts: 100_000 + seq as i64,
            }
        })
        .collect();
    // Place an unresolved permission far earlier at seq 10
    entries[9] = AcpTimelineEntry {
        id: "perm-10".into(),
        seq: 10,
        kind: AcpTimelineMessageKind::Permission,
        text: None,
        tool_call_id: Some("tc-10".into()),
        title: Some("Approve migration".into()),
        status: Some("pending".into()),
        tool_kind: Some("execute".into()),
        detail: None,
        raw_input: Some(json!({ "sql": "ALTER TABLE" })),
        raw_output: None,
        locations: Vec::new(),
        request_id: Some("req-10".into()),
        options: vec![AcpPermissionOption {
            option_id: "allow".into(),
            name: "Allow once".into(),
            kind: "allow_once".into(),
        }],
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: Vec::new(),
        ts: 100_010,
    };
    store
        .upsert_acp_timeline_items_batch(sid, &entries, 102_000)
        .expect("seed 1100");
    pool.hydrate_from_store().await;

    // 1. Pool snapshot returns bounded recent window + metadata
    let snap = pool.get_session_timeline(sid).await.expect("snap");
    assert_eq!(snap.items.len(), DEFAULT_ACP_TIMELINE_WINDOW_LIMIT);
    assert_eq!(snap.total_timeline_count, 1_100);
    assert!(snap.has_more_history);
    assert_eq!(
        snap.oldest_timeline_seq,
        Some((1_100 - DEFAULT_ACP_TIMELINE_WINDOW_LIMIT + 1) as u64)
    );

    // 2. Pool page query fetches older window via beforeSeq
    let earlier = pool
        .get_session_timeline_page(sid, snap.oldest_timeline_seq, Some(50))
        .await
        .expect("earlier page");
    assert_eq!(earlier.entries.len(), 50);
    assert!(earlier.has_more);
    assert_eq!(earlier.oldest_seq, Some(971));
    assert_eq!(earlier.newest_seq, Some(1_020));

    // 3. MCP acp_read returns only requested window + indexed pending permission from seq 10
    let read_val = call_tool(
        &mcp,
        1,
        "acp_read",
        json!({ "sessionId": sid, "limit": 25 }),
    )
    .await;
    assert_eq!(read_val["totalMessages"], 1_100);
    assert_eq!(read_val["truncated"], true);
    let msgs = read_val["messages"].as_array().expect("messages array");
    assert_eq!(msgs.len(), 25);
    assert_eq!(msgs[0]["seq"], 1_076);
    assert_eq!(msgs[24]["seq"], 1_100);
    let pending = read_val["pendingPermissions"]
        .as_array()
        .expect("pendingPermissions");
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0]["requestId"], "req-10");

    // 4. MCP acp_read with beforeSeq paginates earlier
    let older_read = call_tool(
        &mcp,
        2,
        "acp_read",
        json!({ "sessionId": sid, "limit": 25, "beforeSeq": 1_076 }),
    )
    .await;
    let older_msgs = older_read["messages"].as_array().expect("older messages");
    assert_eq!(older_msgs.len(), 25);
    assert_eq!(older_msgs[0]["seq"], 1_051);
    assert_eq!(older_msgs[24]["seq"], 1_075);

    // 5. MCP acp_list uses indexed summary without full deserialization
    let list_val = call_tool(&mcp, 3, "acp_list", json!({})).await;
    let sessions = list_val["sessions"].as_array().expect("sessions");
    let summary = sessions
        .iter()
        .find(|s| s["sessionId"] == sid)
        .expect("find session");
    assert_eq!(summary["messageCount"], 1_100);
    assert_eq!(summary["lastUserPrompt"], "Turn message #1099");
    assert_eq!(summary["lastAssistantSummary"], "Turn message #1100");

    // 6. Archive & restore preserve all 1,100 rows
    pool.archive_session(sid, None)
        .await
        .expect("archive")
        .expect("archived");
    assert_eq!(store.count_acp_timeline_entries(sid).expect("count"), 1_100);
    pool.restore_session(sid, None)
        .await
        .expect("restore")
        .expect("restored");
    assert_eq!(store.count_acp_timeline_entries(sid).expect("count"), 1_100);

    // 7. Reset cascades and leaves 0 orphan rows
    pool.reset_session(sid).await.expect("reset");
    assert_eq!(store.count_acp_timeline_entries(sid).expect("count"), 0);

    // 8. Re-populate and MCP acp_delete cascades and leaves 0 orphan rows
    store
        .upsert_acp_timeline_items_batch(sid, &entries[..30], 110_000)
        .expect("reseed 30");
    assert_eq!(store.count_acp_timeline_entries(sid).expect("count"), 30);
    let del_val = call_tool(
        &mcp,
        4,
        "acp_delete",
        json!({ "sessionId": sid, "confirmed": true }),
    )
    .await;
    assert_eq!(del_val["deleted"], true);
    assert_eq!(store.count_acp_timeline_entries(sid).expect("count"), 0);

    let _ = std::fs::remove_dir_all(&dir);
}
