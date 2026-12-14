mod common;

use agent_workspace::{
    build_acp_context_delta_prompt_for_locale, build_acp_locale_change_notice,
    build_auto_deliver_artifacts_disabled_notice, build_mcp_router, AcpClient,
    AcpContextDeltaFlags, AcpSessionClient, AcpSessionConfigPatch, AcpSessionPool, AcpSessionSpec,
    JsonRpcRequest, McpRequestContext, McpServer, MCP_SESSION_ID_HEADER,
};
use common::{create_temp_dir, in_memory_bus, make_acp_card, make_context_test_widget};
use core_bus::bind_local_listener;
use hub_contracts::acp::{strip_injected_acp_prompt_context, AcpPermissionMode};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::desktop::{DesktopSettings, LocalePreference, ResolvedLocale};
use hub_contracts::ipc::AcpTimelineItemRecord;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use widget_pkg::RendererKind;

fn has_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

async fn post_mcp_http(
    addr: SocketAddr,
    token: &str,
    session_id_header: Option<&str>,
    body: Value,
) -> Value {
    let payload = body.to_string();
    let mut raw_req = format!(
        "POST /mcp HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        payload.len()
    );
    if let Some(sid) = session_id_header {
        raw_req.push_str(&format!("{MCP_SESSION_ID_HEADER}: {sid}\r\n"));
    }
    raw_req.push_str("\r\n");
    raw_req.push_str(&payload);

    let mut stream = tokio::net::TcpStream::connect(addr)
        .await
        .expect("connect loopback MCP HTTP");
    stream
        .write_all(raw_req.as_bytes())
        .await
        .expect("write HTTP request");
    stream.flush().await.expect("flush HTTP request");

    let mut response_bytes = Vec::new();
    stream
        .read_to_end(&mut response_bytes)
        .await
        .expect("read HTTP response");
    let response_text = String::from_utf8(response_bytes).expect("utf-8 HTTP response");
    let (head, body_str) = response_text
        .split_once("\r\n\r\n")
        .expect("HTTP header/body separator");
    assert!(
        head.starts_with("HTTP/1.1 200 OK"),
        "expected HTTP 200 OK, got:\n{head}\n\n{body_str}"
    );
    serde_json::from_str(body_str.trim()).expect("parse MCP JSON-RPC response")
}

#[test]
fn acp_session_new_and_load_inject_session_id_header_compatibly() {
    // 1. Legacy build_session_new_params omits session header for full backward compatibility
    let legacy =
        AcpClient::build_session_new_params("/tmp/ws", "http://127.0.0.1:4820/mcp", "tok-1");
    let legacy_headers = legacy["mcpServers"][0]["headers"]
        .as_array()
        .expect("headers array");
    assert_eq!(legacy_headers.len(), 1);
    assert_eq!(legacy_headers[0]["name"], "Authorization");
    assert_eq!(legacy_headers[0]["value"], "Bearer tok-1");

    // 2. session/new with pulse session ID attaches X-Pulse-Hub-Session-Id
    let with_sid = AcpClient::build_session_new_params_for_session(
        "/tmp/ws",
        "http://127.0.0.1:4820/mcp",
        "tok-1",
        Some("acp-272-main"),
    );
    let headers = with_sid["mcpServers"][0]["headers"]
        .as_array()
        .expect("headers array");
    assert_eq!(headers.len(), 2);
    assert_eq!(headers[0]["name"], "Authorization");
    assert_eq!(headers[1]["name"], MCP_SESSION_ID_HEADER);
    assert_eq!(headers[1]["value"], "acp-272-main");

    // 3. session/load includes both remote sessionId and X-Pulse-Hub-Session-Id header
    let load_params = AcpClient::build_session_load_params(
        "remote-sess-99",
        "/tmp/ws",
        "http://127.0.0.1:4820/mcp",
        "tok-1",
        Some("acp-272-main"),
    );
    assert_eq!(load_params["sessionId"], "remote-sess-99");
    let load_headers = load_params["mcpServers"][0]["headers"]
        .as_array()
        .expect("load headers");
    assert_eq!(load_headers.len(), 2);
    assert_eq!(load_headers[1]["name"], MCP_SESSION_ID_HEADER);
    assert_eq!(load_headers[1]["value"], "acp-272-main");
    assert_eq!(
        load_params,
        AcpSessionClient::build_session_load_params(
            "remote-sess-99",
            "/tmp/ws",
            "http://127.0.0.1:4820/mcp",
            "tok-1",
            Some("acp-272-main"),
        )
    );

    // 4. Blank or control-char session IDs are ignored safely
    for bad in ["", "   ", "bad\nid"] {
        let sanitized = AcpClient::build_session_new_params_for_session(
            "/tmp/ws",
            "http://127.0.0.1:4820/mcp",
            "tok-1",
            Some(bad),
        );
        assert_eq!(
            sanitized["mcpServers"][0]["headers"]
                .as_array()
                .expect("headers")
                .len(),
            1
        );
    }
}

