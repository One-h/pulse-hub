mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_mcp_observer_instructions,
    build_observer_system_prompt, load_graph_snapshot_via_ops,
};
use common::{call_mcp_tool, in_memory_bus, test_mcp_server_from_bus};
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::sketch::{MAX_SKETCH_COORD, MAX_SKETCH_DIM, MAX_SKETCH_SHAPES};
use serde_json::{json, Value};

fn make_all_7_shapes_payload() -> Value {
    json!({
        "type": "sketch",
        "id": "sketch-board-1",
        "title": "今日工作看板",
        "subtitle": "7 种矢量图元 + 10 色语义枚举",
        "width": 640,
        "height": 360,
        "style": "hand",
        "shapes": [
            {
                "id": "grp-todo",
                "kind": "rect",
                "x": 16,
                "y": 16,
                "w": 290,
                "h": 220,
                "label": "进行中 · 研发队列",
                "color": "blue",
                "dashed": true
            },
            {
                "id": "task-1",
                "kind": "rect",
                "x": 30,
                "y": 54,
                "w": 124,
                "h": 64,
                "text": "完成 Schema 校验",
                "color": "green",
                "fill": true
            },
            {
                "id": "focus-kpi",
                "kind": "ellipse",
                "x": 350,
                "y": 40,
                "w": 220,
                "h": 110,
                "text": "完成率 92%",
                "color": "orange",
                "fill": true
            },
            {
                "id": "link-1",
                "kind": "arrow",
                "from": "task-1",
                "to": "focus-kpi",
                "label": "合流",
                "color": "teal"
            },
            {
                "id": "sep-line",
                "kind": "line",
                "points": [[16, 252], [624, 252]],
                "color": "gray",
                "dashed": true
            },
            {
                "id": "note-text",
                "kind": "text",
                "x": 24,
                "y": 268,
                "w": 300,
                "text": "焦点结论：端到端验证通过",
                "size": 14,
                "color": "#ff0000"
            },
            {
                "id": "badge-poly",
                "kind": "polygon",
                "points": [[460, 260], [520, 280], [490, 326], [430, 304]],
                "text": "P0",
                "color": "violet",
                "fill": true
            },
            {
                "id": "trend-curve",
                "kind": "curve",
                "points": [[330, 220], [400, 175], [470, 215], [560, 170]],
                "color": "pink"
            }
        ]
    })
}

#[tokio::test]
async fn canvas_deliver_and_rich_patch_persist_and_normalize_sketch_block() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-mcp-sketch-rich"),
        "tok",
    );

    let deliver_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "sketch-board-320",
            "kind": "rich",
            "title": "今日工作看板",
            "content": {
                "blocks": [make_all_7_shapes_payload()]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "canvas_deliver(rich with sketch) failed: {:?}",
        deliver_resp.error
    );

    let saved = store
        .get_widget_state("com.pulsehub.artifact.sketch-board-320")
        .expect("query state")
        .expect("state exists");
    let sketch = &saved.state["blocks"][0];
    assert_eq!(sketch["type"], "sketch");
    assert_eq!(sketch["style"], "hand");
    let shapes = sketch["shapes"].as_array().expect("shapes array");
    assert_eq!(shapes.len(), 8);
    // Standard hex color `#ff0000` maps to `red` via HSL normalization
    assert_eq!(shapes[5]["color"], "red");

    // Patch in place via canvas_rich_patch: switch style & test >120 shape truncation + coordinate clamping
    let oversized_shapes: Vec<Value> = (0..(MAX_SKETCH_SHAPES + 25))
        .map(|i| {
            json!({
                "id": format!("s-{i}"),
                "kind": "rect",
                "x": 99999,
                "y": -99999,
                "w": 9999,
                "h": 40,
                "size": 999,
                "color": "rgb(1,2,3)"
            })
        })
        .collect();

    let patch_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "sketch-board-320",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "sketch-board-1",
                    "patch": {
                        "style": "clean",
                        "width": 5000,
                        "shapes": oversized_shapes
                    }
                }
            ]
        }),
    )
    .await;
    assert!(
        patch_resp.error.is_none(),
        "canvas_rich_patch(sketch) failed: {:?}",
        patch_resp.error
    );

    let patched = store
        .get_widget_state("com.pulsehub.artifact.sketch-board-320")
        .expect("query patched state")
        .expect("patched state exists");
    let patched_sketch = &patched.state["blocks"][0];
    assert_eq!(patched_sketch["style"], "clean");
    assert_eq!(patched_sketch["width"], json!(2000.0));
    let patched_shapes = patched_sketch["shapes"].as_array().expect("patched shapes");
    assert_eq!(patched_shapes.len(), MAX_SKETCH_SHAPES);
    assert_eq!(patched_shapes[0]["color"], "default");
    assert_eq!(patched_shapes[0]["x"], json!(MAX_SKETCH_COORD));
    assert_eq!(patched_shapes[0]["y"], json!(-2000.0));
    assert_eq!(patched_shapes[0]["w"], json!(MAX_SKETCH_DIM));
    assert_eq!(patched_shapes[0]["size"], json!(36.0));
}

