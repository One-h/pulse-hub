use core_protocol::{
    build_restored_context_prompt, infer_acp_engine, infer_turn_finished_status,
    resolve_agent_command_for_engine,
};
use widget_pkg::{AcpSessionStatus, AcpTimelineItem};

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
