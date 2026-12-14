mod common;

use agent_workspace::*;
use common::{test_mcp_server, test_mcp_server_with_pool, test_mcp_server_with_store};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    AcpDispatchSource, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::DesktopSettings;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn make_temp_cwd(tag: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("pulse-hub-test-{tag}-{nanos}"));
    std::fs::create_dir_all(&dir).expect("create temp cwd");
    dir
}

fn make_session_record(
    session_id: &str,
    canvas_id: &str,
    title: &str,
    cwd: &str,
    status: AcpSessionStatus,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: title.to_string(),
        engine: "claude".to_string(),
        command: None,
        args: vec![],
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 380,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
        status,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1_000,
        updated_at: 1_000,
    }
}

async fn call_tool(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> JsonRpcResponse {
    mcp.handle_rpc(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(id)),
        method: "tools/call".into(),
        params: json!({
            "name": name,
            "arguments": arguments,
        }),
    })
    .await
}

fn drain_acp_updated_events(
    rx: &mut tokio::sync::broadcast::Receiver<hub_contracts::bus::BusEvent>,
) -> Vec<hub_contracts::bus::BusEvent> {
    let mut events = Vec::new();
    while let Ok(evt) = rx.try_recv() {
        if evt.topic == "hub.acp.updated" {
            events.push(evt);
        }
    }
    events
}

