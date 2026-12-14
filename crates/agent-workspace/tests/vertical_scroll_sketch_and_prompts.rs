mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_mcp_observer_instructions,
    build_observer_system_prompt,
};
use common::{call_mcp_tool, in_memory_bus, test_mcp_server_from_bus};
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::sketch::{MAX_SKETCH_HEIGHT, MAX_SKETCH_SHAPES};
use serde_json::{json, Value};

#[tokio::test]
async fn canvas_deliver_and_rich_patch_support_3600px_vertical_scroll_sketch_with_220_shapes() {
    assert_eq!(MAX_SKETCH_HEIGHT, 6000.0);
    assert_eq!(MAX_SKETCH_SHAPES, 300);

    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-vertical-scroll-sketch"),
        "tok",
    );

    let shapes: Vec<Value> = (0..220)
        .map(|i| {
            let y = 24.0 + (i as f64) * 16.0;
            json!({
                "id": format!("step-{i}"),
                "kind": if i % 4 == 0 { "rect" } else { "text" },
                "x": 28,
                "y": y,
                "w": 560,
                "h": 44,
                "text": format!("步骤 {i}：验证竖向长卷坐标与图元数量上限"),
                "color": "blue",
                "size": 13
            })
        })
        .collect();

    let deliver_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "vertical-scroll-board-327",
            "kind": "rich",
            "title": "长卷复盘看板",
            "content": {
                "blocks": [
                    {
                        "type": "sketch",
                        "id": "scroll-board-1",
                        "title": "研发多阶段推进长卷",
                        "width": 620,
                        "height": 3600,
                        "style": "clean",
                        "shapes": shapes
                    }
                ]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "canvas_deliver(620x3600, 220 shapes) failed: {:?}",
        deliver_resp.error
    );

    let append_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "vertical-scroll-board-327",
            "ops": [
                {
                    "op": "append_block",
                    "block": {
                        "type": "callout",
                        "id": "summary-callout",
                        "tone": "success",
                        "title": "分段追加总结",
                        "detail": "支持长卷自然延展或分段 append_block 展示重点"
                    }
                }
            ]
        }),
    )
    .await;
    assert!(
        append_resp.error.is_none(),
        "canvas_rich_patch(append_block) failed: {:?}",
        append_resp.error
    );

    let saved = store
        .get_widget_state("com.pulsehub.artifact.vertical-scroll-board-327")
        .expect("query state")
        .expect("state exists");
    let blocks = saved.state["blocks"].as_array().expect("blocks array");
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["width"], json!(620.0));
    assert_eq!(blocks[0]["height"], json!(3600.0));
    let persisted_shapes = blocks[0]["shapes"].as_array().expect("shapes array");
    assert_eq!(persisted_shapes.len(), 220);
    assert_eq!(persisted_shapes[219]["y"], json!(24.0 + 219.0 * 16.0));
    assert_eq!(blocks[1]["type"], "callout");
}

#[test]
fn prompts_guide_vertical_scroll_append_block_and_anti_crowding_in_both_locales() {
    let zh_main = build_auto_deliver_artifacts_guidance_for_locale("acp-327", ResolvedLocale::ZhCn);
    let en_main = build_auto_deliver_artifacts_guidance_for_locale("acp-327", ResolvedLocale::EnUs);
    assert!(
        zh_main.chars().count() <= 1100,
        "zh main guidance exceeded 1100 chars: {}",
        zh_main.chars().count()
    );
    assert!(
        en_main.chars().count() <= 1100,
        "en main guidance exceeded 1100 chars: {}",
        en_main.chars().count()
    );

    for text in [
        &zh_main,
        &build_mcp_observer_instructions("acp-327", ResolvedLocale::ZhCn),
        &build_observer_system_prompt("acp-327", "default", ResolvedLocale::ZhCn),
    ] {
        assert!(
            text.contains("560–640"),
            "zh prompt missing width 560–640:\n{text}"
        );
        assert!(
            text.contains("append_block"),
            "zh prompt missing append_block:\n{text}"
        );
        assert!(
            text.contains("硬压缩在同一张横图里") || text.contains("硬压缩大段文字"),
            "zh prompt missing anti-crowding guidance:\n{text}"
        );
    }

    for text in [
        &en_main,
        &build_mcp_observer_instructions("acp-327", ResolvedLocale::EnUs),
        &build_observer_system_prompt("acp-327", "default", ResolvedLocale::EnUs),
    ] {
        assert!(
            text.contains("560-640"),
            "en prompt missing width 560-640:\n{text}"
        );
        assert!(
            text.contains("append_block"),
            "en prompt missing append_block:\n{text}"
        );
        assert!(
            text.contains("cramming"),
            "en prompt missing anti-crowding guidance:\n{text}"
        );
    }
}
