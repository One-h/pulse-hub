mod common;

use agent_workspace::{
    build_observer_incremental_prompt, format_observer_delta_entries,
    format_observer_delta_entries_with_budget, shorten_head_tail, AcpSessionPool,
    MAX_OBSERVER_DELTA_CHARS, OBSERVER_ROTATION_CHAR_THRESHOLD,
};
use common::{create_temp_dir, make_node_session_spec, spawn_mcp_http_server, wait_until};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{
    is_acp_observer_session_id, AcpSessionStatus, AcpTimelineEntry, AcpTimelineMessageKind,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::{
    CanvasObserverSettings, DesktopSettings, LocalePreference, ResolvedLocale,
};
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

fn make_entry(seq: u64, kind: AcpTimelineMessageKind) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: format!("entry-{seq}"),
        seq,
        kind,
        text: None,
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
        ts: seq as i64 * 1000,
    }
}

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

#[test]
fn shorten_head_tail_preserves_newlines_keeps_35_65_split_and_handles_utf8_safely() {
    let multiline = "HEAD_LINE_1\nHEAD_LINE_2\n中文字段边界🚀测试\n".repeat(40)
        + "TAIL_IMPORTANT_ERROR: assert_eq failed at line 99\nEXIT_CODE=1";

    let short = shorten_head_tail("line1\nline2\nline3", 50);
    assert_eq!(short, "line1\nline2\nline3");

    for cap in [24, 50, 200, 600] {
        let out = shorten_head_tail(&multiline, cap);
        assert!(
            out.chars().count() <= cap,
            "cap={cap} exceeded: got {} chars",
            out.chars().count()
        );
    }

    let trimmed = shorten_head_tail(&multiline, 400);
    assert!(trimmed.starts_with("HEAD_LINE_1\nHEAD_LINE_2\n"));
    assert!(trimmed.ends_with("TAIL_IMPORTANT_ERROR: assert_eq failed at line 99\nEXIT_CODE=1"));
    assert!(
        trimmed.contains("chars omitted"),
        "expected omission marker with char count, got:\n{trimmed}"
    );
    assert!(
        trimmed.contains('\n'),
        "expected original newline structure preserved"
    );

    // Verify 35% head / 65% tail ratio on retained content.
    let marker_start = trimmed.find("\n… (").expect("marker start");
    let marker_end =
        trimmed.find("chars omitted) …\n").expect("marker end") + "chars omitted) …\n".len();
    let head_count = trimmed[..marker_start].chars().count();
    let tail_count = trimmed[marker_end..].chars().count();
    let retained = head_count + tail_count;
    let tail_ratio = (tail_count as f64) / (retained as f64);
    assert!(
        (0.62..=0.68).contains(&tail_ratio),
        "expected ~65% tail retention, got head={head_count}, tail={tail_count}, ratio={tail_ratio:.3}"
    );

    // Pure multi-byte Chinese + 4-byte emoji stress test across every character boundary.
    let cjk_emoji = "核心结论：修复内存泄漏🚀与并发竞态🔥\n".repeat(50);
    for cap in 1..=80 {
        let res = shorten_head_tail(&cjk_emoji, cap);
        assert!(res.chars().count() <= cap);
    }
}

