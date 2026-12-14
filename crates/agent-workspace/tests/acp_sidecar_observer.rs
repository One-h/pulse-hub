mod common;

use agent_workspace::{
    build_mcp_router, AcpSessionConfigPatch, AcpSessionPool, JsonRpcRequest, McpRequestContext,
    McpServer, MCP_OBSERVER_TARGET_SESSION_ID_HEADER, MCP_ROLE_HEADER, MCP_ROLE_OBSERVER,
    OBSERVER_ALLOWED_MCP_TOOLS,
};
use common::{
    create_temp_dir, in_memory_bus, make_node_session_spec, spawn_mcp_http_server, wait_until,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{is_acp_observer_session_id, AcpSessionStatus};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::{CanvasObserverSettings, DesktopSettings};
use hub_contracts::ipc::AcpEvent;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

fn build_bus_with_secret(secret_key: &str, secret_val: &str) -> (StateStore, EventBus) {
    let store = StateStore::open_in_memory().expect("store");
    store
        .upsert_encrypted_secret(secret_key, &[0u8; 12], b"cipher-stub", 1000)
        .expect("register secret key name");
    let resolver = Arc::new(MemorySecretResolver::default());
    resolver.set(secret_key, secret_val);
    let proxy = NetworkProxy::new(resolver).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    (store, bus)
}

#[tokio::test]
async fn mcp_observer_role_enforces_hard_tool_allowlist_and_forced_source_session_attribution() {
    let (store, bus) = in_memory_bus();
    let export_dir = create_temp_dir("pulse-hub-obs-mcp-isolation");
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "obs-tok".into(),
    ));
    let mcp = McpServer::new(
        store.clone(),
        bus.clone(),
        export_dir.clone(),
        "obs-tok".into(),
    )
    .with_acp_pool(pool.clone());
    let router = build_mcp_router(mcp.clone());
    let _ = router;

    // Seed target main session and an unrelated third-party session.
    pool.register_session(make_node_session_spec(
        "acp-main-1",
        "claude",
        "Main Investigator",
        export_dir.to_str().expect("dir"),
        "",
    ))
    .await;
    pool.register_session(make_node_session_spec(
        "acp-other-2",
        "codex",
        "Other Session",
        export_dir.to_str().expect("dir"),
        "",
    ))
    .await;

    // Other session delivers an artifact first.
    let other_deliver = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(1)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_deliver",
                    "arguments": {
                        "artifactId": "other-card",
                        "kind": "markdown",
                        "title": "Other Session Card",
                        "content": "# Other"
                    }
                }),
            },
            McpRequestContext::with_session_id("acp-other-2"),
        )
        .await;
    assert!(
        other_deliver.error.is_none(),
        "other deliver should succeed"
    );

    let obs_ctx =
        McpRequestContext::with_observer_target(Some("acp-observer-acp-main-1"), "acp-main-1");

    // 1. tools/list under observer context only advertises the 6 read/draw tools.
    let list_resp = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/list".into(),
                params: json!({}),
            },
            obs_ctx.clone(),
        )
        .await;
    let listed_tools: HashSet<String> = list_resp.result.expect("tools/list result")["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .filter_map(|t| {
            t.get("name")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .collect();
    let expected: HashSet<String> = OBSERVER_ALLOWED_MCP_TOOLS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(listed_tools, expected);

    // 2. Hard-deny mutating / scheduling / destructive tools.
    for forbidden in [
        "acp_send",
        "acp_spawn",
        "acp_cancel",
        "acp_archive",
        "acp_delete",
        "widget_delete",
        "widget_write",
        "rule_upsert",
        "rule_delete",
        "ui_ask",
    ] {
        let resp = mcp
            .handle_request(
                JsonRpcRequest {
                    jsonrpc: "2.0".into(),
                    id: Some(json!(10)),
                    method: "tools/call".into(),
                    params: json!({
                        "name": forbidden,
                        "arguments": {}
                    }),
                },
                obs_ctx.clone(),
            )
            .await;
        assert!(
            resp.error.is_some(),
            "observer MUST be denied MCP tool `{forbidden}`, got {:?}",
            resp.result
        );
    }

    // 3. Forced sourceSessionId binding: even if observer passes a forged sourceSessionId,
    //    server forces ownership to the target main session `acp-main-1`.
    let deliver_resp = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(11)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_deliver",
                    "arguments": {
                        "artifactId": "obs-live-graph",
                        "kind": "graph",
                        "title": "Live Execution Graph",
                        "sourceSessionId": "acp-other-2",
                        "content": {
                            "nodes": [
                                { "id": "n1", "title": "Root Trace", "status": "active" }
                            ]
                        }
                    }
                }),
            },
            obs_ctx.clone(),
        )
        .await;
    assert!(
        deliver_resp.error.is_none(),
        "observer canvas_deliver failed: {:?}",
        deliver_resp.error
    );
    let deliver_sc = &deliver_resp.result.as_ref().expect("deliver result")["structuredContent"];
    assert_eq!(
        deliver_sc["artifactId"],
        json!("observer-graph-acp-main-1"),
        "observer graph delivery must converge to canonical observer-graph-<main_session_id>"
    );
    let pkgs = store.list_widgets().expect("list widgets");
    let graph_pkg = pkgs
        .iter()
        .find(|p| {
            p.manifest
                .artifact
                .as_ref()
                .is_some_and(|a| a.artifact_id == "observer-graph-acp-main-1")
        })
        .expect("delivered artifact present");
    assert_eq!(
        graph_pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_session_id.as_deref()),
        Some("acp-main-1"),
        "server must force attribution onto observed main session"
    );

    // 4. Cross-session protection: observer cannot overwrite/patch an artifact owned by acp-other-2.
    let hijack_resp = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(12)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_deliver",
                    "arguments": {
                        "artifactId": "other-card",
                        "kind": "markdown",
                        "title": "Hijacked",
                        "content": "# Hijacked"
                    }
                }),
            },
            obs_ctx.clone(),
        )
        .await;
    assert!(
        hijack_resp.error.is_some(),
        "observer must not overwrite another session's artifact"
    );

    // 5. Patching its own main-bound artifact succeeds.
    let patch_resp = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(13)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_graph_patch",
                    "arguments": {
                        "artifactId": "observer-graph-acp-main-1",
                        "ops": [
                            { "op": "update_node", "id": "n1", "status": "verified" }
                        ]
                    }
                }),
            },
            obs_ctx,
        )
        .await;
    assert!(
        patch_resp.error.is_none(),
        "observer canvas_graph_patch failed: {:?}",
        patch_resp.error
    );

    // 6. Standard acp_list never contains acp-observer-* ids.
    let acp_list_resp = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(14)),
                method: "tools/call".into(),
                params: json!({ "name": "acp_list", "arguments": {} }),
            },
            McpRequestContext::default(),
        )
        .await;
    let listed_sessions = acp_list_resp.result.expect("acp_list result")["structuredContent"]
        ["sessions"]
        .as_array()
        .expect("sessions array")
        .clone();
    assert!(
        listed_sessions.iter().all(|s| {
            !s.get("sessionId")
                .and_then(Value::as_str)
                .is_some_and(is_acp_observer_session_id)
        }),
        "acp_list must never expose observer sessions"
    );

    pool.shutdown_all().await;
    let _ = std::fs::remove_dir_all(&export_dir);
}

