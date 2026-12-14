mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_mcp_observer_instructions,
    build_observer_incremental_prompt, build_observer_system_prompt,
};
use common::{call_mcp_tool, in_memory_bus, test_mcp_server_from_bus};
use hub_contracts::desktop::ResolvedLocale;
use serde_json::json;

#[test]
fn observer_and_main_prompts_prefer_rich_sketch_stack_and_restrict_graph_in_both_locales() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let main = build_auto_deliver_artifacts_guidance_for_locale("acp-328", locale);
        let obs_mcp = build_mcp_observer_instructions("acp-328", locale);
        let obs_sys = build_observer_system_prompt("acp-328", "default", locale);
        let obs_inc = build_observer_incremental_prompt(
            "acp-328",
            "default",
            "running",
            1,
            5,
            "",
            "[seq=2 Tool: read_file (completed)]",
            1,
            4,
            false,
            locale,
        );

        for text in [&main, &obs_mcp, &obs_sys] {
            assert!(
                text.contains("kind: \"rich\""),
                "missing kind: \"rich\" for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("type: \"sketch\""),
                "missing type: \"sketch\" for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("layout: \"stack\""),
                "missing layout: \"stack\" for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("canvas_rich_patch"),
                "missing canvas_rich_patch for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("append_block"),
                "missing append_block for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("rejected/refutes"),
                "missing strict graph boundary (rejected/refutes) for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("pivot-115"),
                "missing explicit prohibition of internal id (e.g. pivot-115) as title for {:?}:\n{text}",
                locale
            );
        }

        assert!(
            obs_inc.contains("canvas_rich_patch") && obs_inc.contains("layout: \"stack\""),
            "incremental observer prompt should reinforce rich+sketch stack for {:?}:\n{obs_inc}",
            locale
        );
        assert!(
            obs_inc.contains("pivot-115"),
            "incremental observer prompt should warn against raw internal IDs as titles for {:?}:\n{obs_inc}",
            locale
        );

        match locale {
            ResolvedLocale::ZhCn => {
                assert!(obs_mcp.contains("线性过程进展"));
                assert!(obs_sys.contains("竖向分段演进"));
                assert!(obs_mcp.contains("多分支排障"));
            }
            ResolvedLocale::EnUs => {
                assert!(obs_mcp.contains("linear progress"));
                assert!(obs_sys.contains("multi-branch triage"));
                assert!(!obs_mcp
                    .chars()
                    .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
                assert!(!obs_sys
                    .chars()
                    .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
                assert!(!obs_inc
                    .chars()
                    .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
            }
        }
    }
}

#[tokio::test]
async fn mcp_deliver_and_rich_patch_accept_stack_sketch_without_explicit_coordinates() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-mcp-sketch-autostack"),
        "tok",
    );

    let deliver_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "stack-board-328",
            "kind": "rich",
            "title": "任务进展竖向白板",
            "content": {
                "blocks": [
                    {
                        "type": "sketch",
                        "id": "progress-stack",
                        "title": "方案演进与验证",
                        "layout": "stack",
                        "shapes": [
                            { "id": "grp-1", "kind": "rect", "label": "阶段一：上下文检查", "color": "blue", "dashed": true },
                            { "id": "st-1", "kind": "rect", "group": "grp-1", "text": "完成契约字段分析", "color": "teal", "fill": true },
                            { "id": "st-2", "kind": "ellipse", "text": "核心结论：无需重构总线", "color": "green", "fill": true },
                            { "id": "arr-1", "kind": "arrow", "from": "grp-1", "to": "st-2", "label": "收敛", "color": "green" }
                        ]
                    }
                ]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "canvas_deliver stack sketch failed: {:?}",
        deliver_resp.error
    );

    let patch_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "stack-board-328",
            "ops": [
                {
                    "op": "append_block",
                    "block": {
                        "type": "sketch",
                        "id": "phase-2-stack",
                        "title": "阶段二：双列对比",
                        "layout": "stack",
                        "columns": 2,
                        "shapes": [
                            { "id": "old", "kind": "rect", "text": "旧版：手工算坐标容易重叠", "color": "orange", "fill": true },
                            { "id": "new", "kind": "rect", "text": "新版：Auto-Stack 自动撑开高度", "color": "green", "fill": true }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(
        patch_resp.error.is_none(),
        "canvas_rich_patch append_block stack sketch failed: {:?}",
        patch_resp.error
    );

    let saved = store
        .get_widget_state("com.pulsehub.artifact.stack-board-328")
        .expect("query state")
        .expect("state exists");
    let blocks = saved.state["blocks"].as_array().expect("blocks");
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["layout"], "stack");
    assert_eq!(blocks[1]["layout"], "stack");
    assert_eq!(blocks[1]["columns"], json!(2));
}