#[test]
fn terminal_final_answer_over_4000_chars_with_markdown_table_is_preserved_100_percent() {
    let mut final_md = String::from(
        "## 最终代码评审结论（PR #348）\n\n\
         | 编号 | 严重度 | 问题 | 影响范围 |\n\
         | --- | --- | --- | --- |\n\
         | F-01 | P0 | 终态结论被 360 字符压扁截断 | 观察者卡片丢失 P0/P1 根因与表结构 |\n\
         | F-02 | P1 | Tool 输出仅保留头部 | 尾部测试报错被丢弃 |\n\n",
    );
    for idx in 1..=80 {
        final_md.push_str(&format!(
            "- 发现项 #{idx:02}：P1 细节说明，验证多段 Markdown 换行与中文表格在 4000+ 字符下完整保留。\n"
        ));
    }
    final_md.push_str("\n### 下一步动作\n1. 合入预算裁剪\n2. 启用长会话轮换\nFINAL_TAIL_ANCHOR_OK");
    assert!(
        final_md.chars().count() > 4_000,
        "test fixture must exceed 4000 chars, got {}",
        final_md.chars().count()
    );

    let mut assistant = make_entry(10, AcpTimelineMessageKind::Assistant);
    assistant.text = Some(final_md.clone());

    let formatted = format_observer_delta_entries(&[assistant], true, &[]);
    assert!(formatted.contains("[FINAL ANSWER]"));
    assert!(
        formatted.contains(&final_md),
        "terminal FINAL ANSWER must be preserved 100% verbatim without 360-char truncation or flattening"
    );
    assert!(!formatted.contains("chars omitted"));

    // Extreme > 20,000 char single FINAL ANSWER falls back to safe head/tail capping.
    let huge_final = format!("HEADER\n{}\nTAIL_ANCHOR_20K", "详".repeat(22_000));
    let mut huge_entry = make_entry(11, AcpTimelineMessageKind::Assistant);
    huge_entry.text = Some(huge_final);
    let capped = format_observer_delta_entries(&[huge_entry], true, &[]);
    assert!(capped.chars().count() <= MAX_OBSERVER_DELTA_CHARS);
    assert!(capped.contains("HEADER"));
    assert!(capped.contains("TAIL_ANCHOR_20K"));
    assert!(capped.contains("chars omitted"));
}

#[test]
fn three_tier_budget_protects_final_answer_and_story_over_early_tool_logs() {
    assert_eq!(MAX_OBSERVER_DELTA_CHARS, 24_000);

    let mut entries = Vec::new();
    let mut user = make_entry(1, AcpTimelineMessageKind::User);
    user.text = Some("USER_PRIMARY_GOAL: Audit PR #348 and report all P0/P1 findings.".into());
    entries.push(user);

    for i in 0..24 {
        let mut tool = make_entry(2 + i, AcpTimelineMessageKind::Tool);
        tool.title = Some(format!("bash_step_{i:02}"));
        tool.status = Some("completed".into());
        tool.raw_output = Some(json!(format!(
            "TOOL_LOG_{i:02}_START\n{}\nTOOL_LOG_{i:02}_END",
            "x".repeat(1_200)
        )));
        entries.push(tool);
    }

    let mut mid_assistant = make_entry(30, AcpTimelineMessageKind::Assistant);
    mid_assistant.text = Some(format!(
        "INTERMEDIATE_STORY_FINDING:\n{}\nINTERMEDIATE_END",
        "阶段性定位结论与根因分析\n".repeat(100)
    ));
    entries.push(mid_assistant);

    let mut err = make_entry(31, AcpTimelineMessageKind::Error);
    err.error_summary = Some("CRITICAL_ERROR_TIER1: build failed in module X".into());
    entries.push(err);

    for i in 24..28 {
        let mut tool = make_entry(32 + (i - 24), AcpTimelineMessageKind::Tool);
        tool.title = Some(format!("bash_step_{i:02}"));
        tool.status = Some("completed".into());
        tool.raw_output = Some(json!(format!(
            "LATEST_TOOL_{i:02}_HEAD\n{}\nLATEST_TOOL_{i:02}_TAIL",
            "y".repeat(1_200)
        )));
        entries.push(tool);
    }

    let final_answer_body = format!(
        "## FINAL_CONCLUSION_HEAD\n| Sev | Summary |\n|---|---|\n| P0 | Root cause confirmed |\n{}\nFINAL_CONCLUSION_TAIL_OK",
        "最终结论明细行\n".repeat(260)
    );
    let mut final_assistant = make_entry(40, AcpTimelineMessageKind::Assistant);
    final_assistant.text = Some(final_answer_body.clone());
    entries.push(final_assistant);

    let out = format_observer_delta_entries(&entries, true, &[]);
    assert!(
        out.chars().count() <= MAX_OBSERVER_DELTA_CHARS,
        "output exceeded 24,000 char budget: {}",
        out.chars().count()
    );
    assert!(
        out.contains(&final_answer_body),
        "Tier 1 FINAL ANSWER must be 100% preserved"
    );
    assert!(
        out.contains("CRITICAL_ERROR_TIER1"),
        "Tier 1 Error must be preserved"
    );
    assert!(
        out.contains("USER_PRIMARY_GOAL"),
        "Tier 2 User prompt must be prioritized over early tool logs"
    );
    assert!(
        out.contains("INTERMEDIATE_STORY_FINDING"),
        "Tier 2 intermediate Assistant story must be prioritized over early tool logs"
    );
    assert!(
        out.contains("… earlier activity left out …"),
        "expected omission marker for dropped early tool activity"
    );
    assert!(
        !out.contains("TOOL_LOG_00_START"),
        "earliest routine tool output should be dropped when budget is exceeded"
    );
    assert!(
        out.contains("LATEST_TOOL_27_TAIL"),
        "latest tool activity tail should be kept"
    );

    // Also verify Tier 2 priority half vs Tier 3 under tight custom budget when both compete.
    let mut compete_entries = Vec::new();
    for i in 0..6 {
        let mut mid = make_entry(100 + i, AcpTimelineMessageKind::Assistant);
        mid.text = Some(format!("STORY_PART_{i}: {}", "S".repeat(1_500)));
        compete_entries.push(mid);
    }
    for i in 0..6 {
        let mut tool = make_entry(110 + i, AcpTimelineMessageKind::Tool);
        tool.title = Some(format!("cmd_{i}"));
        tool.status = Some("completed".into());
        tool.raw_output = Some(json!(format!("ACT_PART_{i}: {}", "T".repeat(1_200))));
        compete_entries.push(tool);
    }
    let mut fin = make_entry(120, AcpTimelineMessageKind::Assistant);
    fin.text = Some(format!("FINAL_PART: {}", "F".repeat(1_000)));
    compete_entries.push(fin);

    let tight = format_observer_delta_entries_with_budget(&compete_entries, true, &[], 6_000);
    assert!(tight.chars().count() <= 6_000);
    assert!(tight.contains("FINAL_PART:"));
    assert!(tight.contains("STORY_PART_5:"));
    assert!(tight.contains("ACT_PART_5:"));
}

