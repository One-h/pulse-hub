mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_canvas_deliver_reply_hint,
    AcpSessionPool, AcpSessionSpec, AcpToolCallDelta, JsonRpcRequest,
};
use common::{call_mcp_tool, in_memory_bus, structured_content, test_mcp_server_from_bus};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::{DesktopSettings, LocalePreference, ResolvedLocale};
use hub_contracts::ipc::AcpTimelineItemRecord;
use serde_json::{json, Value};
use std::path::PathBuf;

fn has_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

#[test]
fn guidance_defines_positive_canvas_vs_brief_role_division_within_budget() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-247", locale);

        let char_len = guidance.chars().count();
        assert!(
            char_len <= 1100,
            "{} guidance exceeded 1100-char budget ({char_len} chars):\n{guidance}",
            locale.as_str()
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
                "{} guidance must stay positive without '{negative}':\n{guidance}",
                locale.as_str()
            );
        }

        match locale {
            ResolvedLocale::ZhCn => {
                assert!(guidance.contains("职责分工"));
                assert!(guidance.contains("画布卡片完整呈现"));
                assert!(guidance.contains("极简导读"));
                assert!(guidance.contains("1–3 句"));
                assert!(guidance.contains("卡片标题"));
                assert!(guidance.contains("待决策事项或下一步"));
            }
            ResolvedLocale::EnUs => {
                assert!(guidance.contains("Canvas holds full reports"));
                assert!(guidance.contains("1-3 sentence brief"));
                assert!(guidance.contains("card title"));
                assert!(guidance.contains("decisions/next steps"));
                assert!(
                    !has_cjk(&guidance),
                    "en-US guidance must not contain CJK:\n{guidance}"
                );
            }
        }
    }

    // Verify frontend agentConfig.ts mirror contains matching role division copy
    let frontend_agent_cfg = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../src/features/agent/model/agentConfig.ts"),
    )
    .expect("read src/features/agent/model/agentConfig.ts");
    assert!(frontend_agent_cfg.contains("职责分工"));
    assert!(frontend_agent_cfg.contains("极简导读"));
    assert!(frontend_agent_cfg.contains("Canvas holds full reports"));
    assert!(frontend_agent_cfg.contains("1-3 sentence brief"));
}

#[test]
fn build_canvas_deliver_reply_hint_matches_resolved_locale() {
    let zh = build_canvas_deliver_reply_hint("Q4 性能分析报告", ResolvedLocale::ZhCn);
    assert!(zh.contains("Q4 性能分析报告"));
    assert!(zh.contains("极简导读"));
    assert!(zh.contains("1–3 句"));
    assert!(zh.contains("下一步"));

    let en = build_canvas_deliver_reply_hint("Q4 Perf Analysis", ResolvedLocale::EnUs);
    assert!(en.contains("Q4 Perf Analysis"));
    assert!(en.contains("Artifact rendered on canvas"));
    assert!(en.contains("1-3 sentence"));
    assert!(en.contains("next steps"));
    assert!(
        !has_cjk(&en),
        "en-US replyHint must not contain CJK characters: {en}"
    );
}

#[tokio::test]
async fn mcp_canvas_deliver_returns_localized_reply_hint_and_documents_role_division() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-reply-hint"),
        "tok",
    );

    // 1. Tool description documents positive Canvas-vs-Chat division for external MCP callers
    let tools_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(tools_resp.error.is_none());
    let deliver_tool = tools_resp
        .result
        .expect("tools/list result")
        .get("tools")
        .and_then(Value::as_array)
        .expect("tools array")
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("canvas_deliver"))
        .cloned()
        .expect("canvas_deliver tool definition");
    let desc = deliver_tool
        .get("description")
        .and_then(Value::as_str)
        .expect("canvas_deliver description");
    assert!(desc.contains("full reports"));
    assert!(desc.contains("concise brief"));
    assert!(desc.contains("1-3 sentence"));

    // 2. DesktopSettings = zh-CN -> replyHint in zh-CN on v1 delivery
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::ZhCn,
                ..DesktopSettings::default()
            },
            1000,
        )
        .expect("save zh-CN locale");

    let zh_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "perf-report-247",
            "kind": "rich",
            "title": "延迟回归分析",
            "content": {
                "blocks": [
                    { "type": "kpi", "label": "P95 延迟", "value": "18ms", "tone": "success" }
                ]
            }
        }),
    )
    .await;
    assert!(
        zh_resp.error.is_none(),
        "zh deliver failed: {:?}",
        zh_resp.error
    );
    let zh_payload = structured_content(&zh_resp);
    assert_eq!(zh_payload["title"], json!("延迟回归分析"));
    let zh_hint = zh_payload["replyHint"]
        .as_str()
        .expect("zh replyHint string");
    assert!(zh_hint.contains("延迟回归分析"));
    assert!(zh_hint.contains("极简导读"));
    assert!(has_cjk(zh_hint));

    // 3. Switch DesktopSettings -> en-US -> in-place v2 update returns en-US replyHint
    store
        .save_desktop_settings(
            &DesktopSettings {
                locale: LocalePreference::EnUs,
                ..DesktopSettings::default()
            },
            2000,
        )
        .expect("save en-US locale");

    let en_resp = call_mcp_tool(
        &mcp,
        3,
        "canvas_deliver",
        json!({
            "artifactId": "perf-report-247",
            "kind": "rich",
            "title": "Latency Regression Report",
            "content": {
                "blocks": [
                    { "type": "kpi", "label": "P95 Latency", "value": "18ms", "tone": "success" }
                ]
            }
        }),
    )
    .await;
    assert!(
        en_resp.error.is_none(),
        "en deliver failed: {:?}",
        en_resp.error
    );
    let en_payload = structured_content(&en_resp);
    assert_eq!(en_payload["version"], json!(2));
    assert_eq!(en_payload["updated"], json!(true));
    assert_eq!(en_payload["title"], json!("Latency Regression Report"));
    let en_hint = en_payload["replyHint"]
        .as_str()
        .expect("en replyHint string");
    assert!(en_hint.contains("Latency Regression Report"));
    assert!(en_hint.contains("Artifact rendered on canvas"));
    assert!(
        !has_cjk(en_hint),
        "en-US replyHint must not contain CJK: {en_hint}"
    );
}