#[tokio::test]
async fn canvas_graph_patch_embeds_and_normalizes_sketch_blocks_in_nodes() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-mcp-sketch-graph"),
        "tok",
    );

    let deliver_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "sketch-graph-320",
            "kind": "graph",
            "title": "架构图谱",
            "content": {
                "nodes": [
                    {
                        "id": "n-arch",
                        "title": "区域拓扑",
                        "status": "decided",
                        "blocks": [make_all_7_shapes_payload()]
                    }
                ]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "canvas_deliver(graph with sketch) failed: {:?}",
        deliver_resp.error
    );

    let patch_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_graph_patch",
        json!({
            "artifactId": "sketch-graph-320",
            "ops": [
                {
                    "op": "add_node",
                    "id": "n-detail",
                    "title": "对比图解",
                    "status": "verified",
                    "blocks": [
                        {
                            "type": "sketch",
                            "title": "对比",
                            "shapes": [
                                { "id": "a", "kind": "rect", "x": 10, "y": 10, "w": 90, "h": 44, "text": "旧版", "color": "#123456" },
                                { "id": "b", "kind": "ellipse", "x": 150, "y": 10, "w": 110, "h": 44, "text": "新版", "color": "teal", "fill": true },
                                { "id": "c", "kind": "arrow", "from": "a", "to": "b", "color": "orange" }
                            ]
                        }
                    ]
                }
            ]
        }),
    )
    .await;
    assert!(
        patch_resp.error.is_none(),
        "canvas_graph_patch(sketch) failed: {:?}",
        patch_resp.error
    );

    let snap =
        load_graph_snapshot_via_ops(&store, "sketch-graph-320", None).expect("graph snapshot");
    let detail = snap
        .projection
        .nodes
        .iter()
        .find(|n| n.id == "n-detail")
        .expect("n-detail node exists");
    assert_eq!(detail.blocks.len(), 1);
    let block0 = serde_json::to_value(&detail.blocks[0]).expect("serialize sketch block");
    assert_eq!(block0["type"], "sketch");
    assert_eq!(block0["shapes"][0]["color"], "blue");
    assert_eq!(block0["shapes"][1]["color"], "teal");
}

#[test]
fn main_acp_and_sidecar_observer_prompts_guide_sketch_usage_in_both_locales() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let main_guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-320", locale);
        let obs_mcp = build_mcp_observer_instructions("acp-320", locale);
        let obs_sys = build_observer_system_prompt("acp-320", "default", locale);

        for text in [&main_guidance, &obs_mcp, &obs_sys] {
            assert!(
                text.contains("type: \"sketch\""),
                "guidance missing type: \"sketch\" for {:?}:\n{text}",
                locale
            );
        }
    }
}