#[tokio::test]
async fn mcp_initialize_returns_session_aware_and_external_instructions_over_http() {
    let dir = create_temp_dir("pulse-hub-mcp-init-instructions");
    let cwd = dir.to_string_lossy().to_string();
    let (store, bus) = in_memory_bus();
    store
        .create_canvas("work", "Work Canvas")
        .expect("create work canvas");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: DEFAULT_CANVAS_ID.into(),
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("save en-US settings");

    let mut fork_card = make_acp_card("acp-fork-1", "work", "Fork Explorer", "claude", &cwd);
    fork_card.auto_deliver_artifacts = true;
    fork_card.system_prompt = Some(
        "You are continuing a forked exploration on branch \"fork-alpha\". Use canvas_graph_patch targeting branchId=\"fork-alpha\"."
            .into(),
    );
    store
        .upsert_acp_session(&fork_card)
        .expect("seed fork session");

    let mut plain_card =
        make_acp_card("acp-plain-1", DEFAULT_CANVAS_ID, "Quick Q&A", "codex", &cwd);
    plain_card.auto_deliver_artifacts = false;
    plain_card.system_prompt = None;
    store
        .upsert_acp_session(&plain_card)
        .expect("seed plain session");

    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let mcp_url = format!("http://{addr}/mcp");
    let token = "tok-init-272".to_string();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        mcp_url.clone(),
        token.clone(),
    ));
    let server = McpServer::new(
        store.clone(),
        bus.clone(),
        dir.join("exports"),
        token.clone(),
    )
    .with_acp_pool(pool.clone());
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, build_mcp_router(server)).await;
    });

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {}
    });

    // 1. External direct client (no X-Pulse-Hub-Session-Id header) -> generic en-US instructions
    let ext_en = post_mcp_http(addr, &token, None, init_req.clone()).await;
    let ext_en_ins = ext_en["result"]["instructions"]
        .as_str()
        .expect("external instructions string");
    assert!(ext_en_ins.contains("Pulse Hub MCP Workspace"));
    assert!(ext_en_ins.contains("locale: en-US"));
    assert!(ext_en_ins.contains("canvas_deliver"));
    assert!(ext_en_ins.contains(MCP_SESSION_ID_HEADER));
    assert!(!ext_en_ins.contains("sessionId:"));
    assert!(!ext_en_ins.contains("canvasId:"));
    assert!(!ext_en_ins.contains("activeCanvasId:"));
    assert!(!has_cjk(ext_en_ins));

    // 2. Unknown header session ID -> identical session-agnostic instructions
    let unknown_resp = post_mcp_http(addr, &token, Some("acp-unknown-999"), init_req.clone()).await;
    assert_eq!(
        unknown_resp["result"]["instructions"].as_str(),
        Some(ext_en_ins)
    );

    // 3. Known sessions (with or without autoDeliver/systemPrompt) receive the SAME session-agnostic
    // instructions so shared-host engines never overwrite each other's instructions.md.
    let fork_en = post_mcp_http(addr, &token, Some("acp-fork-1"), init_req.clone()).await;
    let fork_en_ins = fork_en["result"]["instructions"]
        .as_str()
        .expect("fork instructions");
    assert_eq!(fork_en_ins, ext_en_ins);
    assert!(!fork_en_ins.contains("acp-fork-1"));
    assert!(!fork_en_ins.contains("[System Prompt]"));
    assert!(!fork_en_ins.contains("branchId=\"fork-alpha\""));

    let plain_en = post_mcp_http(addr, &token, Some("acp-plain-1"), init_req.clone()).await;
    assert_eq!(
        plain_en["result"]["instructions"].as_str(),
        Some(ext_en_ins)
    );

    // 4. Switch app locale to zh-CN dynamically -> subsequent initialize reflects zh-CN generically
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "work".into(),
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("switch to zh-CN");

    let ext_zh = post_mcp_http(addr, &token, None, init_req.clone()).await;
    let ext_zh_ins = ext_zh["result"]["instructions"]
        .as_str()
        .expect("zh external instructions");
    assert!(ext_zh_ins.contains("Pulse Hub MCP 工作台"));
    assert!(ext_zh_ins.contains("locale: zh-CN"));
    assert!(ext_zh_ins.contains("语言对齐（zh-CN）"));
    assert!(!ext_zh_ins.contains("sessionId:"));
    assert!(!ext_zh_ins.contains("canvasId:"));
    assert!(!ext_zh_ins.contains("activeCanvasId:"));

    let fork_zh = post_mcp_http(addr, &token, Some("acp-fork-1"), init_req).await;
    assert_eq!(fork_zh["result"]["instructions"].as_str(), Some(ext_zh_ins));

    handle.abort();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mcp_tools_auto_bind_calling_session_from_header_and_respect_explicit_overrides() {
    let dir = create_temp_dir("pulse-hub-mcp-header-binding");
    let cwd = dir.to_string_lossy().to_string();
    let (store, bus) = in_memory_bus();
    store
        .create_canvas("work", "Work Canvas")
        .expect("create work canvas");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: DEFAULT_CANVAS_ID.into(),
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("save settings");

    // Caller session lives on "work" canvas while active canvas is "default"
    let caller_card = make_acp_card("acp-caller", "work", "Caller Agent", "claude", &cwd);
    let explicit_card = make_acp_card(
        "acp-explicit",
        DEFAULT_CANVAS_ID,
        "Explicit Agent",
        "codex",
        &cwd,
    );
    store
        .upsert_acp_session(&caller_card)
        .expect("seed caller session");
    store
        .upsert_acp_session(&explicit_card)
        .expect("seed explicit session");

    // Distinct widgets on "default" vs "work" for canvas_context verification
    let default_widget = make_context_test_widget(
        "com.pulsehub.default-widget",
        "Default Widget",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    let work_widget = make_context_test_widget(
        "com.pulsehub.work-widget",
        "Work Widget",
        RendererKind::Schema,
        vec![],
        json!({}),
        None,
        true,
    );
    store
        .upsert_widget(&default_widget, 1000)
        .expect("widget 1");
    store.upsert_widget(&work_widget, 1000).expect("widget 2");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: default_widget.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout 1");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "work".into(),
            widget_id: work_widget.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout 2");

    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let mcp_url = format!("http://{addr}/mcp");
    let token = "tok-bind-272".to_string();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        mcp_url.clone(),
        token.clone(),
    ));
    let server = McpServer::new(
        store.clone(),
        bus.clone(),
        dir.join("exports"),
        token.clone(),
    )
    .with_acp_pool(pool.clone());
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, build_mcp_router(server)).await;
    });

    // --- 1. canvas_deliver: auto-binds sourceSessionId + caller's canvas when omitted or empty ---
    let deliver_auto = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "auto-bound-brief",
                    "kind": "rich",
                    "title": "Auto Bound Brief",
                    "sourceSessionId": "   ",
                    "content": {
                        "blocks": [{ "type": "kpi", "label": "Status", "value": "OK" }]
                    }
                }
            }
        }),
    )
    .await;
    let deliver_auto_sc = &deliver_auto["result"]["structuredContent"];
    assert_eq!(deliver_auto_sc["ok"], true);
    assert_eq!(deliver_auto_sc["canvasId"], "work");
    assert_eq!(deliver_auto_sc["sourceSessionId"], "acp-caller");
    let delivered_pkg = store
        .get_widget("com.pulsehub.artifact.auto-bound-brief")
        .expect("get widget")
        .expect("exists");
    assert_eq!(
        delivered_pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_session_id.as_deref()),
        Some("acp-caller")
    );

    // Explicit sourceSessionId overrides caller header
    let deliver_explicit = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "explicit-bound-brief",
                    "kind": "markdown",
                    "title": "Explicit Bound",
                    "sourceSessionId": "acp-explicit",
                    "content": "# Explicit"
                }
            }
        }),
    )
    .await;
    let deliver_exp_sc = &deliver_explicit["result"]["structuredContent"];
    assert_eq!(deliver_exp_sc["canvasId"], DEFAULT_CANVAS_ID);
    assert_eq!(deliver_exp_sc["sourceSessionId"], "acp-explicit");

    // --- 2. canvas_graph_patch: auto-binds sessionId & actor when omitted/empty ---
    let deliver_graph = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "header-graph",
                    "kind": "graph",
                    "title": "Header Graph",
                    "content": {}
                }
            }
        }),
    )
    .await;
    assert_eq!(deliver_graph["result"]["structuredContent"]["ok"], true);

    let patch_auto = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": {
                "name": "canvas_graph_patch",
                "arguments": {
                    "artifactId": "header-graph",
                    "sessionId": "",
                    "ops": [
                        { "op": "add_node", "id": "n1", "title": "Root", "status": "verified" }
                    ]
                }
            }
        }),
    )
    .await;
    assert_eq!(patch_auto["result"]["structuredContent"]["ok"], true);

    let patch_explicit = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 14,
            "method": "tools/call",
            "params": {
                "name": "canvas_graph_patch",
                "arguments": {
                    "artifactId": "header-graph",
                    "sessionId": "acp-explicit",
                    "ops": [
                        { "op": "add_node", "id": "n2", "title": "Branch", "status": "active" }
                    ]
                }
            }
        }),
    )
    .await;
    assert_eq!(patch_explicit["result"]["structuredContent"]["ok"], true);

    let graph_ops = store
        .resolve_branch_lineage_ops("header-graph", "main", None)
        .expect("graph ops");
    assert_eq!(graph_ops.len(), 2);
    assert_eq!(graph_ops[0].session_id.as_deref(), Some("acp-caller"));
    assert_eq!(graph_ops[0].actor.as_deref(), Some("Caller Agent"));
    assert_eq!(graph_ops[1].session_id.as_deref(), Some("acp-explicit"));
    assert_eq!(graph_ops[1].actor.as_deref(), Some("Explicit Agent"));

    // --- 3. acp_spawn: auto-binds parentSessionId & caller canvas when omitted/empty ---
    let spawn_auto = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 15,
            "method": "tools/call",
            "params": {
                "name": "acp_spawn",
                "arguments": {
                    "title": "Child Auto",
                    "engine": "claude",
                    "cwd": cwd,
                    "parentSessionId": ""
                }
            }
        }),
    )
    .await;
    let child_auto_sid = spawn_auto["result"]["structuredContent"]["sessionId"]
        .as_str()
        .expect("child auto sid");
    let child_auto_rec = store
        .get_acp_session(child_auto_sid)
        .expect("get child auto")
        .expect("exists");
    assert_eq!(
        child_auto_rec.parent_session_id.as_deref(),
        Some("acp-caller")
    );
    assert_eq!(child_auto_rec.canvas_id, "work");

    let spawn_explicit = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 16,
            "method": "tools/call",
            "params": {
                "name": "acp_spawn",
                "arguments": {
                    "title": "Child Explicit",
                    "engine": "codex",
                    "cwd": cwd,
                    "canvasId": DEFAULT_CANVAS_ID,
                    "parentSessionId": "acp-explicit"
                }
            }
        }),
    )
    .await;
    let child_exp_sid = spawn_explicit["result"]["structuredContent"]["sessionId"]
        .as_str()
        .expect("child exp sid");
    let child_exp_rec = store
        .get_acp_session(child_exp_sid)
        .expect("get child explicit")
        .expect("exists");
    assert_eq!(
        child_exp_rec.parent_session_id.as_deref(),
        Some("acp-explicit")
    );
    assert_eq!(child_exp_rec.canvas_id, DEFAULT_CANVAS_ID);

    // --- 4. canvas_context: defaults to caller session's canvas, respects explicit canvasId & external fallback ---
    let ctx_caller = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 17,
            "method": "tools/call",
            "params": { "name": "canvas_context", "arguments": {} }
        }),
    )
    .await;
    let ctx_caller_sc = &ctx_caller["result"]["structuredContent"];
    assert_eq!(ctx_caller_sc["canvasId"], "work");
    let work_ids: Vec<&str> = ctx_caller_sc["widgets"]
        .as_array()
        .expect("work widgets")
        .iter()
        .filter_map(|w| w["widgetId"].as_str())
        .collect();
    assert!(work_ids.contains(&"com.pulsehub.work-widget"));
    assert!(!work_ids.contains(&"com.pulsehub.default-widget"));

    // Explicit canvasId overrides caller's canvas
    let ctx_explicit = post_mcp_http(
        addr,
        &token,
        Some("acp-caller"),
        json!({
            "jsonrpc": "2.0",
            "id": 18,
            "method": "tools/call",
            "params": { "name": "canvas_context", "arguments": { "canvasId": DEFAULT_CANVAS_ID } }
        }),
    )
    .await;
    assert_eq!(
        ctx_explicit["result"]["structuredContent"]["canvasId"],
        DEFAULT_CANVAS_ID
    );

    // External caller (no session header) falls back to active canvas ("default")
    let ctx_external = post_mcp_http(
        addr,
        &token,
        None,
        json!({
            "jsonrpc": "2.0",
            "id": 19,
            "method": "tools/call",
            "params": { "name": "canvas_context", "arguments": {} }
        }),
    )
    .await;
    assert_eq!(
        ctx_external["result"]["structuredContent"]["canvasId"],
        DEFAULT_CANVAS_ID
    );

    // Unknown header session does NOT bind phantom sourceSessionId on direct handle_request
    let server_direct = McpServer::new(
        store.clone(),
        bus.clone(),
        dir.join("exports"),
        token.clone(),
    );
    let phantom_resp = server_direct
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(20)),
                method: "tools/call".into(),
                params: json!({
                    "name": "canvas_deliver",
                    "arguments": {
                        "artifactId": "phantom-check",
                        "kind": "markdown",
                        "title": "Phantom Check",
                        "content": "# No phantom"
                    }
                }),
            },
            McpRequestContext::with_session_id("acp-phantom-does-not-exist"),
        )
        .await;
    assert!(phantom_resp.error.is_none());
    let phantom_pkg = store
        .get_widget("com.pulsehub.artifact.phantom-check")
        .expect("get phantom")
        .expect("exists");
    assert_eq!(
        phantom_pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_session_id.as_deref()),
        None
    );

    handle.abort();
    let _ = std::fs::remove_dir_all(&dir);
}