#[tokio::test]
async fn mcp_tools_list_exposes_acp_archive_and_acp_delete_schemas() {
    let (mcp, _bus) = test_mcp_server();

    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(list_resp.error.is_none());
    let tools = list_resp.result.expect("tools/list result")["tools"]
        .as_array()
        .expect("tools array")
        .clone();

    let by_name: std::collections::HashMap<&str, &Value> = tools
        .iter()
        .filter_map(|t| Some((t.get("name")?.as_str()?, t)))
        .collect();

    let archive = by_name
        .get("acp_archive")
        .expect("acp_archive must be registered");
    assert!(archive["description"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    let archive_req = archive["inputSchema"]["required"]
        .as_array()
        .expect("acp_archive required");
    assert_eq!(archive_req, &vec![json!("sessionId")]);
    assert_eq!(
        archive["inputSchema"]["properties"]["sessionId"]["type"],
        json!("string")
    );
    assert_eq!(
        archive["inputSchema"]["properties"]["force"]["type"],
        json!("boolean")
    );
    assert_eq!(
        archive["inputSchema"]["properties"]["force"]["default"],
        json!(false)
    );

    let delete = by_name
        .get("acp_delete")
        .expect("acp_delete must be registered");
    assert!(delete["description"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    let delete_req = delete["inputSchema"]["required"]
        .as_array()
        .expect("acp_delete required");
    assert!(delete_req.contains(&json!("sessionId")));
    assert!(delete_req.contains(&json!("confirmed")));
    assert_eq!(
        delete["inputSchema"]["properties"]["sessionId"]["type"],
        json!("string")
    );
    assert_eq!(
        delete["inputSchema"]["properties"]["confirmed"]["type"],
        json!("boolean")
    );
    assert_eq!(
        delete["inputSchema"]["properties"]["force"]["type"],
        json!("boolean")
    );
    assert_eq!(
        delete["inputSchema"]["properties"]["force"]["default"],
        json!(false)
    );

    let default_ctx = build_default_acp_context_prompt("default", Some("default"), "acp-test");
    assert!(
        default_ctx.lines().count() <= 3,
        "default ACP context prompt must stay <= 3 lines: {default_ctx}"
    );
    assert!(default_ctx.contains("acp_archive"));
    assert!(default_ctx.contains("acp_delete"));
}

#[tokio::test]
async fn mcp_acp_archive_archives_idle_session_is_idempotent_and_broadcasts_update() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let cwd = make_temp_cwd("acp-archive-idle");
    let cwd_str = cwd.to_string_lossy().to_string();

    let rec = make_session_record(
        "acp-done-1",
        DEFAULT_CANVAS_ID,
        "Completed Worker",
        &cwd_str,
        AcpSessionStatus::Done,
    );
    store.upsert_acp_session(&rec).expect("seed session");
    mcp.acp_pool()
        .acp_state()
        .register_session(AcpLiveSessionMeta {
            session_id: rec.session_id.clone(),
            canvas_id: rec.canvas_id.clone(),
            title: rec.title.clone(),
            engine: rec.engine.clone(),
            model: None,
            permission_mode: rec.permission_mode,
            auto_deliver_artifacts: rec.auto_deliver_artifacts,
            observer_paused: rec.observer_paused,
            cwd: rec.cwd.clone(),
            remote_session_id: None,
            status: AcpSessionStatus::Done,
            last_error: None,
            archived: false,
            visible: true,
            connected: false,
            is_drawer: false,
            created_at: rec.created_at,
            updated_at: rec.updated_at,
        });
    mcp.acp_pool()
        .acp_state()
        .append_user_prompt(&rec.session_id, "Summarize release diff", 2_000);
    mcp.acp_pool()
        .acp_state()
        .append_text_chunk(&rec.session_id, "Release diff verified.", 2_100);
    mcp.acp_pool().acp_state().flush_session(&rec.session_id);

    let mut bus_rx = bus.subscribe();

    // Archive via canonical name
    let resp = call_tool(&mcp, 1, "acp_archive", json!({ "sessionId": "acp-done-1" })).await;
    assert!(resp.error.is_none(), "archive failed: {:?}", resp.error);
    let body = &resp.result.expect("result")["structuredContent"];
    assert_eq!(body["ok"], json!(true));
    assert_eq!(body["sessionId"], json!("acp-done-1"));
    assert_eq!(body["canvasId"], json!(DEFAULT_CANVAS_ID));
    assert_eq!(body["archived"], json!(true));
    assert_eq!(body["alreadyArchived"], json!(false));

    // Verify hub.acp.updated broadcast
    let events = drain_acp_updated_events(&mut bus_rx);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source, "mcp:acp_archive");
    assert_eq!(events[0].payload["action"], json!("archived"));
    assert_eq!(events[0].payload["sessionId"], json!("acp-done-1"));
    assert_eq!(events[0].payload["canvasId"], json!(DEFAULT_CANVAS_ID));

    // SQLite record marked archived & hidden
    let stored = store
        .get_acp_session("acp-done-1")
        .expect("get stored")
        .expect("stored exists");
    assert!(stored.archived);
    assert!(stored.archived_at.is_some());
    assert!(!stored.visible);

    // Filtered out of acp_list(includeArchived: false), visible in includeArchived: true
    let list_active = call_tool(&mcp, 2, "acp_list", json!({ "includeArchived": false })).await;
    assert!(list_active.error.is_none());
    let active_sessions = list_active.result.expect("list")["structuredContent"]["sessions"]
        .as_array()
        .expect("sessions")
        .clone();
    assert!(
        !active_sessions
            .iter()
            .any(|s| s["sessionId"] == json!("acp-done-1")),
        "archived session must not appear when includeArchived=false"
    );

    let list_all = call_tool(&mcp, 3, "acp_list", json!({ "includeArchived": true })).await;
    assert!(list_all.error.is_none());
    let all_sessions = list_all.result.expect("list all")["structuredContent"]["sessions"]
        .as_array()
        .expect("sessions")
        .clone();
    let archived_item = all_sessions
        .iter()
        .find(|s| s["sessionId"] == json!("acp-done-1"))
        .expect("archived session must appear when includeArchived=true");
    assert_eq!(archived_item["archived"], json!(true));

    // History remains readable via acp_read
    let read_resp = call_tool(&mcp, 4, "acp_read", json!({ "sessionId": "acp-done-1" })).await;
    assert!(read_resp.error.is_none());
    let read_body = &read_resp.result.expect("read")["structuredContent"];
    assert_eq!(read_body["archived"], json!(true));
    assert_eq!(read_body["totalMessages"], json!(2));

    // Second archive call (also exercising dotted alias `acp.archive`) is idempotent without duplicate broadcast
    let second = call_tool(&mcp, 5, "acp.archive", json!({ "sessionId": "acp-done-1" })).await;
    assert!(
        second.error.is_none(),
        "idempotent archive failed: {:?}",
        second.error
    );
    let second_body = &second.result.expect("second")["structuredContent"];
    assert_eq!(second_body["ok"], json!(true));
    assert_eq!(second_body["sessionId"], json!("acp-done-1"));
    assert_eq!(second_body["canvasId"], json!(DEFAULT_CANVAS_ID));
    assert_eq!(second_body["archived"], json!(true));
    assert_eq!(second_body["alreadyArchived"], json!(true));
    assert!(
        drain_acp_updated_events(&mut bus_rx).is_empty(),
        "idempotent archive must not emit redundant hub.acp.updated"
    );

    // Unknown session returns clear error
    let missing = call_tool(
        &mcp,
        6,
        "acp_archive",
        json!({ "sessionId": "acp-missing" }),
    )
    .await;
    assert!(missing.error.is_some());
    assert!(missing
        .error
        .expect("err")
        .message
        .contains("unknown sessionId"));

    let _ = std::fs::remove_dir_all(&cwd);
}

#[tokio::test]
async fn mcp_acp_delete_enforces_confirmation_deletes_active_and_archived_and_is_idempotent_on_missing(
) {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let cwd = make_temp_cwd("acp-delete-basic");
    let cwd_str = cwd.to_string_lossy().to_string();

    let active_rec = make_session_record(
        "acp-del-active",
        DEFAULT_CANVAS_ID,
        "Active Idle Card",
        &cwd_str,
        AcpSessionStatus::Idle,
    );
    store.upsert_acp_session(&active_rec).expect("seed active");
    mcp.acp_pool()
        .acp_state()
        .append_user_prompt(&active_rec.session_id, "Hello", 1_500);
    mcp.acp_pool()
        .acp_state()
        .flush_session(&active_rec.session_id);

    let archived_rec = make_session_record(
        "acp-del-archived",
        DEFAULT_CANVAS_ID,
        "Archived Card",
        &cwd_str,
        AcpSessionStatus::Done,
    );
    store
        .upsert_acp_session(&archived_rec)
        .expect("seed archived");
    store
        .archive_acp_session("acp-del-archived", None, 2_000)
        .expect("archive");

    let mut bus_rx = bus.subscribe();

    // Missing confirmed -> ConfirmationRequired
    let missing_confirm = call_tool(
        &mcp,
        1,
        "acp_delete",
        json!({ "sessionId": "acp-del-active" }),
    )
    .await;
    assert!(missing_confirm.error.is_some());
    assert!(missing_confirm
        .error
        .expect("err")
        .message
        .contains("confirmation required"));

    // confirmed: false -> ConfirmationRequired
    let false_confirm = call_tool(
        &mcp,
        2,
        "acp_delete",
        json!({ "sessionId": "acp-del-active", "confirmed": false }),
    )
    .await;
    assert!(false_confirm.error.is_some());
    assert!(false_confirm
        .error
        .expect("err")
        .message
        .contains("confirmation required"));
    assert!(store
        .get_acp_session("acp-del-active")
        .expect("get")
        .is_some());

    // confirmed: true -> permanently deletes active card + timeline + live state and broadcasts hub.acp.updated
    let del_active = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({ "sessionId": "acp-del-active", "confirmed": true }),
    )
    .await;
    assert!(
        del_active.error.is_none(),
        "delete failed: {:?}",
        del_active.error
    );
    let body = &del_active.result.expect("result")["structuredContent"];
    assert_eq!(body["ok"], json!(true));
    assert_eq!(body["sessionId"], json!("acp-del-active"));
    assert_eq!(body["deleted"], json!(true));

    assert!(store
        .get_acp_session("acp-del-active")
        .expect("get")
        .is_none());
    assert!(store
        .list_acp_timeline_entries("acp-del-active")
        .expect("timeline")
        .is_empty());
    assert!(mcp
        .acp_pool()
        .acp_state()
        .get_live_session("acp-del-active")
        .is_none());

    let events = drain_acp_updated_events(&mut bus_rx);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source, "mcp:acp_delete");
    assert_eq!(events[0].payload["action"], json!("deleted"));
    assert_eq!(events[0].payload["sessionId"], json!("acp-del-active"));
    assert_eq!(events[0].payload["canvasId"], json!(DEFAULT_CANVAS_ID));

    // Deleting non-existent session aligns with widget_delete/rule_delete: { ok: true, sessionId, deleted: false }
    let del_missing = call_tool(
        &mcp,
        4,
        "acp_delete",
        json!({ "sessionId": "acp-del-active", "confirmed": true }),
    )
    .await;
    assert!(del_missing.error.is_none());
    let missing_body = &del_missing.result.expect("missing")["structuredContent"];
    assert_eq!(missing_body["ok"], json!(true));
    assert_eq!(missing_body["sessionId"], json!("acp-del-active"));
    assert_eq!(missing_body["deleted"], json!(false));
    assert!(
        drain_acp_updated_events(&mut bus_rx).is_empty(),
        "deleting non-existent session must not emit hub.acp.updated"
    );

    // Deleting an already-archived session (also testing dotted alias `acp.delete`) succeeds
    let del_archived = call_tool(
        &mcp,
        5,
        "acp.delete",
        json!({ "sessionId": "acp-del-archived", "confirmed": true }),
    )
    .await;
    assert!(del_archived.error.is_none());
    let arch_body = &del_archived.result.expect("arch")["structuredContent"];
    assert_eq!(arch_body["ok"], json!(true));
    assert_eq!(arch_body["sessionId"], json!("acp-del-archived"));
    assert_eq!(arch_body["deleted"], json!(true));
    assert!(store
        .get_acp_session("acp-del-archived")
        .expect("get")
        .is_none());

    let arch_events = drain_acp_updated_events(&mut bus_rx);
    assert_eq!(arch_events.len(), 1);
    assert_eq!(arch_events[0].payload["action"], json!("deleted"));
    assert_eq!(
        arch_events[0].payload["sessionId"],
        json!("acp-del-archived")
    );

    let _ = std::fs::remove_dir_all(&cwd);
}

