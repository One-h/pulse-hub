use agent_workspace::{
    extract_session_title_from_value, sanitize_acp_session_title, AcpSessionConfigPatch,
    AcpSessionPool, AcpSessionSpec,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    derive_default_acp_title, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus,
    DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::ipc::AcpEvent;
use hub_store::StateStore;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;

fn test_bus() -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

fn make_session_record(
    session_id: &str,
    engine: &str,
    cwd: &str,
    title: String,
    command: Option<String>,
    args: Vec<String>,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        title,
        engine: engine.to_string(),
        command,
        args,
        cwd: cwd.to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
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
        created_at: 1000,
        updated_at: 1000,
    }
}

#[test]
fn sanitizes_and_extracts_acp_session_titles_cleanly() {
    assert_eq!(sanitize_acp_session_title("   \n\t  "), None);
    assert_eq!(
        sanitize_acp_session_title("  Fix\tACP\n\rcard   title \x07 "),
        Some("Fix ACP card title".to_string())
    );
    assert_eq!(
        extract_session_title_from_value(&json!({ "title": "  Refactor Auth\nMiddleware " })),
        Some("Refactor Auth Middleware".to_string())
    );
    assert_eq!(
        extract_session_title_from_value(&json!({
            "sessionInfo": { "title": "Investigate Memory Spike" }
        })),
        Some("Investigate Memory Spike".to_string())
    );
    assert_eq!(
        extract_session_title_from_value(&json!({
            "session_info": { "title": "  SQLite WAL Tuning  " }
        })),
        Some("SQLite WAL Tuning".to_string())
    );
    assert_eq!(
        extract_session_title_from_value(&json!({ "title": "   " })),
        None
    );
    assert_eq!(
        extract_session_title_from_value(&json!({ "title": null })),
        None
    );
}

#[tokio::test]
async fn syncs_protocol_session_info_update_and_session_new_titles_and_respects_manual_rename() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-acp-title-sync-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let cwd = dir.to_string_lossy().to_string();

    // Mock ACP agent:
    // - session/new returns sessionInfo.title when env INITIAL_TITLE is set
    // - session/prompt emits session_info_update with cleaned/multiline title from env UPDATE_TITLE
    let mock_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });

let promptCount = 0;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  const { id, method, params } = msg;
  if (method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
    }) + '\n');
  } else if (method === 'session/new') {
    const result = { sessionId: 'remote-title-1' };
    if (process.argv[2] && process.argv[2] !== '-') {
      result.sessionInfo = { title: process.argv[2] };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  } else if (method === 'session/load') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { sessionId: params.sessionId, title: 'Loaded Title From Protocol' }
    }) + '\n');
  } else if (method === 'session/prompt') {
    promptCount += 1;
    const titleArg = promptCount === 1 ? process.argv[3] : process.argv[4];
    if (titleArg && titleArg !== '-') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'remote-title-1',
          update: {
            sessionUpdate: 'session_info_update',
            title: titleArg
          }
        }
      }) + '\n');
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'remote-title-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Done.' }
        }
      }
    }) + '\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn' }
    }) + '\n');
  }
});
"#;
    let script_path = dir.join("mock_title_agent.js");
    std::fs::write(&script_path, mock_agent_js).expect("write mock script");

    let (store, bus) = test_bus();
    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:1/mcp".to_string(),
        "test-token".to_string(),
    );
    let mut acp_rx = pool.subscribe();
    let mut bus_rx = bus.subscribe();

    // Case 1: Default-titled session receives session_info_update -> persists to SQLite,
    // updates live AcpState, emits AcpEvent::TitleUpdated, and broadcasts hub.acp.updated.
    let default_title = derive_default_acp_title("claude", &cwd);
    let sid_auto = "acp-auto-title";
    let args_auto = vec![
        script_path.to_string_lossy().to_string(),
        "-".to_string(),
        "  Fix\nACP   Status Badges  ".to_string(),
        "Second Attempt After Manual Rename".to_string(),
    ];
    let rec_auto = make_session_record(
        sid_auto,
        "claude",
        &cwd,
        default_title.clone(),
        Some("node".to_string()),
        args_auto.clone(),
    );
    store.upsert_acp_session(&rec_auto).expect("seed auto row");
    pool.register_session(AcpSessionSpec {
        session_id: sid_auto.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        engine: "claude".to_string(),
        title: default_title,
        command: Some("node".to_string()),
        args: args_auto,
        cwd: cwd.clone(),
        ..AcpSessionSpec::default()
    })
    .await;

    pool.prompt_session(sid_auto, "Please inspect card styles")
        .await
        .expect("prompt 1");

    // Verify AcpEvent::TitleUpdated was emitted with single-line sanitized title
    let mut saw_title_event = false;
    let _ = timeout(Duration::from_secs(2), async {
        while let Ok(evt) = acp_rx.recv().await {
            if evt.session_id == sid_auto {
                if let AcpEvent::TitleUpdated { title } = evt.event {
                    assert_eq!(title, "Fix ACP Status Badges");
                    saw_title_event = true;
                    break;
                }
            }
        }
    })
    .await;
    assert!(
        saw_title_event,
        "expected AcpEvent::TitleUpdated for default-titled session"
    );

    // Verify hub.acp.updated broadcast carried the new title
    let mut saw_bus_title_update = false;
    while let Ok(bus_evt) = bus_rx.try_recv() {
        if bus_evt.topic == "hub.acp.updated"
            && bus_evt.payload.get("sessionId").and_then(|v| v.as_str()) == Some(sid_auto)
            && bus_evt.payload.get("title").and_then(|v| v.as_str())
                == Some("Fix ACP Status Badges")
        {
            saw_bus_title_update = true;
            break;
        }
    }
    assert!(
        saw_bus_title_update,
        "expected hub.acp.updated broadcast with synced protocol title"
    );

    // Verify SQLite persistence and live AcpState store
    let persisted = store
        .get_acp_session(sid_auto)
        .expect("read sqlite")
        .expect("row exists");
    assert_eq!(persisted.title, "Fix ACP Status Badges");
    let live = pool
        .acp_state()
        .get_live_session(sid_auto)
        .expect("live session exists");
    assert_eq!(live.title, "Fix ACP Status Badges");

    // Case 2: User manually renames via update_session_config -> subsequent session_info_update
    // MUST NOT overwrite the user's manual title.
    let renamed = pool
        .update_session_config(
            sid_auto,
            AcpSessionConfigPatch {
                title: Some("  My Custom Release Checklist  ".to_string()),
                ..AcpSessionConfigPatch::default()
            },
        )
        .await
        .expect("manual rename");
    assert_eq!(renamed.title, "My Custom Release Checklist");

    // Drain any prior events before second prompt
    while acp_rx.try_recv().is_ok() {}
    while bus_rx.try_recv().is_ok() {}

    pool.prompt_session(sid_auto, "Run follow-up check")
        .await
        .expect("prompt 2");

    // Give forwarder a moment to process any events from turn 2
    tokio::time::sleep(Duration::from_millis(120)).await;
    let mut saw_overwrite_event = false;
    while let Ok(evt) = acp_rx.try_recv() {
        if evt.session_id == sid_auto && matches!(evt.event, AcpEvent::TitleUpdated { .. }) {
            saw_overwrite_event = true;
        }
    }
    assert!(
        !saw_overwrite_event,
        "manual user title must never be overwritten by protocol session_info_update"
    );
    let persisted_after = store
        .get_acp_session(sid_auto)
        .expect("read sqlite after turn 2")
        .expect("row exists");
    assert_eq!(persisted_after.title, "My Custom Release Checklist");

    // Case 3: Title returned directly in session/new (sessionInfo.title) syncs automatically
    // for default-titled session, but NOT for a session created with an explicit custom title.
    let sid_new = "acp-session-new-title";
    let default_codex_title = derive_default_acp_title("codex", &cwd);
    let args_new = vec![
        script_path.to_string_lossy().to_string(),
        "  Title From session/new \n Response ".to_string(),
        "-".to_string(),
        "-".to_string(),
    ];
    let rec_new = make_session_record(
        sid_new,
        "codex",
        &cwd,
        default_codex_title.clone(),
        Some("node".to_string()),
        args_new.clone(),
    );
    store.upsert_acp_session(&rec_new).expect("seed new row");
    pool.register_session(AcpSessionSpec {
        session_id: sid_new.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        engine: "codex".to_string(),
        title: default_codex_title,
        command: Some("node".to_string()),
        args: args_new.clone(),
        cwd: cwd.clone(),
        ..AcpSessionSpec::default()
    })
    .await;

    pool.prompt_session(sid_new, "Start task")
        .await
        .expect("prompt session/new");

    let persisted_new = store
        .get_acp_session(sid_new)
        .expect("read new sqlite")
        .expect("row exists");
    assert_eq!(persisted_new.title, "Title From session/new Response");

    // Explicit custom title at creation time must remain intact even if session/new returns title
    let sid_custom = "acp-explicit-custom-title";
    let rec_custom = make_session_record(
        sid_custom,
        "codex",
        &cwd,
        "User Pinned Sprint Plan".to_string(),
        Some("node".to_string()),
        args_new.clone(),
    );
    store
        .upsert_acp_session(&rec_custom)
        .expect("seed custom row");
    pool.register_session(AcpSessionSpec {
        session_id: sid_custom.to_string(),
        canvas_id: DEFAULT_CANVAS_ID.to_string(),
        engine: "codex".to_string(),
        title: "User Pinned Sprint Plan".to_string(),
        command: Some("node".to_string()),
        args: args_new,
        cwd: cwd.clone(),
        ..AcpSessionSpec::default()
    })
    .await;

    pool.prompt_session(sid_custom, "Start custom task")
        .await
        .expect("prompt custom");

    let persisted_custom = store
        .get_acp_session(sid_custom)
        .expect("read custom sqlite")
        .expect("row exists");
    assert_eq!(persisted_custom.title, "User Pinned Sprint Plan");

    let _ = pool.disconnect_session(sid_auto).await;
    let _ = pool.disconnect_session(sid_new).await;
    let _ = pool.disconnect_session(sid_custom).await;
    let _ = std::fs::remove_dir_all(&dir);
}