#[tokio::test]
async fn timeline_snapshot_preserves_compact_artifact_metadata_for_bulky_deliver_calls() {
    let (store, bus) = in_memory_bus();
    let sid = "acp-snapshot-artifact-247";
    let card = common::make_acp_card(sid, DEFAULT_CANVAS_ID, "Claude · 247", "claude", "/tmp");
    store.upsert_acp_session(&card).expect("seed session");

    let pool = AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        "http://127.0.0.1:1/mcp".into(),
        "tok".into(),
    );
    pool.register_session(AcpSessionSpec {
        session_id: sid.into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        engine: "claude".into(),
        title: card.title.clone(),
        cwd: "/tmp".into(),
        ..AcpSessionSpec::default()
    })
    .await;

    // Simulate a bulky HTML canvas_deliver (>12KB content) so compaction must strip content
    // while retaining widgetId / artifactId / canvasId / title / layout in snapshot records.
    let huge_html = format!(
        "<!doctype html><html><body>{}</body></html>",
        "x".repeat(12_000)
    );
    pool.acp_state().record_tool_call(
        sid,
        AcpToolCallDelta {
            tool_call_id: Some("call-deliver-1".into()),
            title: "canvas_deliver".into(),
            title_explicit: true,
            status: "completed".into(),
            tool_kind: Some("mcp".into()),
            detail: Some("delivered html prototype".into()),
            raw_input: Some(json!({
                "artifactId": "interactive-proto",
                "kind": "html",
                "title": "Interactive Prototype",
                "canvasId": "default",
                "content": huge_html,
            })),
            raw_output: Some(json!({
                "ok": true,
                "widgetId": "com.pulsehub.artifact.interactive-proto",
                "artifactId": "interactive-proto",
                "title": "Interactive Prototype",
                "kind": "html",
                "canvasId": "default",
                "version": 1,
                "layout": {
                    "canvasId": "default",
                    "widgetId": "com.pulsehub.artifact.interactive-proto",
                    "x": 920,
                    "y": 480,
                    "w": 480,
                    "h": 380,
                    "visible": true,
                    "zIndex": 3,
                    "pinned": false
                }
            })),
            locations: vec![],
        },
        5000,
    );

    let snapshot = pool
        .get_session_timeline(sid)
        .await
        .expect("timeline snapshot");
    let tool = snapshot
        .items
        .iter()
        .find_map(|item| match item {
            AcpTimelineItemRecord::Tool {
                raw_input,
                raw_output,
                title,
                ..
            } if title == "canvas_deliver" => Some((raw_input, raw_output)),
            _ => None,
        })
        .expect("canvas_deliver tool record in snapshot");

    let input = tool.0.as_ref().expect("compact rawInput preserved");
    assert_eq!(input["artifactId"], json!("interactive-proto"));
    assert_eq!(input["title"], json!("Interactive Prototype"));
    assert!(
        input.get("content").is_none(),
        "bulky content must be stripped from snapshot rawInput"
    );

    let output = tool.1.as_ref().expect("compact rawOutput preserved");
    assert_eq!(
        output["widgetId"],
        json!("com.pulsehub.artifact.interactive-proto")
    );
    assert_eq!(output["canvasId"], json!("default"));
    assert_eq!(output["layout"]["x"], json!(920));
}