fn write_prompt_and_mcp_probe_agent(
    dir: &std::path::Path,
    log_path: &std::path::Path,
    call_mcp_initialize: bool,
) -> PathBuf {
    let script_path = dir.join(if call_mcp_initialize {
        "mock-acp-with-mcp-init.mjs"
    } else {
        "mock-acp-delta-only.mjs"
    });
    let log_json = serde_json::to_string(&log_path.to_string_lossy().to_string()).expect("path");
    let script = format!(
        r#"import fs from 'node:fs';
import readline from 'node:readline';

const logFile = {log_json};
const callMcpInit = {call_mcp_initialize};
let turn = 0;
let sessionSeq = 0;

function send(obj) {{
  process.stdout.write(JSON.stringify(obj) + '\n');
}}

function appendLog(entry) {{
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\n', 'utf8');
}}

async function probeMcpInitialize(params) {{
  const server = (params?.mcpServers ?? [])[0];
  const headersObj = {{ 'Content-Type': 'application/json' }};
  for (const h of (server?.headers ?? [])) {{
    if (h?.name && h?.value) headersObj[h.name] = h.value;
  }}
  let instructions = null;
  if (callMcpInit && server?.url) {{
    const res = await fetch(server.url, {{
      method: 'POST',
      headers: headersObj,
      body: JSON.stringify({{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {{}} }}),
    }});
    const payload = await res.json();
    instructions = payload?.result?.instructions ?? null;
  }}
  return {{ headers: headersObj, instructions }};
}}

const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
rl.on('line', async (line) => {{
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

  if (method === 'session/new' || method === 'session/load') {{
    const probed = await probeMcpInitialize(params);
    const remoteSid = params?.sessionId ?? `remote-272-${{++sessionSeq}}`;
    appendLog({{
      event: method,
      remoteSessionId: remoteSid,
      sessionHeader: probed.headers['X-Pulse-Hub-Session-Id'] ?? null,
      instructions: probed.instructions,
    }});
    send({{
      jsonrpc: '2.0',
      id,
      result: {{ sessionId: remoteSid }},
    }});
    return;
  }}

  if (method === 'session/prompt') {{
    turn += 1;
    const text = (params?.prompt ?? [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    appendLog({{ event: 'prompt', turn, text }});
    send({{
      jsonrpc: '2.0',
      method: 'session/update',
      params: {{
        sessionId: params?.sessionId ?? 'remote-272-1',
        update: {{
          sessionUpdate: 'agent_message_chunk',
          content: {{ type: 'text', text: `ack-${{turn}}` }},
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
    std::fs::write(&script_path, script).expect("write mock agent");
    script_path
}

fn read_jsonl(log_path: &std::path::Path) -> Vec<Value> {
    std::fs::read_to_string(log_path)
        .expect("read log")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<Value>(l).expect("parse jsonl"))
        .collect()
}

#[test]
fn composable_delta_builder_handles_all_concurrent_state_changes_without_loss() {
    // 1. No changes -> None (zero injection)
    assert_eq!(
        build_acp_context_delta_prompt_for_locale(
            "work",
            Some("work"),
            "acp-delta",
            true,
            ResolvedLocale::EnUs,
            AcpContextDeltaFlags::default(),
        ),
        None
    );

    // 2. Canvas switch alone preserves autoDeliver=true (fixes hardcoded false bug)
    let canvas_only_on = build_acp_context_delta_prompt_for_locale(
        "work",
        Some("work"),
        "acp-delta",
        true,
        ResolvedLocale::EnUs,
        AcpContextDeltaFlags {
            canvas_changed: true,
            auto_deliver_changed: false,
            locale_changed: false,
        },
    )
    .expect("canvas delta");
    assert!(canvas_only_on.starts_with("[Pulse Hub Context]"));
    assert!(canvas_only_on.contains("canvasId: work"));
    assert!(canvas_only_on.contains("Auto-Deliver Canvas Artifacts remains ENABLED"));
    assert!(canvas_only_on.contains("sourceSessionId: \"acp-delta\""));

    // 3. Concurrent canvas + locale + autoDeliver OFF merges all three into one block
    let all_three = build_acp_context_delta_prompt_for_locale(
        "ops",
        Some("ops"),
        "acp-delta",
        false,
        ResolvedLocale::ZhCn,
        AcpContextDeltaFlags {
            canvas_changed: true,
            auto_deliver_changed: true,
            locale_changed: true,
        },
    )
    .expect("combined delta");
    assert_eq!(all_three.matches("[Pulse Hub Context]").count(), 1);
    assert!(all_three.contains("canvasId: ops"));
    assert!(all_three.contains("locale: zh-CN"));
    assert!(all_three.contains("画布已切换至 ops"));
    assert!(
        all_three.contains(build_auto_deliver_artifacts_disabled_notice(
            ResolvedLocale::ZhCn
        ))
    );
    assert!(all_three.contains(build_acp_locale_change_notice(ResolvedLocale::ZhCn)));

    let wrapped = format!("{all_three}\n\nUser request: 检查发布状态");
    assert_eq!(strip_injected_acp_prompt_context(&wrapped), "检查发布状态");
}

#[tokio::test]
async fn turns_live_canvas_and_concurrent_deltas_never_drop_changes_and_normal_turns_are_zero_prefix(
) {
    let dir = create_temp_dir("pulse-hub-turns-composable-delta");
    let log_path = dir.join("events.jsonl");
    let script = write_prompt_and_mcp_probe_agent(&dir, &log_path, false);
    let cwd = dir.to_string_lossy().to_string();

    let (store, bus) = in_memory_bus();
    store
        .create_canvas("work", "Work")
        .expect("create work canvas");
    store
        .create_canvas("ops", "Ops")
        .expect("create ops canvas");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: DEFAULT_CANVAS_ID.into(),
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("seed zh-CN");

    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:1/mcp".into(),
        "tok".into(),
    );
    pool.set_engine_command_override("claude", "node", vec![script.to_string_lossy().to_string()]);

    let mut card = make_acp_card(
        "acp-delta-live",
        DEFAULT_CANVAS_ID,
        "Delta Live",
        "claude",
        &cwd,
    );
    card.command = Some("node".into());
    card.args = vec![script.to_string_lossy().to_string()];
    card.auto_deliver_artifacts = true;
    store.upsert_acp_session(&card).expect("seed session");

    pool.register_session(AcpSessionSpec {
        session_id: card.session_id.clone(),
        canvas_id: card.canvas_id.clone(),
        engine: card.engine.clone(),
        title: card.title.clone(),
        command: card.command.clone(),
        args: card.args.clone(),
        cwd: card.cwd.clone(),
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: true,
        ..AcpSessionSpec::default()
    })
    .await;

    // Turn 1: initial zh-CN + autoDeliver ON
    pool.prompt_session("acp-delta-live", "第一轮任务")
        .await
        .expect("turn 1");

    // Turn 2: no changes -> raw text
    pool.prompt_session("acp-delta-live", "第二轮无变化")
        .await
        .expect("turn 2");

    // Live canvas switch only (autoDeliver stays ON!)
    pool.set_session_canvas("acp-delta-live", "work").await;
    pool.prompt_session("acp-delta-live", "切到 work 画布")
        .await
        .expect("turn 3");

    // Turn 4: no changes -> raw text
    pool.prompt_session("acp-delta-live", "第四轮无变化")
        .await
        .expect("turn 4");

    // Concurrent changes: canvas ("ops") + locale (en-US) + autoDeliver (OFF) all at once
    pool.set_session_canvas("acp-delta-live", "ops").await;
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: "ops".into(),
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("switch to en-US");
    pool.update_session_config(
        "acp-delta-live",
        AcpSessionConfigPatch {
            auto_deliver_artifacts: Some(false),
            ..AcpSessionConfigPatch::default()
        },
    )
    .await
    .expect("disable autoDeliver");
    pool.prompt_session("acp-delta-live", "Concurrent state change")
        .await
        .expect("turn 5");

    // Turn 6: no changes -> raw text
    pool.prompt_session("acp-delta-live", "Final plain turn")
        .await
        .expect("turn 6");

    let entries = read_jsonl(&log_path);
    let prompts: Vec<String> = entries
        .iter()
        .filter(|e| e["event"] == "prompt")
        .map(|e| e["text"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(prompts.len(), 6);

    // Turn 1: initial context
    assert!(prompts[0].starts_with("[Pulse Hub Context]"));
    assert!(prompts[0].contains("自动交付画布产物：已开启"));

    // Turn 2: zero prefix
    assert_eq!(prompts[1], "第二轮无变化");

    // Turn 3: canvas switch preserves autoDeliver ON (no hardcoded false regression!)
    assert!(prompts[2].starts_with("[Pulse Hub Context]"));
    assert!(prompts[2].contains("canvasId: work"));
    assert!(prompts[2].contains("画布已切换至 work"));
    assert!(prompts[2].contains("自动交付画布产物保持开启"));
    assert!(prompts[2].contains("sourceSessionId: \"acp-delta-live\""));
    assert_eq!(
        strip_injected_acp_prompt_context(&prompts[2]),
        "切到 work 画布"
    );

    // Turn 4: zero prefix
    assert_eq!(prompts[3], "第四轮无变化");

    // Turn 5: single combined delta containing canvas + autoDeliver OFF + locale en-US
    assert_eq!(prompts[4].matches("[Pulse Hub Context]").count(), 1);
    assert!(prompts[4].contains("canvasId: ops"));
    assert!(prompts[4].contains("locale: en-US"));
    assert!(prompts[4].contains("Canvas switched to ops."));
    assert!(
        prompts[4].contains(build_auto_deliver_artifacts_disabled_notice(
            ResolvedLocale::EnUs
        ))
    );
    assert!(prompts[4].contains(build_acp_locale_change_notice(ResolvedLocale::EnUs)));
    assert_eq!(
        strip_injected_acp_prompt_context(&prompts[4]),
        "Concurrent state change"
    );

    // Turn 6: zero prefix
    assert_eq!(prompts[5], "Final plain turn");

    // Verify clean timeline storage
    let timeline = pool
        .get_session_timeline("acp-delta-live")
        .await
        .expect("timeline");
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
            "第一轮任务",
            "第二轮无变化",
            "切到 work 画布",
            "第四轮无变化",
            "Concurrent state change",
            "Final plain turn",
        ]
    );

    let _ = pool.destroy_session("acp-delta-live").await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn e2e_acp_session_receives_mcp_instructions_dedupes_turn1_and_refreshes_on_load() {
    let dir = create_temp_dir("pulse-hub-e2e-mcp-instructions");
    let log_path = dir.join("e2e-events.jsonl");
    let script = write_prompt_and_mcp_probe_agent(&dir, &log_path, true);
    let cwd = dir.to_string_lossy().to_string();

    let (store, bus) = in_memory_bus();
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: DEFAULT_CANVAS_ID.into(),
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("seed en-US");

    let (listener, addr) = bind_local_listener(0).await.expect("bind loopback");
    let mcp_url = format!("http://{addr}/mcp");
    let token = "tok-e2e-272".to_string();
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        mcp_url.clone(),
        token.clone(),
    ));
    pool.set_engine_command_override("claude", "node", vec![script.to_string_lossy().to_string()]);
    let server = McpServer::new(
        store.clone(),
        bus.clone(),
        dir.join("exports"),
        token.clone(),
    )
    .with_acp_pool(pool.clone());
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, build_mcp_router(server)).await;
    });

    let mut card = make_acp_card(
        "acp-e2e-272",
        DEFAULT_CANVAS_ID,
        "E2E MCP Instructions",
        "claude",
        &cwd,
    );
    card.command = Some("node".into());
    card.args = vec![script.to_string_lossy().to_string()];
    card.auto_deliver_artifacts = true;
    card.system_prompt =
        Some("Role: Architecture Reviewer.\nAlways verify crate boundaries.".into());
    store.upsert_acp_session(&card).expect("seed session");

    pool.register_session(AcpSessionSpec {
        session_id: card.session_id.clone(),
        canvas_id: card.canvas_id.clone(),
        engine: card.engine.clone(),
        title: card.title.clone(),
        command: card.command.clone(),
        args: card.args.clone(),
        cwd: card.cwd.clone(),
        system_prompt: card.system_prompt.clone(),
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: true,
        ..AcpSessionSpec::default()
    })
    .await;

    // Turn 1: subprocess runs session/new -> calls MCP initialize with X-Pulse-Hub-Session-Id
    pool.prompt_session("acp-e2e-272", "Audit protocol crate")
        .await
        .expect("turn 1");

    // Turn 2: zero prefix
    pool.prompt_session("acp-e2e-272", "Check remaining warnings")
        .await
        .expect("turn 2");

    // Simulate app restart / disconnect + settings change to zh-CN before reconnect via session/load
    pool.disconnect_session("acp-e2e-272")
        .await
        .expect("disconnect");
    store
        .save_desktop_settings(
            &DesktopSettings {
                active_canvas_id: DEFAULT_CANVAS_ID.into(),
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("switch to zh-CN while disconnected");

    // Turn 3 after reconnect: session/load calls MCP initialize -> receives fresh zh-CN instructions,
    // and Turn 3 user prompt has zero redundant prefix!
    pool.prompt_session("acp-e2e-272", "继续复盘架构边界")
        .await
        .expect("turn 3");

    let entries = read_jsonl(&log_path);
    let session_new = entries
        .iter()
        .find(|e| e["event"] == "session/new")
        .expect("session/new event");
    assert_eq!(session_new["sessionHeader"], "acp-e2e-272");
    let init_ins_1 = session_new["instructions"]
        .as_str()
        .expect("session/new MCP instructions");
    assert!(init_ins_1.contains("Pulse Hub MCP Workspace"));
    assert!(init_ins_1.contains("locale: en-US"));
    assert!(!init_ins_1.contains("acp-e2e-272"));
    assert!(!init_ins_1.contains("[System Prompt]"));

    let session_load = entries
        .iter()
        .find(|e| e["event"] == "session/load")
        .expect("session/load event");
    assert_eq!(session_load["sessionHeader"], "acp-e2e-272");
    let init_ins_2 = session_load["instructions"]
        .as_str()
        .expect("session/load MCP instructions");
    assert!(init_ins_2.contains("locale: zh-CN"));
    assert!(!init_ins_2.contains("acp-e2e-272"));
    assert!(!init_ins_2.contains("[System Prompt]"));

    let prompts: Vec<String> = entries
        .iter()
        .filter(|e| e["event"] == "prompt")
        .map(|e| e["text"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(prompts.len(), 3);

    // Turn 1 ALWAYS injects concise [Pulse Hub Context], Auto-Deliver routing guidance, and
    // [System Prompt] even after MCP initialize (fixes engines like AGY that ignore initialize.instructions).
    assert!(prompts[0].starts_with("[Pulse Hub Context]"));
    assert!(prompts[0].contains("sessionId: acp-e2e-272"));
    assert!(prompts[0].contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert!(prompts[0].contains("Primary -> kind: \"rich\""));
    assert!(prompts[0].contains("[System Prompt]\nRole: Architecture Reviewer."));
    assert_eq!(
        strip_injected_acp_prompt_context(&prompts[0]),
        "Audit protocol crate"
    );

    // Turn 2: zero prefix when state did not change
    assert_eq!(prompts[1], "Check remaining warnings");

    // Turn 3 after session/load with locale changed to zh-CN: emits concise zh-CN locale delta
    assert!(prompts[2].starts_with("[Pulse Hub Context]"));
    assert!(prompts[2].contains("locale: zh-CN"));
    assert!(prompts[2].contains(build_acp_locale_change_notice(ResolvedLocale::ZhCn)));
    assert_eq!(
        strip_injected_acp_prompt_context(&prompts[2]),
        "继续复盘架构边界"
    );

    // 4. Shared-host multiplexing (#269): second session on the SAME shared host PID gets its own
    // distinct X-Pulse-Hub-Session-Id header, session-agnostic MCP instructions (preventing
    // instructions.md cross-session clobbering), and its own Turn 1 [System Prompt].
    let mut card_b = make_acp_card(
        "acp-e2e-272-b",
        DEFAULT_CANVAS_ID,
        "Shared Host Peer",
        "claude",
        &cwd,
    );
    card_b.command = Some("node".into());
    card_b.args = vec![script.to_string_lossy().to_string()];
    card_b.auto_deliver_artifacts = false;
    card_b.system_prompt = Some("Role: Security Auditor.".into());
    store
        .upsert_acp_session(&card_b)
        .expect("seed peer session");
    pool.register_session(AcpSessionSpec {
        session_id: card_b.session_id.clone(),
        canvas_id: card_b.canvas_id.clone(),
        engine: card_b.engine.clone(),
        title: card_b.title.clone(),
        command: card_b.command.clone(),
        args: card_b.args.clone(),
        cwd: card_b.cwd.clone(),
        system_prompt: card_b.system_prompt.clone(),
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        ..AcpSessionSpec::default()
    })
    .await;

    pool.prompt_session("acp-e2e-272-b", "Inspect auth headers")
        .await
        .expect("peer turn 1");

    assert_eq!(
        pool.active_host_count(),
        1,
        "both sessions should multiplex onto one shared engine host"
    );
    let pid_a = pool.session_host_pid("acp-e2e-272").await;
    let pid_b = pool.session_host_pid("acp-e2e-272-b").await;
    assert!(pid_a.is_some() && pid_a == pid_b);

    let entries_after_peer = read_jsonl(&log_path);
    let peer_new = entries_after_peer
        .iter()
        .find(|e| e["event"] == "session/new" && e["sessionHeader"] == "acp-e2e-272-b")
        .expect("peer session/new with distinct X-Pulse-Hub-Session-Id header");
    let peer_ins = peer_new["instructions"]
        .as_str()
        .expect("peer MCP instructions");
    assert_eq!(peer_ins, init_ins_2);
    assert!(!peer_ins.contains("acp-e2e-272-b"));
    assert!(!peer_ins.contains("[System Prompt]"));

    let peer_prompt = entries_after_peer
        .iter()
        .rfind(|e| e["event"] == "prompt")
        .and_then(|e| e["text"].as_str())
        .expect("peer prompt");
    assert!(peer_prompt.contains("sessionId: acp-e2e-272-b"));
    assert!(peer_prompt.contains("[System Prompt]\nRole: Security Auditor."));
    assert!(!peer_prompt.contains("自动交付画布产物：已开启"));
    assert_eq!(
        strip_injected_acp_prompt_context(peer_prompt),
        "Inspect auth headers"
    );

    let _ = pool.destroy_session("acp-e2e-272").await;
    let _ = pool.destroy_session("acp-e2e-272-b").await;
    handle.abort();
    let _ = std::fs::remove_dir_all(&dir);
}
