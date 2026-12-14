mod common;

use agent_workspace::{
    build_acp_auto_deliver_delta_prompt, build_acp_context_prompt_with_options,
    build_acp_initial_wire_prompt_with_options, build_default_acp_context_prompt,
    AcpSessionConfigPatch, AcpSessionPool, AcpSessionSpec, McpServer,
    AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE,
};
use common::{
    call_mcp_tool, create_temp_dir, in_memory_bus, spawned_session_id, structured_content,
};
use hub_contracts::acp::{strip_injected_acp_prompt_context, AcpPermissionMode, AcpSessionStatus};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::{DesktopSettings, LocalePreference};
use hub_contracts::ipc::{AcpEvent, AcpTimelineItemRecord};
use serde_json::json;
use std::path::PathBuf;
use std::time::Duration;
use tokio::time::timeout;

fn write_prompt_capture_mock_agent(dir: &std::path::Path, log_path: &std::path::Path) -> PathBuf {
    let stem = log_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("prompts");
    let script_path = dir.join(format!("mock-auto-deliver-acp-{stem}.mjs"));
    let log_json = serde_json::to_string(&log_path.to_string_lossy().to_string()).expect("path");
    let script = format!(
        r#"import fs from 'node:fs';
import readline from 'node:readline';

const logFile = {log_json};
let turn = 0;

function send(obj) {{
  process.stdout.write(JSON.stringify(obj) + '\n');
}}

const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on('line', (line) => {{
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {{ msg = JSON.parse(trimmed); }} catch {{ return; }}
  const {{ id, method, params }} = msg;

  if (method === 'initialize') {{
    send({{
      jsonrpc: '2.0',
      id,
      result: {{
        protocolVersion: 1,
        agentCapabilities: {{ loadSession: true }},
      }},
    }});
    return;
  }}

  if (method === 'session/new') {{
    send({{
      jsonrpc: '2.0',
      id,
      result: {{ sessionId: 'remote-auto-deliver-1' }},
    }});
    return;
  }}

  if (method === 'session/prompt') {{
    turn += 1;
    const text = (params?.prompt ?? [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    fs.appendFileSync(logFile, JSON.stringify({{ turn, text }}) + '\n', 'utf8');
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: params?.sessionId ?? 'remote-auto-deliver-1',
        update: {{
          sessionUpdate: 'agent_message_chunk',
          content: {{ type: 'text', text: `ack-turn-${{turn}}` }},
        }},
      }},
    }});
    send({{
      jsonrpc: '2.0',
      id,
      result: {{ stopReason: 'end_turn' }},
    }});
    return;
  }}

  if (id !== undefined) {{
    send({{ jsonrpc: '2.0', id, result: {{}} }});
  }}
}});
"#
    );
    std::fs::write(&script_path, script).expect("write mock agent script");
    script_path
}

fn read_captured_prompts(log_path: &std::path::Path) -> Vec<String> {
    let raw = std::fs::read_to_string(log_path).expect("read captured prompts");
    raw.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let v: serde_json::Value = serde_json::from_str(l).expect("parse prompt log line");
            v["text"].as_str().unwrap_or_default().to_string()
        })
        .collect()
}