#[tokio::test]
async fn mcp_acp_cleanup_rejects_builtin_acp_drawer() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let cwd = make_temp_cwd("acp-drawer-guard");
    let cwd_str = cwd.to_string_lossy().to_string();

    let mut drawer = make_session_record(
        ACP_DRAWER_SESSION_ID,
        DEFAULT_CANVAS_ID,
        "Drawer",
        &cwd_str,
        AcpSessionStatus::Idle,
    );
    drawer.visible = false;
    store.upsert_acp_session(&drawer).expect("seed drawer");

    let arch_default = call_tool(
        &mcp,
        1,
        "acp_archive",
        json!({ "sessionId": ACP_DRAWER_SESSION_ID }),
    )
    .await;
    assert!(arch_default.error.is_some());
    assert!(arch_default
        .error
        .expect("err")
        .message
        .contains("acp-drawer"));

    let arch_forced = call_tool(
        &mcp,
        2,
        "acp_archive",
        json!({ "sessionId": ACP_DRAWER_SESSION_ID, "force": true }),
    )
    .await;
    assert!(arch_forced.error.is_some());
    assert!(arch_forced
        .error
        .expect("err")
        .message
        .contains("acp-drawer"));

    let del_forced = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({ "sessionId": ACP_DRAWER_SESSION_ID, "confirmed": true, "force": true }),
    )
    .await;
    assert!(del_forced.error.is_some());
    assert!(del_forced
        .error
        .expect("err")
        .message
        .contains("acp-drawer"));

    let still_there = store
        .get_acp_session(ACP_DRAWER_SESSION_ID)
        .expect("get drawer")
        .expect("drawer must remain in SQLite");
    assert!(!still_there.archived);

    let _ = std::fs::remove_dir_all(&cwd);
}