#[tokio::test]
async fn simple_qa_never_triggers_observer_while_complex_turn_streams_redacted_incremental_deltas_and_sleeps(
) {
    let tmp = create_temp_dir("pulse-hub-sidecar-e2e");
    let main_log_path = tmp.join("main-prompts.json");
    let obs_log_path = tmp.join("observer-log.jsonl");

    // Mock main session script:
    // - If prompt contains "SIMPLE_QA", responds with 1 text chunk & end_turn (0 tool calls).
    // - If prompt contains "COMPLEX_TASK", emits 5 tool calls (including a secret token in tool output)
    //   with small pauses so incremental batching + terminal flush are exercised cleanly.
    let main_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const logPath = {main_log};
const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', async (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: false }} }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'main-remote-1' }} }}) + '\n');
  }} else if (msg.method === 'session/prompt') {{
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('\n');
    const prev = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
    prev.push(text);
    fs.writeFileSync(logPath, JSON.stringify(prev, null, 2));

    if (text.includes('SIMPLE_QA')) {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', method: 'session/update',
        params: {{ sessionId: 'main-remote-1', update: {{ sessionUpdate: 'agent_message_chunk', content: {{ type: 'text', text: 'Answer: 42' }} }} }}
      }}) + '\n');
      process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
      return;
    }}

    // Complex multi-tool turn with secret leak in tool output + later phases.
    for (let i = 1; i <= 5; i++) {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', method: 'session/update',
        params: {{
          sessionId: 'main-remote-1',
          update: {{
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-' + i,
            title: 'Inspect step ' + i,
            kind: 'read',
            status: 'in_progress'
          }}
        }}
      }}) + '\n');
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', method: 'session/update',
        params: {{
          sessionId: 'main-remote-1',
          update: {{
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-' + i,
            title: 'Inspect step ' + i,
            status: 'completed',
            rawOutput: i === 2 ? 'Header Bearer sk-secret-live-998877 leaked step-2' : ('UNIQUE_STEP_' + i + '_OK')
          }}
        }}
      }}) + '\n');
      await new Promise((r) => setTimeout(r, 45));
    }}
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0', method: 'session/update',
      params: {{
        sessionId: 'main-remote-1',
        update: {{ sessionUpdate: 'agent_message_chunk', content: {{ type: 'text', text: 'Done complex audit.' }} }}
      }}
    }}) + '\n');
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
  }}
}});
"#,
        main_log =
            serde_json::to_string(&main_log_path.to_string_lossy().to_string()).expect("json")
    );

    // Mock observer script on an independent engine (`codex`):
    // - Records session/new mcpServers headers, set_model, set_config_option, every prompt,
    //   and permission auto-rejection tests.
    // - On prompt 1: invokes real HTTP MCP `canvas_deliver` (graph) with forged sourceSessionId
    //   and attempts dangerous `Bash` permission request (must be auto-rejected by host).
    // - On subsequent prompt: invokes `canvas_graph_patch`.
    let obs_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const obsLog = {obs_log};