#[test]
fn builds_and_strips_auto_deliver_context_prompts_cleanly() {
    let off_ctx = build_default_acp_context_prompt("dev-flow", Some("dev-flow"), "acp-off");
    assert!(off_ctx.lines().count() <= 3);
    assert!(!off_ctx.contains("Auto-Deliver Canvas Artifacts"));

    let on_ctx =
        build_acp_context_prompt_with_options("dev-flow", Some("dev-flow"), "acp-on", true);
    assert!(on_ctx.starts_with("[Pulse Hub Context]"));
    assert!(on_ctx.contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert!(on_ctx.contains("sourceSessionId: \"acp-on\""));
    assert!(on_ctx.contains("canvas_deliver"));
    assert!(on_ctx.contains("canvas_graph_patch"));
    assert!(on_ctx.contains("kind: \"rich\""));
    assert!(on_ctx.contains("kind: \"graph\""));
    assert!(on_ctx.contains("kind: \"html\""));
    assert!(on_ctx.contains("kind: \"pr\""));
    assert!(on_ctx.contains("kind: \"markdown\""));
    assert!(on_ctx.contains("reply directly in text"));

    let initial_on = build_acp_initial_wire_prompt_with_options(
        "dev-flow",
        Some("dev-flow"),
        "acp-on",
        Some("Stay concise."),
        None,
        "Investigate flaky test in core-bus",
        true,
    );
    assert!(initial_on.contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert!(initial_on.contains("[System Prompt]\nStay concise."));
    assert_eq!(
        strip_injected_acp_prompt_context(&initial_on),
        "Investigate flaky test in core-bus"
    );

    let initial_off = build_acp_initial_wire_prompt_with_options(
        "dev-flow",
        Some("dev-flow"),
        "acp-off",
        None,
        None,
        "What is 2 + 2?",
        false,
    );
    assert!(!initial_off.contains("Auto-Deliver Canvas Artifacts"));
    assert_eq!(
        strip_injected_acp_prompt_context(&initial_off),
        "What is 2 + 2?"
    );

    let delta_on = format!(
        "{}\n\nUser request: Refactor worker pool",
        build_acp_auto_deliver_delta_prompt("dev-flow", Some("dev-flow"), "acp-hot", true)
    );
    assert!(delta_on.contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert_eq!(
        strip_injected_acp_prompt_context(&delta_on),
        "Refactor worker pool"
    );

    let delta_off = format!(
        "{}\n\nUser request: Quick typo fix",
        build_acp_auto_deliver_delta_prompt("dev-flow", Some("dev-flow"), "acp-hot", false)
    );
    assert!(delta_off.contains(AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE));
    assert_eq!(
        strip_injected_acp_prompt_context(&delta_off),
        "Quick typo fix"
    );
}

#[tokio::test]
async fn injects_auto_deliver_guidance_on_initial_turn_and_hot_toggles_mid_session() {
    let dir = create_temp_dir("pulse-hub-auto-deliver-hot");
    let log_path = dir.join("prompts.jsonl");
    let script = write_prompt_capture_mock_agent(&dir, &log_path);
    let cwd = dir.to_string_lossy().to_string();

    let (store, bus) = in_memory_bus();
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("seed deterministic en-US locale");
    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:1/mcp".into(),
        "tok".into(),
    );
    pool.set_engine_command_override("claude", "node", vec![script.to_string_lossy().to_string()]);

    // Session starts with auto_deliver_artifacts = false
    let mut rec = common::make_acp_card(
        "acp-hot-toggle",
        DEFAULT_CANVAS_ID,
        "Claude · hot-toggle",
        "claude",
        &cwd,
    );
    rec.command = Some("node".into());
    rec.args = vec![script.to_string_lossy().to_string()];
    rec.auto_deliver_artifacts = false;
    store.upsert_acp_session(&rec).expect("seed session");

    pool.register_session(AcpSessionSpec {
        session_id: rec.session_id.clone(),
        canvas_id: rec.canvas_id.clone(),
        engine: rec.engine.clone(),
        title: rec.title.clone(),
        command: rec.command.clone(),
        args: rec.args.clone(),
        cwd: rec.cwd.clone(),
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        ..AcpSessionSpec::default()
    })
    .await;

    let mut events_rx = pool.subscribe();

    // Turn 1 (OFF): standard concise [Pulse Hub Context], no forced auto-deliver block
    pool.prompt_session("acp-hot-toggle", "Hello quick question")
        .await
        .expect("turn 1");

    // Turn 2 (still OFF): raw user prompt without repeated context
    pool.prompt_session("acp-hot-toggle", "Another simple question")
        .await
        .expect("turn 2");

    // Hot-toggle ON mid-session without restarting the subprocess
    let updated_on = pool
        .update_session_config(
            "acp-hot-toggle",
            AcpSessionConfigPatch {
                auto_deliver_artifacts: Some(true),
                ..AcpSessionConfigPatch::default()
            },
        )
        .await
        .expect("hot toggle ON");
    assert!(updated_on.auto_deliver_artifacts);

    // Verify live process stayed connected & SessionMetaUpdated emitted auto_deliver_artifacts = Some(true)
    let status_after_on = pool
        .session_status("acp-hot-toggle")
        .await
        .expect("session status");
    assert!(
        status_after_on.connected,
        "hot toggle must not disconnect live ACP process"
    );
    assert!(status_after_on.auto_deliver_artifacts);

    let mut saw_meta_on = false;
    while let Ok(Ok(ev)) = timeout(Duration::from_millis(80), events_rx.recv()).await {
        if ev.session_id == "acp-hot-toggle" {
            if let AcpEvent::SessionMetaUpdated {
                auto_deliver_artifacts: Some(true),
                ..
            } = ev.event
            {
                saw_meta_on = true;
                break;
            }
        }
    }
    assert!(
        saw_meta_on,
        "expected SessionMetaUpdated(autoDeliverArtifacts: true)"
    );

    // Turn 3 (newly ON): injects auto-deliver guidance mid-session
    pool.prompt_session("acp-hot-toggle", "Investigate complex memory leak")
        .await
        .expect("turn 3");

    // Turn 4 (still ON): does NOT re-inject guidance redundantly
    pool.prompt_session("acp-hot-toggle", "Check heap profile next")
        .await
        .expect("turn 4");

    // Hot-toggle OFF mid-session
    let updated_off = pool
        .update_session_config(
            "acp-hot-toggle",
            AcpSessionConfigPatch {
                auto_deliver_artifacts: Some(false),
                ..AcpSessionConfigPatch::default()
            },
        )
        .await
        .expect("hot toggle OFF");
    assert!(!updated_off.auto_deliver_artifacts);

    // Turn 5 (newly OFF): injects concise deactivation notice once
    pool.prompt_session("acp-hot-toggle", "Just tell me the port number")
        .await
        .expect("turn 5");

    // Turn 6 (still OFF): plain user prompt
    pool.prompt_session("acp-hot-toggle", "Thanks!")
        .await
        .expect("turn 6");

    let captured = read_captured_prompts(&log_path);
    assert_eq!(
        captured.len(),
        6,
        "expected 6 captured prompts: {captured:?}"
    );

    // Turn 1: concise context, NO auto-deliver guidance
    assert!(captured[0].starts_with("[Pulse Hub Context]"));
    assert!(!captured[0].contains("Auto-Deliver Canvas Artifacts"));
    assert_eq!(
        strip_injected_acp_prompt_context(&captured[0]),
        "Hello quick question"
    );

    // Turn 2: plain user text
    assert_eq!(captured[1], "Another simple question");

    // Turn 3: mid-session ON injection with positive scenario routing + Living Graph + canvas_deliver
    assert!(captured[2].starts_with("[Pulse Hub Context]"));
    assert!(captured[2].contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert!(captured[2].contains("sourceSessionId: \"acp-hot-toggle\""));
    assert!(captured[2].contains("canvas_graph_patch"));
    assert!(captured[2].contains("canvas_deliver"));
    assert!(captured[2].contains("reply directly in text"));
    assert_eq!(
        strip_injected_acp_prompt_context(&captured[2]),
        "Investigate complex memory leak"
    );

    // Turn 4: plain user text (no repetitive bloat)
    assert_eq!(captured[3], "Check heap profile next");

    // Turn 5: mid-session OFF deactivation notice
    assert!(captured[4].starts_with("[Pulse Hub Context]"));
    assert!(captured[4].contains(AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE));
    assert_eq!(
        strip_injected_acp_prompt_context(&captured[4]),
        "Just tell me the port number"
    );

    // Turn 6: plain user text
    assert_eq!(captured[5], "Thanks!");

    // Verify user timeline items never contain injected context preamble
    let timeline = pool
        .get_session_timeline("acp-hot-toggle")
        .await
        .expect("timeline snapshot");
    let user_texts: Vec<String> = timeline
        .items
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItemRecord::User { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(
        user_texts,
        vec![
            "Hello quick question",
            "Another simple question",
            "Investigate complex memory leak",
            "Check heap profile next",
            "Just tell me the port number",
            "Thanks!",
        ]
    );

    // Also verify a fresh session started with auto_deliver_artifacts = true injects on Turn 1
    let log_path_on = dir.join("prompts-initial-on.jsonl");
    let script_on = write_prompt_capture_mock_agent(&dir, &log_path_on);
    let mut rec_on = common::make_acp_card(
        "acp-initial-on",
        DEFAULT_CANVAS_ID,
        "Claude · initial-on",
        "claude",
        &cwd,
    );
    rec_on.command = Some("node".into());
    rec_on.args = vec![script_on.to_string_lossy().to_string()];
    rec_on.auto_deliver_artifacts = true;
    store.upsert_acp_session(&rec_on).expect("seed initial-on");
    pool.register_session(AcpSessionSpec {
        session_id: rec_on.session_id.clone(),
        canvas_id: rec_on.canvas_id.clone(),
        engine: rec_on.engine.clone(),
        title: rec_on.title.clone(),
        command: rec_on.command.clone(),
        args: rec_on.args.clone(),
        cwd: rec_on.cwd.clone(),
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: true,
        ..AcpSessionSpec::default()
    })
    .await;
    pool.prompt_session("acp-initial-on", "Build PR review pipeline")
        .await
        .expect("initial-on turn 1");

    let captured_on = read_captured_prompts(&log_path_on);
    assert_eq!(captured_on.len(), 1);
    assert!(captured_on[0].contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert!(captured_on[0].contains("sourceSessionId: \"acp-initial-on\""));
    assert_eq!(
        strip_injected_acp_prompt_context(&captured_on[0]),
        "Build PR review pipeline"
    );

    let _ = pool.destroy_session("acp-hot-toggle").await;
    let _ = pool.destroy_session("acp-initial-on").await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mcp_acp_spawn_inherits_global_setting_and_acp_list_read_expose_auto_deliver_artifacts() {
    let dir = create_temp_dir("pulse-hub-mcp-auto-deliver");
    let cwd = dir.to_string_lossy().to_string();
    let (store, bus) = in_memory_bus();
    let mcp = McpServer::new(
        store.clone(),
        bus.clone(),
        dir.join("exports"),
        "tok".into(),
    );

    // 1. Default DesktopSettings.autoDeliverCanvasArtifacts == false
    let resp_inherit_false = call_mcp_tool(
        &mcp,
        1,
        "acp_spawn",
        json!({
            "title": "Worker Inherit False",
            "engine": "claude",
            "cwd": cwd,
        }),
    )
    .await;
    assert!(resp_inherit_false.error.is_none());
    let sid_false = spawned_session_id(&resp_inherit_false);

    // 2. Explicit override true while global is false
    let resp_override_true = call_mcp_tool(
        &mcp,
        2,
        "acp_spawn",
        json!({
            "title": "Worker Override True",
            "engine": "codex",
            "cwd": cwd,
            "autoDeliverArtifacts": true,
        }),
    )
    .await;
    assert!(resp_override_true.error.is_none());
    let sid_true = spawned_session_id(&resp_override_true);

    // 3. Enable global DesktopSettings.autoDeliverCanvasArtifacts = true
    store
        .save_desktop_settings(
            &DesktopSettings {
                auto_deliver_canvas_artifacts: true,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("save global autoDeliverCanvasArtifacts = true");

    // 4. Spawn omitting autoDeliverArtifacts -> inherits true
    let resp_inherit_true = call_mcp_tool(
        &mcp,
        3,
        "acp_spawn",
        json!({
            "title": "Worker Inherit True",
            "engine": "claude",
            "cwd": cwd,
        }),
    )
    .await;
    assert!(resp_inherit_true.error.is_none());
    let sid_inherit_true = spawned_session_id(&resp_inherit_true);

    // 5. Explicit override false while global is true
    let resp_override_false = call_mcp_tool(
        &mcp,
        4,
        "acp_spawn",
        json!({
            "title": "Worker Override False",
            "engine": "codex",
            "cwd": cwd,
            "autoDeliverArtifacts": false,
        }),
    )
    .await;
    assert!(resp_override_false.error.is_none());
    let sid_override_false = spawned_session_id(&resp_override_false);

    // 6. Invalid non-boolean rejected
    let resp_invalid = call_mcp_tool(
        &mcp,
        5,
        "acp_spawn",
        json!({
            "title": "Worker Invalid",
            "engine": "claude",
            "cwd": cwd,
            "autoDeliverArtifacts": "yes",
        }),
    )
    .await;
    assert!(resp_invalid.error.is_some());

    // Verify SQLite records directly
    assert!(
        !store
            .get_acp_session(&sid_false)
            .expect("get")
            .expect("exists")
            .auto_deliver_artifacts
    );
    assert!(
        store
            .get_acp_session(&sid_true)
            .expect("get")
            .expect("exists")
            .auto_deliver_artifacts
    );
    assert!(
        store
            .get_acp_session(&sid_inherit_true)
            .expect("get")
            .expect("exists")
            .auto_deliver_artifacts
    );
    assert!(
        !store
            .get_acp_session(&sid_override_false)
            .expect("get")
            .expect("exists")
            .auto_deliver_artifacts
    );

    // Verify acp_list exposes autoDeliverArtifacts accurately for every session
    let list_resp = call_mcp_tool(&mcp, 6, "acp_list", json!({})).await;
    assert!(list_resp.error.is_none());
    let sessions = structured_content(&list_resp)["sessions"]
        .as_array()
        .expect("sessions array");
    let flag_for = |sid: &str| -> bool {
        sessions
            .iter()
            .find(|s| s["sessionId"].as_str() == Some(sid))
            .expect("session in acp_list")["autoDeliverArtifacts"]
            .as_bool()
            .expect("boolean autoDeliverArtifacts")
    };
    assert!(!flag_for(&sid_false));
    assert!(flag_for(&sid_true));
    assert!(flag_for(&sid_inherit_true));
    assert!(!flag_for(&sid_override_false));

    // Verify acp_read exposes autoDeliverArtifacts accurately
    let read_true = call_mcp_tool(
        &mcp,
        7,
        "acp_read",
        json!({ "sessionId": sid_inherit_true }),
    )
    .await;
    assert!(read_true.error.is_none());
    assert_eq!(
        structured_content(&read_true)["autoDeliverArtifacts"],
        json!(true)
    );
    assert_eq!(
        structured_content(&read_true)["status"],
        json!(AcpSessionStatus::Idle)
    );

    let read_false = call_mcp_tool(
        &mcp,
        8,
        "acp_read",
        json!({ "sessionId": sid_override_false }),
    )
    .await;
    assert!(read_false.error.is_none());
    assert_eq!(
        structured_content(&read_false)["autoDeliverArtifacts"],
        json!(false)
    );

    let _ = std::fs::remove_dir_all(&dir);
}
