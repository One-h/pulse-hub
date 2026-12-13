use agent_workspace::{
    build_acp_initial_wire_prompt, build_auto_resume_prompt, build_default_acp_context_prompt,
    build_restored_context_prompt, infer_acp_engine, infer_turn_finished_status,
    resolve_agent_command_for_engine,
};
use hub_contracts::acp::{strip_injected_acp_prompt_context, AcpSessionStatus, AcpTimelineItem};
use hub_contracts::desktop::ResolvedLocale;

#[test]
fn infers_waiting_vs_done_from_turn_output() {
    assert_eq!(
        infer_turn_finished_status("cancelled", "anything?"),
        AcpSessionStatus::Idle
    );
    assert_eq!(
        infer_turn_finished_status("end_turn", "已完成修复，所有测试通过。"),
        AcpSessionStatus::Done
    );
    assert_eq!(
        infer_turn_finished_status("end_turn", "测试通过。是否需要我顺便提交 PR？"),
        AcpSessionStatus::Waiting
    );
    assert_eq!(
        infer_turn_finished_status("end_turn", "Please confirm which branch to target."),
        AcpSessionStatus::Waiting
    );
    assert_eq!(
        infer_turn_finished_status("pause_turn", "Waiting"),
        AcpSessionStatus::Waiting
    );
}

#[test]
fn resolves_engine_commands_and_infers_engine_ids() {
    assert_eq!(infer_acp_engine("claude-agent-acp", &[]), Some("claude"));
    assert_eq!(
        infer_acp_engine(
            "npx",
            &["-y".into(), "@agentclientprotocol/codex-acp".into()]
        ),
        Some("codex")
    );
    assert_eq!(
        infer_acp_engine("/usr/local/bin/agy", &["acp".into()]),
        Some("agy")
    );
    assert_eq!(
        infer_acp_engine("opencode", &["acp".into()]),
        Some("opencode")
    );

    let (cmd, args) = resolve_agent_command_for_engine("codex", None, None).expect("codex");
    assert!(!cmd.is_empty());
    let _ = args;
}

#[test]
fn restores_context_prompt_from_timeline() {
    let tl = vec![
        AcpTimelineItem::User {
            id: "1".into(),
            text: "Find bugs in parser".into(),
            attachments: Vec::new(),
            ts: 1,
        },
        AcpTimelineItem::Assistant {
            id: "2".into(),
            text: "Found off-by-one in line 42.".into(),
            ts: 2,
        },
    ];
    let prompt = build_restored_context_prompt(&tl, "Fix it now");
    assert!(prompt.contains("Find bugs in parser"));
    assert!(prompt.contains("Found off-by-one in line 42."));
    assert!(prompt.contains("Fix it now"));
}

#[test]
fn builds_concise_default_context_prompt_within_3_lines_and_merges_system_prompt() {
    let default_ctx =
        build_default_acp_context_prompt("canvas-ops\nextra", Some("default"), "acp-1");
    let lines: Vec<&str> = default_ctx.lines().collect();
    assert!(
        lines.len() <= 3,
        "default context prompt must be <= 3 lines, got {}:\n{default_ctx}",
        lines.len()
    );
    assert!(default_ctx.contains("canvasId: canvas-ops extra"));
    assert!(default_ctx.contains("activeCanvasId: default"));
    assert!(default_ctx.contains("sessionId: acp-1"));
    for tool in [
        "acp_list",
        "acp_read",
        "acp_spawn",
        "acp_send",
        "canvas_context",
        "ui_ask",
    ] {
        assert!(
            default_ctx.contains(tool),
            "default context missing MCP tool {tool}"
        );
    }

    let merged = build_acp_initial_wire_prompt(
        "canvas-ops",
        Some("canvas-ops"),
        "acp-1",
        Some("  You are a CI monitor.\nReport concise diffs. "),
        None,
        "Check failed workflows",
    );
    assert!(merged.contains("[Pulse Hub Context]"));
    assert!(merged.contains("[System Prompt]\nYou are a CI monitor.\nReport concise diffs."));
    assert!(merged.ends_with("User request: Check failed workflows"));
    assert_eq!(
        strip_injected_acp_prompt_context(&merged),
        "Check failed workflows"
    );

    let without_sys =
        build_acp_initial_wire_prompt("canvas-ops", None, "acp-2", Some("   "), None, "Run lint");
    assert!(!without_sys.contains("[System Prompt]"));
    assert_eq!(strip_injected_acp_prompt_context(&without_sys), "Run lint");
}

#[test]
fn builds_localized_auto_resume_prompts_with_safety_guidance() {
    let zh = build_auto_resume_prompt(ResolvedLocale::ZhCn);
    assert!(zh.contains("重启"));
    assert!(zh.contains("工作区"));
    assert!(zh.contains("避免重复"));
    assert_eq!(strip_injected_acp_prompt_context(&zh), zh);

    let en = build_auto_resume_prompt(ResolvedLocale::EnUs);
    assert!(en.contains("restarted"));
    assert!(en.contains("workspace"));
    assert!(en.contains("avoid repeating"));
    assert_eq!(strip_injected_acp_prompt_context(&en), en);
}