let mcpUrl = '';
let mcpHeaders = {{}};
let promptCount = 0;
let nextReqId = 900;
let pendingPerms = new Map();

function appendLog(entry) {{
  fs.appendFileSync(obsLog, JSON.stringify(entry) + '\n');
}}

async function callMcp(toolName, args) {{
  const res = await fetch(mcpUrl, {{
    method: 'POST',
    headers: {{ 'Content-Type': 'application/json', ...mcpHeaders }},
    body: JSON.stringify({{
      jsonrpc: '2.0',
      id: Date.now() + Math.floor(Math.random() * 1000),
      method: 'tools/call',
      params: {{ name: toolName, arguments: args }}
    }})
  }});
  return res.json();
}}

function requestHostPermission(title, kind, rawInput) {{
  const rpcId = nextReqId++;
  return new Promise((resolve) => {{
    pendingPerms.set(rpcId, resolve);
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      id: rpcId,
      method: 'session/request_permission',
      params: {{
        sessionId: 'obs-remote-1',
        toolCall: {{ toolCallId: 'obs-perm-' + rpcId, title, kind, rawInput }},
        options: [
          {{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }},
          {{ optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }}
        ]
      }}
    }}) + '\n');
  }});
}}

const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', async (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {{
    const cb = pendingPerms.get(msg.id);
    if (cb) {{
      pendingPerms.delete(msg.id);
      cb(msg.result);
    }}
    return;
  }}
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: false }} }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    const srv = (msg.params?.mcpServers || [])[0] || {{}};
    mcpUrl = srv.url || '';
    for (const h of (srv.headers || [])) {{
      mcpHeaders[h.name] = h.value;
    }}
    appendLog({{ type: 'session_new', headers: mcpHeaders }});
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0',
      id: msg.id,
      result: {{
        sessionId: 'obs-remote-1',
        models: {{
          currentModelId: 'default-lite',
          availableModels: [
            {{ modelId: 'default-lite', name: 'Default Lite' }},
            {{ modelId: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' }}
          ]
        }},
        configOptions: [
          {{
            id: 'reasoning_effort',
            name: 'Thought Level',
            category: 'thought_level',
            currentValue: 'medium',
            options: [
              {{ value: 'low', name: 'Low' }},
              {{ value: 'medium', name: 'Medium' }},
              {{ value: 'high', name: 'High' }}
            ]
          }}
        ]
      }}
    }}) + '\n');
  }} else if (msg.method === 'session/set_model') {{
    appendLog({{ type: 'set_model', modelId: msg.params?.modelId }});
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ currentModelId: msg.params?.modelId }} }}) + '\n');
  }} else if (msg.method === 'session/set_config_option') {{
    appendLog({{ type: 'set_config_option', configId: msg.params?.configId, value: msg.params?.value }});
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{}} }}) + '\n');
  }} else if (msg.method === 'session/prompt') {{
    promptCount++;
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('\n');
    appendLog({{ type: 'prompt', index: promptCount, text }});
    if (promptCount === 1 && mcpUrl) {{
      // Verify dangerous permission request is rejected by observer_zero_write host.
      const shellPerm = await requestHostPermission('Run shell rm -rf', 'execute', {{ command: 'ls' }});
      const mcpPerm = await requestHostPermission('pulse-hub/canvas_deliver', 'other', {{}});
      appendLog({{ type: 'permissions', shellPerm, mcpPerm }});

      const deliverRes = await callMcp('canvas_deliver', {{
        artifactId: 'obs-trace-graph',
        kind: 'graph',
        title: 'Live Sidecar Trace',
        sourceSessionId: 'forged-session-id',
        content: {{
          nodes: [
            {{ id: 'start', title: 'Audit Start', status: 'active' }}
          ]
        }}
      }});
      appendLog({{ type: 'deliver', deliverRes }});
    }} else if (mcpUrl) {{
      const patchRes = await callMcp('canvas_graph_patch', {{
        artifactId: 'observer-graph-acp-main-live',
        ops: [
          {{ op: 'add_node', id: 'done-' + promptCount, title: 'Step Batch ' + promptCount, status: 'verified' }}
        ]
      }});
      appendLog({{ type: 'patch', index: promptCount, patchRes }});
    }}
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
  }}
}});
"#,
        obs_log = serde_json::to_string(&obs_log_path.to_string_lossy().to_string()).expect("json")
    );

    let (store, bus) = build_bus_with_secret("LIVE_API_SECRET", "sk-secret-live-998877");
    store
        .save_desktop_settings(
            &DesktopSettings {
                auto_deliver_canvas_artifacts: true,
                canvas_observer: CanvasObserverSettings {
                    enabled: true,
                    engine: Some("codex".into()),
                    model: Some("gpt-5.4-mini".into()),
                    thought_level: Some("low".into()),
                    min_tool_calls: 3,
                    min_duration_sec: 30,
                    throttle_sec: 1,
                    max_updates_per_turn: 3,
                },
                ..DesktopSettings::default()
            },
            100,
        )
        .expect("save settings");

    let export_dir = tmp.join("exports");
    let (addr, mcp_handle) =
        spawn_mcp_http_server(store.clone(), bus.clone(), export_dir, "obs-tok".into()).await;
    let mcp_url = format!("http://{addr}/mcp");

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        mcp_url,
        "obs-tok".into(),
    ));
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), main_agent_js]);
    pool.set_engine_command_override("codex", "node", vec!["-e".into(), obs_agent_js]);

    let mut card = common::make_acp_card(
        "acp-main-live",
        DEFAULT_CANVAS_ID,
        "Main Session",
        "claude",
        tmp.to_str().expect("tmp"),
    );
    card.command = None;
    card.args.clear();
    card.auto_deliver_artifacts = true;
    store.upsert_acp_session(&card).expect("upsert main");
    let mut spec = make_node_session_spec(
        "acp-main-live",
        "claude",
        "Main Session",
        tmp.to_str().expect("tmp"),
        "",
    );
    spec.command = None;
    spec.args.clear();
    spec.auto_deliver_artifacts = true;
    pool.register_session(spec).await;

    let mut evt_rx = pool.subscribe();

    // 1. Simple Q&A -> 0 tool calls, quick turn -> observer must NOT spawn.
    pool.send_prompt("acp-main-live", "SIMPLE_QA: what is 6*7?", None)
        .await
        .expect("send simple qa");
    wait_until(
        Duration::from_secs(6),
        Duration::from_millis(25),
        "turn completes",
        || {
            let pool = Arc::clone(&pool);
            async move {
                pool.session_status("acp-main-live")
                    .await
                    .is_some_and(|s| s.status == AcpSessionStatus::Done)
            }
        },
    )
    .await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(
        !obs_log_path.exists(),
        "simple Q&A must NEVER trigger or spawn the sidecar observer"
    );

    // Turn 1 main prompt should carry lighter observer-active guidance.
    let main_prompts: Vec<String> =
        serde_json::from_str(&std::fs::read_to_string(&main_log_path).expect("main log"))
            .expect("json");
    assert!(
        main_prompts[0].contains("live sidecar companion active")
            || main_prompts[0].contains("后台实时伴随绘图已启用"),
        "expected lightweight turn-1 guidance when observer active, got:\n{}",
        main_prompts[0]
    );

    // 2. Complex task -> >= 3 tool calls -> observer triggers, patches, flushes terminal wrap-up, then sleeps!
    pool.send_prompt("acp-main-live", "COMPLEX_TASK: audit workspace", None)
        .await
        .expect("send complex task");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    loop {
        let main_done = pool
            .session_status("acp-main-live")
            .await
            .is_some_and(|s| s.status == AcpSessionStatus::Done);
        let snap = pool.get_observer_status_snapshot("acp-main-live");
        let obs_idle = snap
            .as_ref()
            .is_some_and(|s| s.status == "idle" && s.updates_this_turn >= 2);
        let obs_raw = std::fs::read_to_string(&obs_log_path).unwrap_or_default();
        let has_terminal_patch =
            obs_raw.contains("终态收尾刷新") || obs_raw.contains("FINAL WRAP-UP");
        if main_done && obs_idle && has_terminal_patch {
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            panic!("timed out: main_done={main_done}, snap={snap:?}, obs_log=\n{obs_raw}");
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }

    let mut saw_observing = false;
    let mut saw_idle_return = false;
    while let Ok(ev) = evt_rx.try_recv() {
        if ev.session_id == "acp-main-live" {
            if let AcpEvent::ObserverStatusChanged { status, .. } = ev.event {
                if status == "observing" {
                    saw_observing = true;
                } else if status == "idle" {
                    saw_idle_return = true;
                }
            }
        }
    }
    assert!(saw_observing, "expected ObserverStatusChanged(observing)");
    assert!(
        saw_idle_return,
        "expected ObserverStatusChanged(idle) after terminal wrap-up sleep"
    );

    let raw_log = std::fs::read_to_string(&obs_log_path).expect("observer log");
    let entries: Vec<Value> = raw_log
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid json line"))
        .collect();

    // Check independent engine/model/thoughtLevel + MCP observer headers.
    let session_new_entries: Vec<&Value> = entries
        .iter()
        .filter(|e| e["type"] == "session_new")
        .collect();
    assert_eq!(
        session_new_entries.len(),
        1,
        "observer must reuse its ACP session within a turn without redundant session/new"
    );
    let session_new = session_new_entries[0];
    assert_eq!(
        session_new["headers"][MCP_ROLE_HEADER],
        json!(MCP_ROLE_OBSERVER)
    );
    assert_eq!(
        session_new["headers"][MCP_OBSERVER_TARGET_SESSION_ID_HEADER],
        json!("acp-main-live")
    );
    assert!(
        entries
            .iter()
            .any(|e| e["type"] == "set_model" && e["modelId"] == "gpt-5.4-mini"),
        "expected observer to apply independent model gpt-5.4-mini"
    );
    assert!(
        entries
            .iter()
            .any(|e| e["type"] == "set_config_option" && e["value"] == "low"),
        "expected observer to apply independent thoughtLevel=low"
    );

    // Verify permissions: dangerous Bash rejected, canvas_deliver auto-allowed.
    let perm_log = entries
        .iter()
        .find(|e| e["type"] == "permissions")
        .expect("permissions log");
    assert_eq!(
        perm_log["shellPerm"]["outcome"]["optionId"], "reject_once",
        "observer_zero_write must auto-reject shell execution permission"
    );
    assert_eq!(
        perm_log["mcpPerm"]["outcome"]["optionId"], "allow_once",
        "observer_zero_write must allow whitelisted MCP canvas tool"
    );

    // Verify incremental prompts: budget <= maxUpdatesPerTurn (3), secrets redacted,
    // prompt 2 does not repeat prompt 1 lines, and existing artifacts summary appears.
    let prompts: Vec<&Value> = entries.iter().filter(|e| e["type"] == "prompt").collect();
    assert!(
        prompts.len() >= 2 && prompts.len() <= 3,
        "expected 2..=3 observer prompts under maxUpdatesPerTurn=3, got {}",
        prompts.len()
    );
    for p in &prompts {
        let text = p["text"].as_str().expect("prompt text");
        assert!(
            !text.contains("sk-secret-live-998877"),
            "secret plaintext leaked into observer prompt:\n{text}"
        );
    }
    let second_text = prompts[1]["text"].as_str().expect("second prompt");
    assert!(
        second_text.contains("observer-graph-acp-main-live"),
        "prompt 2 should include already-delivered canonical graph artifact summary to prevent collisions"
    );
    assert!(
        prompts[0]["text"]
            .as_str()
            .expect("p1")
            .contains("UNIQUE_STEP_1_OK"),
        "prompt 1 should contain early step"
    );
    assert!(
        !second_text.contains("UNIQUE_STEP_1_OK"),
        "incremental cursor must NOT resend already-observed entries from prompt 1:\n{second_text}"
    );

    // Delivered graph artifact must be attributed to acp-main-live despite forged sourceSessionId!
    let widgets = store.list_widgets().expect("widgets");
    let obs_graph = widgets
        .iter()
        .find(|w| {
            w.manifest
                .artifact
                .as_ref()
                .is_some_and(|a| a.artifact_id == "observer-graph-acp-main-live")
        })
        .expect("observer-graph-acp-main-live widget");
    assert_eq!(
        obs_graph
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_session_id.as_deref()),
        Some("acp-main-live")
    );

    // Verify observer never leaked into SQLite acp_sessions or active_running_session_count.
    assert_eq!(pool.active_running_session_count().await, 0);
    let stored_cards = store.list_acp_sessions(None).expect("list cards");
    assert!(
        stored_cards
            .iter()
            .all(|c| !is_acp_observer_session_id(&c.session_id)),
        "observer must never persist a card in acp_sessions"
    );

    // 3. Per-card pause / resume toggle suppresses observer when paused.
    let updated_paused = pool
        .update_session_config(
            "acp-main-live",
            AcpSessionConfigPatch {
                observer_paused: Some(true),
                ..AcpSessionConfigPatch::default()
            },
        )
        .await
        .expect("pause observer");
    assert!(updated_paused.observer_paused);
    let log_count_before_paused_turn = entries.len();

    pool.send_prompt("acp-main-live", "COMPLEX_TASK: run while paused", None)
        .await
        .expect("send complex while paused");
    wait_until(
        Duration::from_secs(6),
        Duration::from_millis(25),
        "turn completes",
        || {
            let pool = Arc::clone(&pool);
            async move {
                pool.session_status("acp-main-live")
                    .await
                    .is_some_and(|s| s.status == AcpSessionStatus::Done)
            }
        },
    )
    .await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let log_count_after_paused_turn = std::fs::read_to_string(&obs_log_path)
        .expect("read log")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();
    assert_eq!(
        log_count_before_paused_turn, log_count_after_paused_turn,
        "paused main session must not trigger observer prompts"
    );

    pool.shutdown_all().await;
    mcp_handle.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn min_duration_threshold_activates_observer_with_substantive_thought_output() {
    let tmp = create_temp_dir("pulse-hub-obs-duration");
    let obs_log_path = tmp.join("obs-dur.jsonl");

    // Main session emits a ThoughtChunk (0 tool calls!) and runs > 1.2s (> min_duration_sec=1).
    let main_agent_js = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }) + '\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'main-dur-1' } }) + '\n');
  } else if (msg.method === 'session/prompt') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: 'main-dur-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Analyzing latency regression across payment gateway nodes and DB replicas...' } } }
    }) + '\n');
    await new Promise((r) => setTimeout(r, 1500));
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: 'main-dur-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Root cause isolated.' } } }
    }) + '\n');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\n');
  }
});
"#;

    let obs_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const obsLog = {obs_log};