#[test]
fn silent_write_tools_omit_success_output_keep_failure_tail_and_redact_secrets_before_truncation() {
    let secret = "sk-vault-super-secret-token-445566";
    let secrets = vec![secret.to_string()];

    // 1. Silent write/edit tools in completed state omit redundant output.
    let mut ok_write = make_entry(1, AcpTimelineMessageKind::Tool);
    ok_write.title = Some("write_file".into());
    ok_write.status = Some("completed".into());
    ok_write.raw_input = Some(json!({
        "path": "src/main.rs",
        "content": format!("fn main() {{ let tok = \"{secret}\"; }}\n{}", "a".repeat(500))
    }));
    ok_write.raw_output = Some(json!("REDUNDANT_WRITE_SUCCESS_PAYLOAD_SHOULD_NOT_APPEAR"));

    let mut ok_edit = make_entry(2, AcpTimelineMessageKind::Tool);
    ok_edit.title = Some("Edit".into());
    ok_edit.status = Some("completed".into());
    ok_edit.raw_output = Some(json!("REDUNDANT_EDIT_DIFF_SHOULD_NOT_APPEAR"));

    let mut ok_todo = make_entry(3, AcpTimelineMessageKind::Tool);
    ok_todo.title = Some("TodoWrite".into());
    ok_todo.status = Some("completed".into());
    ok_todo.raw_output = Some(json!("REDUNDANT_TODO_JSON_SHOULD_NOT_APPEAR"));

    // 2. Silent write tool in failed state preserves trailing error output (and redacts secrets!).
    let mut fail_write = make_entry(4, AcpTimelineMessageKind::Tool);
    fail_write.title = Some("edit_file".into());
    fail_write.status = Some("failed".into());
    fail_write.raw_output = Some(json!(format!(
        "Attempted edit with Bearer {secret}\n{}\nTRAILING_PERMISSION_DENIED_ERROR",
        "log line\n".repeat(300)
    )));

    // 3. Regular tool & assistant with secret placed right across cut region.
    let mut cmd_tool = make_entry(5, AcpTimelineMessageKind::Tool);
    cmd_tool.title = Some("run_tests".into());
    cmd_tool.status = Some("completed".into());
    cmd_tool.raw_output = Some(json!(format!(
        "HEAD_SECRET={secret}\n{}\nMID_SECRET={secret}\n{}\nTAIL_SECRET={secret}_FINAL_OK",
        "m".repeat(1_200),
        "n".repeat(1_200)
    )));

    let formatted = format_observer_delta_entries(
        &[ok_write, ok_edit, ok_todo, fail_write, cmd_tool],
        false,
        &secrets,
    );

    assert!(formatted.contains("[seq=1 Tool: write_file (completed)] target=src/main.rs"));
    assert!(!formatted.contains("REDUNDANT_WRITE_SUCCESS_PAYLOAD_SHOULD_NOT_APPEAR"));
    assert!(!formatted.contains("REDUNDANT_EDIT_DIFF_SHOULD_NOT_APPEAR"));
    assert!(!formatted.contains("REDUNDANT_TODO_JSON_SHOULD_NOT_APPEAR"));
    assert!(formatted.contains("TRAILING_PERMISSION_DENIED_ERROR"));
    assert!(formatted.contains("_FINAL_OK"));
    assert!(
        !formatted.contains(secret),
        "secret plaintext must be redacted before truncation:\n{formatted}"
    );
}

