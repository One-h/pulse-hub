mod common;

use agent_workspace::{
    build_acp_auto_deliver_delta_prompt_for_locale,
    build_acp_context_prompt_with_options_for_locale,
    build_acp_initial_wire_prompt_with_options_for_locale, build_acp_locale_change_notice,
    build_acp_locale_delta_prompt, build_auto_deliver_artifacts_disabled_notice,
    build_auto_deliver_artifacts_guidance_for_locale, build_default_acp_context_prompt_for_locale,
    AcpSessionConfigPatch, AcpSessionPool, AcpSessionSpec, JsonRpcRequest, McpServer,
};
use common::{call_mcp_tool, create_temp_dir, in_memory_bus, structured_content};
use hub_contracts::acp::{strip_injected_acp_prompt_context, AcpPermissionMode, AcpTimelineItem};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::desktop::{DesktopSettings, LocalePreference, ResolvedLocale};
use hub_contracts::ipc::AcpTimelineItemRecord;
use serde_json::{json, Value};
use std::path::PathBuf;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

fn write_prompt_capture_mock_agent(dir: &std::path::Path, log_path: &std::path::Path) -> PathBuf {
    let script_path = dir.join("mock-locale-sync-acp.mjs");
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
      result: {{ sessionId: 'remote-locale-sync-1' }},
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
        sessionId: params?.sessionId ?? 'remote-locale-sync-1',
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
            let v: Value = serde_json::from_str(l).expect("parse prompt log line");
            v["text"].as_str().unwrap_or_default().to_string()
        })
        .collect()
}

fn has_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

#[test]
fn context_prompt_and_guidance_align_with_resolved_locale_within_budget() {
    let required_tokens = [
        "sourceSessionId: \"acp-245\"",
        "canvas_deliver",
        "canvas_graph_patch",
        "kind: \"rich\"",
        "kind: \"graph\"",
        "kind: \"html\"",
        "kind: \"pr\"",
        "kind: \"markdown\"",
        "timeline",
        "progress",
        "checklist",
        "status_grid",
        "verified",
        "rejected",
        "fileRef",
        "evidence",
        "kpi",
        "bar_chart",
        "table",
        "sparkline",
        "media_compare",
        "slider",
        "gallery",
        "decided",
        "tabs",
    ];

    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let base = build_default_acp_context_prompt_for_locale(
            "github-dev-flow",
            Some("default"),
            "acp-245",
            locale,
        );
        assert!(
            base.lines().count() <= 3,
            "default context for {} must be <= 3 lines:\n{base}",
            locale.as_str()
        );
        assert!(base.contains(&format!(
            "canvasId: github-dev-flow | activeCanvasId: default | sessionId: acp-245 | locale: {}",
            locale.as_str()
        )));

        let guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-245", locale);
        for token in required_tokens {
            assert!(
                guidance.contains(token),
                "{} guidance missing '{token}':\n{guidance}",
                locale.as_str()
            );
        }
        assert!(
            guidance.chars().count() <= 1100,
            "{} guidance exceeded 1100-char budget (got {} chars):\n{guidance}",
            locale.as_str(),
            guidance.chars().count()
        );
        for negative in [
            "do NOT",
            "DO NOT",
            "NEVER",
            "FORBIDDEN",
            "Anti-noise boundary",
        ] {
            assert!(
                !guidance.contains(negative),
                "{} guidance should stay positive without '{negative}':\n{guidance}",
                locale.as_str()
            );
        }

        match locale {
            ResolvedLocale::ZhCn => {
                assert!(guidance.contains("自动交付画布产物：已开启"));
                assert!(guidance.contains("语言对齐（zh-CN）"));
                assert!(guidance.contains("直接用文本回复"));
                assert!(has_cjk(&guidance));
            }
            ResolvedLocale::EnUs => {
                assert!(guidance.contains("Auto-Deliver Canvas Artifacts: ENABLED"));
                assert!(guidance.contains("Language (en-US)"));
                assert!(guidance.contains("reply directly in text"));
                assert!(
                    !has_cjk(&guidance),
                    "en-US guidance must not contain hardcoded CJK:\n{guidance}"
                );
            }
        }

        let prior = vec![AcpTimelineItem::User {
            id: "u1".into(),
            text: "Earlier prompt".into(),
            attachments: vec![],
            ts: 1000,
        }];
        let wire = build_acp_initial_wire_prompt_with_options_for_locale(
            "github-dev-flow",
            Some("default"),
            "acp-245",
            Some("Keep output accurate."),
            Some(&prior),
            "排查内存增长问题",
            true,
            locale,
        );
        assert!(wire.contains(&format!("locale: {}", locale.as_str())));
        assert_eq!(strip_injected_acp_prompt_context(&wire), "排查内存增长问题");

        let locale_delta = format!(
            "{}\n\nUser request: Continue check",
            build_acp_locale_delta_prompt("github-dev-flow", Some("default"), "acp-245", locale)
        );
        assert!(locale_delta.starts_with("[Pulse Hub Context]"));
        assert!(locale_delta.contains(&format!("locale: {}", locale.as_str())));
        assert!(locale_delta.contains(build_acp_locale_change_notice(locale)));
        assert_eq!(
            strip_injected_acp_prompt_context(&locale_delta),
            "Continue check"
        );

        let full_ctx = build_acp_context_prompt_with_options_for_locale(
            "github-dev-flow",
            Some("default"),
            "acp-245",
            true,
            locale,
        );
        assert!(full_ctx.contains(&format!("locale: {}", locale.as_str())));

        let delta_off = build_acp_auto_deliver_delta_prompt_for_locale(
            "github-dev-flow",
            Some("default"),
            "acp-245",
            false,
            locale,
        );
        assert!(delta_off.contains(build_auto_deliver_artifacts_disabled_notice(locale)));
        assert_eq!(
            strip_injected_acp_prompt_context(&format!("{delta_off}\n\nUser request: Quick ping")),
            "Quick ping"
        );
    }
}

