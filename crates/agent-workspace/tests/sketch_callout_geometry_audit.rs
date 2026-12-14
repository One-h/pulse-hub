mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_mcp_observer_instructions,
    build_observer_system_prompt,
};
use common::{call_mcp_tool, in_memory_bus, structured_content, test_mcp_server_from_bus};
use hub_contracts::desktop::ResolvedLocale;
use serde_json::{json, Value};

#[tokio::test]
async fn mcp_deliver_and_rich_patch_normalize_aliases_and_return_non_blocking_layout_warnings() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-issue-331-mcp"),
        "tok",
    );

    // 1. Repro payload: rect missing w/h with label only + overlapping sibling + ellipse + callout with content
    let deliver_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "repro-audit-331",
            "kind": "rich",
            "title": "伴随观察简报",
            "content": {
                "blocks": [
                    {
                        "type": "callout",
                        "id": "c1",
                        "title": "核心结论",
                        "content": "主路径无并发竞态，已定位到前端截断根因。",
                        "tone": "success"
                    },
                    {
                        "type": "sketch",
                        "id": "sk1",
                        "width": 480,
                        "height": 280,
                        "shapes": [
                            {
                                "id": "box-a",
                                "kind": "rect",
                                "x": 16,
                                "y": 16,
                                "width": 160,
                                "height": 80,
                                "content": "使用 width/height/content 别名"
                            },
                            {
                                "id": "box-b",
                                "kind": "rect",
                                "x": 100,
                                "y": 40,
                                "w": 160,
                                "h": 80,
                                "label": "与 box-a 重叠的同级框"
                            },
                            {
                                "id": "box-auto",
                                "kind": "rect",
                                "x": 16,
                                "y": 140,
                                "label": "缺失宽高触发兜底提示"
                            }
                        ]
                    }
                ]
            }
        }),
    )
    .await;

    assert!(
        deliver_resp.error.is_none(),
        "layoutWarnings must not block canvas_deliver: {:?}",
        deliver_resp.error
    );
    let result = structured_content(&deliver_resp);
    assert_eq!(result["ok"], json!(true));
    let warnings = result["layoutWarnings"]
        .as_array()
        .expect("layoutWarnings array should be present for defective sketch");
    let joined: String = warnings
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        joined.contains("box-a") && joined.contains("box-b"),
        "{joined}"
    );
    assert!(joined.contains("box-auto"), "{joined}");

    // Verify callout content alias and sketch width/height/content aliases persisted cleanly
    let saved = store
        .get_widget_state("com.pulsehub.artifact.repro-audit-331")
        .expect("query widget state")
        .expect("state exists");
    assert_eq!(
        saved.state["blocks"][0]["detail"],
        json!("主路径无并发竞态，已定位到前端截断根因。")
    );
    assert_eq!(saved.state["blocks"][1]["shapes"][0]["w"], json!(160.0));
    assert_eq!(saved.state["blocks"][1]["shapes"][0]["h"], json!(80.0));
    assert_eq!(
        saved.state["blocks"][1]["shapes"][0]["text"],
        json!("使用 width/height/content 别名")
    );

    // 2. Patch sketch in-place to fix overlap and explicit dimensions -> layoutWarnings disappears
    let patch_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "repro-audit-331",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "sk1",
                    "patch": {
                        "shapes": [
                            {
                                "id": "box-a",
                                "kind": "rect",
                                "x": 16,
                                "y": 16,
                                "w": 180,
                                "h": 80,
                                "text": "修复后左框"
                            },
                            {
                                "id": "box-b",
                                "kind": "rect",
                                "x": 220,
                                "y": 16,
                                "w": 180,
                                "h": 80,
                                "text": "修复后右框"
                            }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(
        patch_resp.error.is_none(),
        "patch failed: {:?}",
        patch_resp.error
    );
    let patch_result = structured_content(&patch_resp);
    assert!(
        patch_result.get("layoutWarnings").is_none(),
        "clean patched sketch should omit layoutWarnings, got: {patch_result}"
    );
}

#[test]
fn observer_and_deliver_prompts_include_field_cheat_sheet_and_substance_rule_in_both_locales() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let deliver_guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-331", locale);
        let obs_mcp = build_mcp_observer_instructions("acp-331", locale);
        let obs_sys = build_observer_system_prompt("acp-331", "default", locale);

        for prompt in [&deliver_guidance, &obs_mcp, &obs_sys] {
            for token in ["id,kind,x,y,w,h,text,label,color,fill", "title,text,tone"] {
                assert!(
                    prompt.contains(token),
                    "prompt for {:?} missing compact field cheat sheet token '{token}':\n{prompt}",
                    locale
                );
            }
            match locale {
                ResolvedLocale::ZhCn => {
                    assert!(
                        prompt.contains("只画实质结论") && prompt.contains("工具流水账"),
                        "zh-CN prompt missing substance-not-activity rule:\n{prompt}"
                    );
                }
                ResolvedLocale::EnUs => {
                    assert!(
                        prompt.contains("Show substance, not activity"),
                        "en-US prompt missing substance-not-activity rule:\n{prompt}"
                    );
                }
            }
        }
    }
}