#[test]
fn bilingual_terminal_prompts_require_final_answer_distillation_and_checked_checklists() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let prompt = build_observer_incremental_prompt(
            "acp-348",
            "default",
            "done",
            10,
            15,
            "- artifactId=\"brief\" kind=rich title=\"Audit\" v1",
            "[seq=14 Tool: cargo_test (completed)] ok\n\n[seq=15 Assistant] ## Summary\n- P0 fixed",
            2,
            4,
            true,
            locale,
        );

        assert!(
            prompt.contains("[FINAL ANSWER]"),
            "terminal prompt must tag [FINAL ANSWER] for {:?}:\n{prompt}",
            locale
        );
        assert!(
            prompt.contains("FINAL ANSWER"),
            "terminal prompt must reference FINAL ANSWER for {:?}:\n{prompt}",
            locale
        );
        assert!(
            prompt.contains("checked: true"),
            "terminal prompt must enforce checked: true for {:?}:\n{prompt}",
            locale
        );
        assert!(
            prompt.contains("table")
                && prompt.contains("callout")
                && prompt.contains("checklist")
                && prompt.contains("sketch"),
            "terminal prompt must encourage mixed block formatting for {:?}:\n{prompt}",
            locale
        );

        match locale {
            ResolvedLocale::ZhCn => {
                assert!(prompt.contains("终态收尾刷新"));
                assert!(prompt.contains("用户只看这张画布卡片、不翻聊天记录，也能完整读懂最终结论"));
            }
            ResolvedLocale::EnUs => {
                assert!(prompt.contains("FINAL WRAP-UP"));
                assert!(
                    !prompt
                        .chars()
                        .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                    "en-US terminal prompt must contain zero CJK characters:\n{prompt}"
                );
            }
        }
    }
}