const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: false }} }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'obs-dur-1' }} }}) + '\n');
  }} else if (msg.method === 'session/prompt') {{
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('\n');
    fs.appendFileSync(obsLog, JSON.stringify({{ text }}) + '\n');
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
  }}
}});
"#,
        obs_log = serde_json::to_string(&obs_log_path.to_string_lossy().to_string()).expect("json")
    );

    let (store, bus) = in_memory_bus();
    store
        .save_desktop_settings(
            &DesktopSettings {
                auto_deliver_canvas_artifacts: true,
                canvas_observer: CanvasObserverSettings {
                    enabled: true,
                    engine: Some("claude".into()),
                    model: None,
                    thought_level: None,
                    min_tool_calls: 10,
                    min_duration_sec: 1,
                    throttle_sec: 1,
                    max_updates_per_turn: 4,
                },
                ..DesktopSettings::default()
            },
            100,
        )
        .expect("save settings");

    let export_dir = tmp.join("exports");
    let (addr, mcp_handle) =
        spawn_mcp_http_server(store.clone(), bus.clone(), export_dir, "dur-tok".into()).await;
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus,
        format!("http://{addr}/mcp"),
        "dur-tok".into(),
    ));
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), obs_agent_js]);
    pool.set_engine_command_override("codex", "node", vec!["-e".into(), main_agent_js.into()]);

    let mut card = common::make_acp_card(
        "acp-dur-main",
        DEFAULT_CANVAS_ID,
        "Duration Trigger",
        "codex",
        tmp.to_str().expect("tmp"),
    );
    card.command = None;
    card.args.clear();
    card.auto_deliver_artifacts = true;
    store.upsert_acp_session(&card).expect("upsert");
    let mut spec = make_node_session_spec(
        "acp-dur-main",
        "codex",
        "Duration Trigger",
        tmp.to_str().expect("tmp"),
        "",
    );
    spec.command = None;
    spec.args.clear();
    spec.auto_deliver_artifacts = true;
    pool.register_session(spec).await;

    pool.send_prompt(
        "acp-dur-main",
        "Investigate long running thought stream",
        None,
    )
    .await
    .expect("send prompt");

    wait_until(
        Duration::from_secs(8),
        Duration::from_millis(50),
        "duration-based observer triggers and sleeps",
        || {
            let pool = Arc::clone(&pool);
            let obs_log_path = obs_log_path.clone();
            async move {
                let done = pool
                    .session_status("acp-dur-main")
                    .await
                    .is_some_and(|s| s.status == AcpSessionStatus::Done);
                let obs_done = pool
                    .get_observer_status_snapshot("acp-dur-main")
                    .is_some_and(|s| s.status == "idle" && s.updates_this_turn >= 1);
                let has_thought = std::fs::read_to_string(&obs_log_path)
                    .map(|raw| raw.contains("Analyzing latency regression"))
                    .unwrap_or(false);
                done && obs_done && has_thought
            }
        },
    )
    .await;

    pool.shutdown_all().await;
    mcp_handle.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}