#[tokio::test]
async fn mcp_acp_cleanup_guards_running_and_waiting_sessions_unless_forced() {
    let tmp_root = make_temp_cwd("acp-cleanup-active-guard");
    let cwd = tmp_root.to_string_lossy().to_string();

    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'mock-sess-guard' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    const promptBlocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
    const text = promptBlocks.map((b) => b.text || '').join('\n');
    if (text.includes('ASK_PERM')) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: {
          sessionId: 'mock-sess-guard',
          toolCall: { toolCallId: 'tc-1', title: 'Run shell check', kind: 'execute' },
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
          ]
        }
      }) + '\n');
    }
    // Hold indefinitely until cancelled or killed
  }
});
"#;

    let store = StateStore::open_in_memory().expect("store");
    store
        .save_desktop_settings(
            &DesktopSettings {
                max_concurrent_acp_sessions: 4,
                ..DesktopSettings::default()
            },
            100,
        )
        .expect("save settings");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let token = "e2e-cleanup-token".to_string();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        token.clone(),
    ));
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), mock_agent_js.into()]);
    let mcp =
        test_mcp_server_with_pool(&store, &bus, tmp_root.join("exports"), token, pool.clone());

    // 1. Spawn a RUNNING session
    let spawn_running = call_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "title": "Running Guard Session",
            "engine": "claude",
            "cwd": cwd,
            "initialPrompt": "HOLD forever"
        }),
    )
    .await;
    assert!(
        spawn_running.error.is_none(),
        "spawn running failed: {:?}",
        spawn_running.error
    );
    let running_sid = spawn_running.result.expect("spawn running")["structuredContent"]
        ["sessionId"]
        .as_str()
        .expect("running_sid")
        .to_string();

    // Wait until pool confirms Running status and subprocess is connected
    let mut connected_running = false;
    for _ in 0..80 {
        if let Some(info) = pool.session_status(&running_sid).await {
            if info.status == AcpSessionStatus::Running && info.connected {
                connected_running = true;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        connected_running,
        "running session should connect and enter Running"
    );

    // Default acp_archive & acp_delete reject Running session
    let arch_reject = call_tool(&mcp, 2, "acp_archive", json!({ "sessionId": running_sid })).await;
    assert!(arch_reject.error.is_some());
    let arch_err = arch_reject.error.expect("err").message;
    assert!(arch_err.contains("running"), "err: {arch_err}");
    assert!(arch_err.contains("acp_cancel"), "err: {arch_err}");
    assert!(arch_err.contains("force: true"), "err: {arch_err}");

    let del_reject = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({ "sessionId": running_sid, "confirmed": true }),
    )
    .await;
    assert!(del_reject.error.is_some());
    let del_err = del_reject.error.expect("err").message;
    assert!(del_err.contains("running"), "err: {del_err}");
    assert!(del_err.contains("force: true"), "err: {del_err}");

    // force: true archives cleanly without leaving Error status
    let mut bus_rx = bus.subscribe();
    let arch_forced = call_tool(
        &mcp,
        4,
        "acp_archive",
        json!({ "sessionId": running_sid, "force": true }),
    )
    .await;
    assert!(
        arch_forced.error.is_none(),
        "forced archive failed: {:?}",
        arch_forced.error
    );
    let arch_body = &arch_forced.result.expect("arch forced")["structuredContent"];
    assert_eq!(arch_body["archived"], json!(true));
    assert_eq!(arch_body["alreadyArchived"], json!(false));

    // Give any cancelled background turn task a brief beat to settle and ensure it doesn't corrupt archived state
    tokio::time::sleep(Duration::from_millis(120)).await;
    let stored_archived = store
        .get_acp_session(&running_sid)
        .expect("get")
        .expect("archived row");
    assert!(stored_archived.archived);
    assert!(!stored_archived.visible);
    assert_eq!(stored_archived.status, AcpSessionStatus::Idle);
    assert!(pool.session_status(&running_sid).await.is_none());

    let arch_events = drain_acp_updated_events(&mut bus_rx);
    assert!(arch_events
        .iter()
        .any(|e| e.payload["action"] == json!("archived")
            && e.payload["sessionId"] == json!(running_sid)));

    // 2. Spawn a WAITING session (permission prompt pending)
    let spawn_waiting = call_tool(
        &mcp,
        5,
        "acp_spawn",
        json!({
            "title": "Waiting Guard Session",
            "engine": "claude",
            "cwd": cwd,
            "permissionMode": "ask",
            "initialPrompt": "ASK_PERM now"
        }),
    )
    .await;
    assert!(
        spawn_waiting.error.is_none(),
        "spawn waiting failed: {:?}",
        spawn_waiting.error
    );
    let waiting_sid = spawn_waiting.result.expect("spawn waiting")["structuredContent"]
        ["sessionId"]
        .as_str()
        .expect("waiting_sid")
        .to_string();

    let mut entered_waiting = false;
    for _ in 0..100 {
        if let Some(info) = pool.session_status(&waiting_sid).await {
            if info.status == AcpSessionStatus::Waiting {
                entered_waiting = true;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        entered_waiting,
        "waiting session should enter Waiting status"
    );

    let arch_waiting_reject =
        call_tool(&mcp, 6, "acp_archive", json!({ "sessionId": waiting_sid })).await;
    assert!(arch_waiting_reject.error.is_some());
    assert!(arch_waiting_reject
        .error
        .expect("err")
        .message
        .contains("waiting"));

    let del_waiting_reject = call_tool(
        &mcp,
        7,
        "acp_delete",
        json!({ "sessionId": waiting_sid, "confirmed": true }),
    )
    .await;
    assert!(del_waiting_reject.error.is_some());
    assert!(del_waiting_reject
        .error
        .expect("err")
        .message
        .contains("waiting"));

    // force: true + confirmed: true destroys Waiting session cleanly
    let _ = drain_acp_updated_events(&mut bus_rx);
    let del_waiting_forced = call_tool(
        &mcp,
        8,
        "acp_delete",
        json!({ "sessionId": waiting_sid, "confirmed": true, "force": true }),
    )
    .await;
    assert!(
        del_waiting_forced.error.is_none(),
        "forced delete failed: {:?}",
        del_waiting_forced.error
    );
    let del_body = &del_waiting_forced.result.expect("del forced")["structuredContent"];
    assert_eq!(del_body["ok"], json!(true));
    assert_eq!(del_body["deleted"], json!(true));

    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(pool.session_status(&waiting_sid).await.is_none());
    assert!(mcp
        .acp_pool()
        .acp_state()
        .get_live_session(&waiting_sid)
        .is_none());
    assert!(store.get_acp_session(&waiting_sid).expect("get").is_none());

    let del_events = drain_acp_updated_events(&mut bus_rx);
    assert!(del_events
        .iter()
        .any(|e| e.payload["action"] == json!("deleted")
            && e.payload["sessionId"] == json!(waiting_sid)));

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&tmp_root);
}

#[tokio::test]
async fn mcp_acp_delete_parent_keeps_child_session_readable_in_list_and_read() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let cwd = make_temp_cwd("acp-parent-child-delete");
    let cwd_str = cwd.to_string_lossy().to_string();

    // Spawn parent card
    let parent_resp = call_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "title": "Coordinator Parent",
            "engine": "claude",
            "cwd": cwd_str
        }),
    )
    .await;
    assert!(parent_resp.error.is_none());
    let parent_id = parent_resp.result.expect("parent")["structuredContent"]["sessionId"]
        .as_str()
        .expect("parent_id")
        .to_string();

    // Spawn child card linked via parentSessionId
    let child_resp = call_tool(
        &mcp,
        2,
        "acp_spawn",
        json!({
            "title": "Worker Child",
            "engine": "claude",
            "cwd": cwd_str,
            "parentSessionId": parent_id
        }),
    )
    .await;
    assert!(child_resp.error.is_none());
    let child_id = child_resp.result.expect("child")["structuredContent"]["sessionId"]
        .as_str()
        .expect("child_id")
        .to_string();

    mcp.acp_pool().acp_state().append_user_prompt_with_source(
        &child_id,
        "Run verification task",
        Some("prompt-1"),
        Some(AcpDispatchSource {
            kind: "acp_spawn".into(),
            session_id: Some(parent_id.clone()),
            label: Some("Coordinator Parent".into()),
        }),
        3_000,
    );
    mcp.acp_pool()
        .acp_state()
        .append_text_chunk(&child_id, "All checks passed.", 3_100);
    mcp.acp_pool().acp_state().flush_session(&child_id);

    // Delete parent permanently
    let del_parent = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({ "sessionId": parent_id, "confirmed": true }),
    )
    .await;
    assert!(del_parent.error.is_none());
    assert_eq!(
        del_parent.result.expect("del")["structuredContent"]["deleted"],
        json!(true)
    );

    // Child remains listed and readable with preserved timeline and dispatch attribution
    let list_resp = call_tool(&mcp, 4, "acp_list", json!({})).await;
    assert!(list_resp.error.is_none());
    let sessions = list_resp.result.expect("list")["structuredContent"]["sessions"]
        .as_array()
        .expect("sessions")
        .clone();
    assert!(!sessions.iter().any(|s| s["sessionId"] == json!(parent_id)));
    let child_summary = sessions
        .iter()
        .find(|s| s["sessionId"] == json!(child_id))
        .expect("child must remain in acp_list");
    assert_eq!(child_summary["title"], json!("Worker Child"));
    assert_eq!(child_summary["messageCount"], json!(2));

    let read_resp = call_tool(&mcp, 5, "acp_read", json!({ "sessionId": child_id })).await;
    assert!(read_resp.error.is_none());
    let read_body = &read_resp.result.expect("read")["structuredContent"];
    assert_eq!(read_body["sessionId"], json!(child_id));
    assert_eq!(read_body["totalMessages"], json!(2));
    assert_eq!(
        read_body["messages"][0]["source"]["sessionId"],
        json!(parent_id)
    );
    assert_eq!(
        read_body["messages"][1]["text"],
        json!("All checks passed.")
    );

    // Stored child record retains parentSessionId cleanly without corruption
    let stored_child = store
        .get_acp_session(&child_id)
        .expect("get child")
        .expect("child record");
    assert_eq!(
        stored_child.parent_session_id.as_deref(),
        Some(parent_id.as_str())
    );

    let _ = std::fs::remove_dir_all(&cwd);
}