async fn assert_observer_rotation_for_locale(locale_pref: LocalePreference) {
    const TEST_ROTATION_THRESHOLD: usize = 7_000;
    let tmp = create_temp_dir("pulse-hub-obs-rotation");
    let obs_log_path = tmp.join("obs-rotation.jsonl");

    let long_final_answer = format!(
        "## PR Review Findings\n| ID | Sev | Detail |\n|---|---|---|\n| P0-1 | P0 | Budget preserved |\n{}\nFINAL_REVIEW_COMPLETE_TOKEN",
        "Detailed verification bullet point for Turn 1 review.\n".repeat(120)
    );

    let main_agent_js = format!(
        r#"
const readline = require('readline');
const rl = readline.createInterface({{ input: process.stdin }});
const finalAnswer = {final_answer};
let turn = 0;
rl.on('line', async (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: false }} }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'main-rot-1' }} }}) + '\n');
  }} else if (msg.method === 'session/prompt') {{
    turn++;
    for (let i = 1; i <= 4; i++) {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', method: 'session/update',
        params: {{
          sessionId: 'main-rot-1',
          update: {{
            sessionUpdate: 'tool_call',
            toolCallId: 't-' + turn + '-' + i,
            title: 'Inspect turn ' + turn + ' step ' + i,
            kind: 'read',
            status: 'in_progress'
          }}
        }}
      }}) + '\n');
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', method: 'session/update',
        params: {{
          sessionId: 'main-rot-1',
          update: {{
            sessionUpdate: 'tool_call_update',
            toolCallId: 't-' + turn + '-' + i,
            title: 'Inspect turn ' + turn + ' step ' + i,
            status: 'completed',
            rawOutput: 'TURN_' + turn + '_STEP_' + i + '_OK'
          }}
        }}
      }}) + '\n');
      await new Promise((r) => setTimeout(r, 25));
    }}
    const reply = turn === 1 ? finalAnswer : 'TURN_2_DONE_SUMMARY';
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0', method: 'session/update',
      params: {{ sessionId: 'main-rot-1', update: {{ sessionUpdate: 'agent_message_chunk', content: {{ type: 'text', text: reply }} }} }}
    }}) + '\n');
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
  }}
}});
"#,
        final_answer = serde_json::to_string(&long_final_answer).expect("json")
    );

    let obs_agent_js = format!(
        r#"
const fs = require('fs');
const readline = require('readline');
const obsLog = {obs_log};
let mcpUrl = '';
let mcpHeaders = {{}};
let sessionNewCount = 0;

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

const rl = readline.createInterface({{ input: process.stdin }});
rl.on('line', async (line) => {{
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, agentCapabilities: {{ loadSession: false }} }} }}) + '\n');
  }} else if (msg.method === 'session/new') {{
    sessionNewCount++;
    const srv = (msg.params?.mcpServers || [])[0] || {{}};
    mcpUrl = srv.url || '';
    for (const h of (srv.headers || [])) {{
      mcpHeaders[h.name] = h.value;
    }}
    appendLog({{ type: 'session_new', count: sessionNewCount, observerSessionId: mcpHeaders['X-Pulse-Hub-Session-Id'] }});
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: 'obs-rot-' + sessionNewCount }} }}) + '\n');
  }} else if (msg.method === 'session/prompt') {{
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('\n');
    appendLog({{ type: 'prompt', sessionNewCount, observerSessionId: mcpHeaders['X-Pulse-Hub-Session-Id'], text }});
    if (sessionNewCount === 1 && mcpUrl && text.includes('FINAL_REVIEW_COMPLETE_TOKEN')) {{
      await callMcp('canvas_deliver', {{
        artifactId: 'obs-brief-348',
        kind: 'rich',
        title: 'PR Review Brief',
        content: {{
          blocks: [
            {{
              type: 'sketch',
              id: 'sketch-main',
              layout: 'stack',
              shapes: [
                {{ id: 'conclusion', kind: 'rect', label: 'Conclusion', text: 'P0 fixed', color: 'green', fill: true }}
              ]
            }}
          ]
        }}
      }});
    }}
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}) + '\n');
  }}
}});
"#,
        obs_log = serde_json::to_string(&obs_log_path.to_string_lossy().to_string()).expect("json")
    );

    let (store, bus) = build_bus_with_secret("ROT_SECRET", "sk-rot-secret-12345");
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: locale_pref,
                auto_deliver_canvas_artifacts: true,
                canvas_observer: CanvasObserverSettings {
                    enabled: true,
                    engine: Some("codex".into()),
                    model: None,
                    thought_level: None,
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
        spawn_mcp_http_server(store.clone(), bus.clone(), export_dir, "rot-tok".into()).await;
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        format!("http://{addr}/mcp"),
        "rot-tok".into(),
    ));
    // Trigger rotation cleanly after Turn 1's >7,000-char prompt while leaving ample headroom
    // for Turn 2 in both zh-CN (~2,400 chars) and en-US (~3,900 chars).
    pool.set_observer_rotation_char_threshold_for_test(TEST_ROTATION_THRESHOLD);
    pool.set_engine_command_override("claude", "node", vec!["-e".into(), main_agent_js]);
    pool.set_engine_command_override("codex", "node", vec!["-e".into(), obs_agent_js]);

    let mut card = common::make_acp_card(
        "acp-rot-main",
        DEFAULT_CANVAS_ID,
        "Rotation Test",
        "claude",
        tmp.to_str().expect("tmp"),
    );
    card.command = None;
    card.args.clear();
    card.auto_deliver_artifacts = true;
    store.upsert_acp_session(&card).expect("upsert");
    let mut spec = make_node_session_spec(
        "acp-rot-main",
        "claude",
        "Rotation Test",
        tmp.to_str().expect("tmp"),
        "",
    );
    spec.command = None;
    spec.args.clear();
    spec.auto_deliver_artifacts = true;
    pool.register_session(spec).await;

    // Turn 1: exceeds rotation threshold -> finishes cleanly without interrupting in-flight refresh.
    pool.send_prompt("acp-rot-main", "Turn 1 review", None)
        .await
        .expect("turn 1");

    let mut t1_diag = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    loop {
        let main_done = pool
            .session_status("acp-rot-main")
            .await
            .is_some_and(|s| s.status == AcpSessionStatus::Done);
        let snap = pool.get_observer_status_snapshot("acp-rot-main");
        let obs_ready = snap
            .as_ref()
            .is_some_and(|s| s.status == "idle" && s.pending_rotation && s.rotation_count == 0);
        let obs_raw = std::fs::read_to_string(&obs_log_path).unwrap_or_default();
        if main_done && obs_ready && obs_raw.contains("FINAL_REVIEW_COMPLETE_TOKEN") {
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            t1_diag = format!(
                "locale={locale_pref:?}, main_done={main_done}, snap={snap:?}, obs_raw=\n{obs_raw}"
            );
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    assert!(t1_diag.is_empty(), "turn 1 observer timed out: {t1_diag}");

    let snap_after_t1 = pool
        .get_observer_status_snapshot("acp-rot-main")
        .expect("snapshot after t1");
    assert!(
        snap_after_t1.cumulative_prompt_chars >= TEST_ROTATION_THRESHOLD,
        "locale={locale_pref:?} turn 1 cumulative_prompt_chars={}",
        snap_after_t1.cumulative_prompt_chars
    );
    assert!(snap_after_t1.estimated_tokens > 0);
    assert!(snap_after_t1.pending_rotation);
    assert_eq!(snap_after_t1.rotation_count, 0);
    // Independent codex observer host must be shut down on sleep (only main claude host remains).
    wait_until(
        Duration::from_secs(4),
        Duration::from_millis(25),
        "idle observer host shuts down after turn 1 sleep",
        || {
            let pool = Arc::clone(&pool);
            async move { pool.active_host_count() == 1 }
        },
    )
    .await;

    // Turn 2: rotates BEFORE starting Turn 2, receives fresh system prompt + existing_artifacts_summary.
    pool.send_prompt("acp-rot-main", "Turn 2 follow-up", None)
        .await
        .expect("turn 2");

    let mut t2_diag = String::new();
    let deadline_t2 = tokio::time::Instant::now() + Duration::from_secs(8);
    loop {
        let main_done = pool
            .session_status("acp-rot-main")
            .await
            .is_some_and(|s| s.status == AcpSessionStatus::Done);
        let snap = pool.get_observer_status_snapshot("acp-rot-main");
        let obs_idle = snap
            .as_ref()
            .is_some_and(|s| s.status == "idle" && s.rotation_count == 1 && !s.pending_rotation);
        let obs_raw = std::fs::read_to_string(&obs_log_path).unwrap_or_default();
        if main_done && obs_idle && obs_raw.contains("TURN_2_DONE_SUMMARY") {
            break;
        }
        if tokio::time::Instant::now() >= deadline_t2 {
            t2_diag = format!(
                "locale={locale_pref:?}, main_done={main_done}, snap={snap:?}, obs_raw=\n{obs_raw}"
            );
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    assert!(t2_diag.is_empty(), "turn 2 observer timed out: {t2_diag}");

    let snap_after_t2 = pool
        .get_observer_status_snapshot("acp-rot-main")
        .expect("snapshot after t2");
    assert_eq!(snap_after_t2.rotation_count, 1);
    assert!(!snap_after_t2.pending_rotation);
    assert!(
        snap_after_t2.cumulative_prompt_chars > 0
            && snap_after_t2.cumulative_prompt_chars < TEST_ROTATION_THRESHOLD,
        "locale={locale_pref:?} expected Turn 2 cumulative_prompt_chars within (0, {TEST_ROTATION_THRESHOLD}), got {}",
        snap_after_t2.cumulative_prompt_chars
    );
    assert!(snap_after_t2.observer_session_id.ends_with("-r1"));
    assert!(is_acp_observer_session_id(
        &snap_after_t2.observer_session_id
    ));

    let raw_log = std::fs::read_to_string(&obs_log_path).expect("obs log");
    let entries: Vec<Value> = raw_log
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("json line"))
        .collect();

    let session_news: Vec<&Value> = entries
        .iter()
        .filter(|e| e["type"] == "session_new")
        .collect();
    assert_eq!(
        session_news.len(),
        2,
        "expected fresh session/new after rotation"
    );
    assert_eq!(
        session_news[1]["observerSessionId"],
        json!("acp-observer-acp-rot-main-r1")
    );

    let turn2_first_prompt = entries
        .iter()
        .find(|e| {
            e["type"] == "prompt" && e["observerSessionId"] == json!("acp-observer-acp-rot-main-r1")
        })
        .and_then(|e| e["text"].as_str())
        .expect("turn 2 prompt");
    assert!(
        turn2_first_prompt.contains("observer-acp-rot-main")
            && turn2_first_prompt.contains("[CANONICAL OBSERVER BOARD]")
            && turn2_first_prompt.contains("sketch-main"),
        "rotated observer session must seamlessly receive canonical existing_artifacts_summary:\n{turn2_first_prompt}"
    );
    assert!(
        turn2_first_prompt.contains("Pulse Hub Sidecar Visual Observer")
            || turn2_first_prompt.contains("Pulse Hub 伴随绘图观察者"),
        "rotated observer session must receive fresh system prompt"
    );

    // Independent codex observer host must shut down on sleep after Turn 2 too.
    wait_until(
        Duration::from_secs(4),
        Duration::from_millis(25),
        "idle observer host shuts down after turn 2 sleep",
        || {
            let pool = Arc::clone(&pool);
            async move { pool.active_host_count() == 1 }
        },
    )
    .await;

    // Shutdown everything and verify 0 external processes remain.
    pool.shutdown_all_hosts().await;
    assert_eq!(pool.active_host_count(), 0);
    pool.shutdown_all().await;
    mcp_handle.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn observer_rotates_cleanly_at_next_turn_boundary_and_leaks_zero_idle_processes() {
    assert_eq!(OBSERVER_ROTATION_CHAR_THRESHOLD, 180_000);

    // Explicitly verify both System default and en-US (where prompts are longer in characters).
    for locale_pref in [LocalePreference::System, LocalePreference::EnUs] {
        assert_observer_rotation_for_locale(locale_pref).await;
    }
}