#[tokio::test]
async fn mid_session_locale_switch_injects_concise_delta_without_restarting_process() {
    let dir = create_temp_dir("pulse-hub-locale-hot-sync");
    let log_path = dir.join("prompts.jsonl");
    let script = write_prompt_capture_mock_agent(&dir, &log_path);
    let cwd = dir.to_string_lossy().to_string();

    let (store, bus) = in_memory_bus();
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("seed zh-CN locale");

    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:1/mcp".into(),
        "tok".into(),
    );
    pool.set_engine_command_override("claude", "node", vec![script.to_string_lossy().to_string()]);

    let mut rec = common::make_acp_card(
        "acp-locale-sync",
        DEFAULT_CANVAS_ID,
        "Claude · locale-sync",
        "claude",
        &cwd,
    );
    rec.command = Some("node".into());
    rec.args = vec![script.to_string_lossy().to_string()];
    rec.auto_deliver_artifacts = true;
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
        auto_deliver_artifacts: true,
        ..AcpSessionSpec::default()
    })
    .await;

    // Turn 1 (zh-CN + autoDeliver ON): full zh-CN context + localized guidance
    pool.prompt_session("acp-locale-sync", "分析当前构建耗时")
        .await
        .expect("turn 1");

    // Turn 2 (still zh-CN): raw user text without duplicate context
    pool.prompt_session("acp-locale-sync", "继续检查缓存命中率")
        .await
        .expect("turn 2");

    // Switch app locale to en-US mid-session
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("switch to en-US");

    let status_mid = pool
        .session_status("acp-locale-sync")
        .await
        .expect("session status");
    assert!(
        status_mid.connected,
        "locale switch must not restart or disconnect live ACP subprocess"
    );

    // Turn 3 (newly en-US): emits concise 3-line locale delta
    pool.prompt_session("acp-locale-sync", "Summarize benchmark comparison")
        .await
        .expect("turn 3");

    // Turn 4 (still en-US): raw user text
    pool.prompt_session("acp-locale-sync", "Check memory delta too")
        .await
        .expect("turn 4");

    // Switch back to zh-CN AND toggle auto_deliver_artifacts OFF simultaneously
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            3000,
        )
        .expect("switch back to zh-CN");
    pool.update_session_config(
        "acp-locale-sync",
        AcpSessionConfigPatch {
            auto_deliver_artifacts: Some(false),
            ..AcpSessionConfigPatch::default()
        },
    )
    .await
    .expect("toggle auto_deliver OFF");

    // Turn 5 (zh-CN + autoDeliver newly OFF): emits zh-CN disabled + locale switch delta
    pool.prompt_session("acp-locale-sync", "简单告诉我当前分支名")
        .await
        .expect("turn 5");

    // Turn 6 (still zh-CN + OFF): plain text
    pool.prompt_session("acp-locale-sync", "谢谢")
        .await
        .expect("turn 6");

    let captured = read_captured_prompts(&log_path);
    assert_eq!(captured.len(), 6, "expected 6 captured turns: {captured:?}");

    // Turn 1 assertions
    assert!(captured[0].starts_with("[Pulse Hub Context]"));
    assert!(captured[0].contains("locale: zh-CN"));
    assert!(captured[0].contains("自动交付画布产物：已开启"));
    assert!(captured[0].contains("语言对齐（zh-CN）"));
    assert_eq!(
        strip_injected_acp_prompt_context(&captured[0]),
        "分析当前构建耗时"
    );

    // Turn 2 assertions
    assert_eq!(captured[1], "继续检查缓存命中率");

    // Turn 3 assertions: concise locale delta to en-US (without duplicating full routing table)
    assert!(captured[2].starts_with("[Pulse Hub Context]"));
    assert!(captured[2].contains("locale: en-US"));
    assert!(captured[2].contains(build_acp_locale_change_notice(ResolvedLocale::EnUs)));
    assert!(!captured[2].contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    let prefix_lines = captured[2]
        .split("\n\nUser request:")
        .next()
        .unwrap_or_default()
        .lines()
        .count();
    assert_eq!(
        prefix_lines, 3,
        "locale delta prefix should stay ultra-short (3 lines):\n{}",
        captured[2]
    );
    assert_eq!(
        strip_injected_acp_prompt_context(&captured[2]),
        "Summarize benchmark comparison"
    );

    // Turn 4 assertions
    assert_eq!(captured[3], "Check memory delta too");

    // Turn 5 assertions: zh-CN disabled notice + zh-CN locale switch notice
    assert!(captured[4].starts_with("[Pulse Hub Context]"));
    assert!(captured[4].contains("locale: zh-CN"));
    assert!(
        captured[4].contains(build_auto_deliver_artifacts_disabled_notice(
            ResolvedLocale::ZhCn
        ))
    );
    assert!(captured[4].contains(build_acp_locale_change_notice(ResolvedLocale::ZhCn)));
    assert_eq!(
        strip_injected_acp_prompt_context(&captured[4]),
        "简单告诉我当前分支名"
    );

    // Turn 6 assertions
    assert_eq!(captured[5], "谢谢");

    // Timeline history must remain clean with zero leaked [Pulse Hub Context]
    let timeline = pool
        .get_session_timeline("acp-locale-sync")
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
            "分析当前构建耗时",
            "继续检查缓存命中率",
            "Summarize benchmark comparison",
            "Check memory delta too",
            "简单告诉我当前分支名",
            "谢谢",
        ]
    );

    let _ = pool.destroy_session("acp-locale-sync").await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mcp_canvas_context_exposes_app_locale_and_deliver_graph_tools_are_language_neutral() {
    let dir = create_temp_dir("pulse-hub-mcp-locale");
    let (store, bus) = in_memory_bus();
    let mcp = McpServer::new(
        store.clone(),
        bus.clone(),
        dir.join("exports"),
        "tok".into(),
    );

    // Seed a visible AI-readable widget so we can verify both summary & detail modes
    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.locale-probe".into(),
            name: "Locale Probe".into(),
            version: "1.0.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            topics: vec![],
            sources: vec![],
            resolvers: vec![],
            actions: vec![],
            notification_presets: vec![],
            permissions: WidgetPermissions::default(),
            default_size: WidgetSize { w: 320, h: 200 },
            default_pinned: false,
            allow_ai_read: true,
            config_schema: json!({}),
            i18n: None,
            artifact: None,
        },
        logic_js: Some("export function onEvent(e, s) { return s; }".into()),
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    store.upsert_widget(&pkg, 1000).expect("upsert widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 320,
            h: 200,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("upsert layout");

    // 1. zh-CN in summary & detail modes
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            1500,
        )
        .expect("save zh-CN");

    let summary_zh = call_mcp_tool(&mcp, 1, "canvas_context", json!({})).await;
    assert!(summary_zh.error.is_none());
    assert_eq!(structured_content(&summary_zh)["appLocale"], json!("zh-CN"));

    let detail_zh = call_mcp_tool(
        &mcp,
        2,
        "canvas_context",
        json!({ "widgetId": "com.pulsehub.locale-probe" }),
    )
    .await;
    assert!(detail_zh.error.is_none());
    assert_eq!(structured_content(&detail_zh)["appLocale"], json!("zh-CN"));

    // 2. en-US in summary & detail modes
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            2500,
        )
        .expect("save en-US");

    let summary_en = call_mcp_tool(&mcp, 3, "canvas_context", json!({})).await;
    assert!(summary_en.error.is_none());
    assert_eq!(structured_content(&summary_en)["appLocale"], json!("en-US"));

    let detail_en = call_mcp_tool(
        &mcp,
        4,
        "canvas_context",
        json!({ "widgetId": "com.pulsehub.locale-probe" }),
    )
    .await;
    assert!(detail_en.error.is_none());
    assert_eq!(structured_content(&detail_en)["appLocale"], json!("en-US"));

    // 3. Verify MCP tool descriptions include language-neutral locale alignment rules
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(list_resp.error.is_none());
    let tools = list_resp
        .result
        .expect("tools/list result")
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .expect("tools array");

    let find_desc = |name: &str| -> String {
        tools
            .iter()
            .find(|t| t.get("name").and_then(Value::as_str) == Some(name))
            .unwrap_or_else(|| panic!("missing tool {name}"))
            .get("description")
            .and_then(Value::as_str)
            .expect("tool description")
            .to_string()
    };

    let ctx_desc = find_desc("canvas_context");
    assert!(ctx_desc.contains("appLocale"));

    for tool_name in ["canvas_deliver", "canvas_graph_patch"] {
        let desc = find_desc(tool_name);
        assert!(
            desc.contains("[Pulse Hub Context]"),
            "{tool_name} description missing [Pulse Hub Context] reference: {desc}"
        );
        assert!(
            desc.contains("canvas_context.appLocale"),
            "{tool_name} description missing canvas_context.appLocale reference: {desc}"
        );
        assert!(
            desc.contains("explicitly requested by the user"),
            "{tool_name} description missing user-override precedence: {desc}"
        );
        assert!(
            desc.contains("verbatim"),
            "{tool_name} description missing verbatim code/path preservation rule: {desc}"
        );
        // Must remain language-neutral (never hardcode any concrete locale/language)
        for hardcoded in ["zh-CN", "en-US", "Chinese", "English", "简体中文"] {
            assert!(
                !desc.contains(hardcoded),
                "{tool_name} description must not hardcode '{hardcoded}': {desc}"
            );
        }
    }

    let _ = std::fs::remove_dir_all(&dir);
}
