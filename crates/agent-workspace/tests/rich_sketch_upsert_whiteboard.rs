mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_existing_artifacts_summary_for_session,
    build_mcp_observer_instructions, build_observer_incremental_prompt,
    build_observer_system_prompt, resolve_rich_artifact_widget,
};
use common::{call_mcp_tool, in_memory_bus, structured_content, test_mcp_server_from_bus};
use hub_contracts::desktop::ResolvedLocale;
use serde_json::{json, Value};

#[tokio::test]
async fn sketch_auto_assigns_deterministic_block_ids_and_supports_append_items_upsert_remove_and_history(
) {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-sketch-upsert-338"),
        "tok",
    );

    // Step 1: canvas_deliver(rich) with surface/inkStyle/faded and two sketch blocks missing IDs
    let r1 = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "whiteboard-evolve-338",
            "kind": "rich",
            "title": "语义纠偏与白板演进",
            "summary": "Step 1: 初始排查假设",
            "sourceSessionId": "acp-main-338",
            "content": {
                "surface": "whiteboard",
                "inkStyle": "hand",
                "blocks": [
                    {
                        "id": "kpi-row",
                        "type": "row",
                        "children": [
                            { "id": "k-phase", "type": "kpi", "label": "阶段", "value": "1/3", "tone": "accent" }
                        ]
                    },
                    {
                        "type": "sketch",
                        "title": "主推演白板",
                        "layout": "stack",
                        "shapes": [
                            { "id": "misread", "kind": "rect", "text": "旧假设：URL 未转义", "color": "blue", "fill": true },
                            { "id": "probe-a", "kind": "rect", "text": "临时探针 A", "color": "orange" },
                            { "id": "arr-probe", "kind": "arrow", "from": "misread", "to": "probe-a", "label": "验证" },
                            { "id": "arr-explicit", "kind": "arrow", "from": "probe-a", "to": "misread", "points": [[100, 180], [100, 120]], "label": "保留显式折线" }
                        ]
                    },
                    {
                        "id": "old-callout",
                        "type": "callout",
                        "tone": "muted",
                        "faded": true,
                        "title": "早期背景说明",
                        "detail": "此阶段已沉淀为上下文背景"
                    }
                ]
            }
        }),
    )
    .await;
    assert!(r1.error.is_none(), "deliver step 1 failed: {:?}", r1.error);
    let c1 = structured_content(&r1);
    assert_eq!(c1["stepSeq"], json!(1));
    assert_eq!(c1["sketchBlockIds"], json!(["sketch-main"]));

    let (canonical_id, pkg1) =
        resolve_rich_artifact_widget(&store, "whiteboard-evolve-338").expect("resolve rich widget");
    let st1 = store
        .get_widget_state(&pkg1.manifest.id)
        .expect("read state")
        .expect("state exists")
        .state;
    assert_eq!(st1["surface"], json!("whiteboard"));
    assert_eq!(st1["inkStyle"], json!("hand"));
    assert_eq!(st1["blocks"][1]["id"], json!("sketch-main"));
    assert_eq!(st1["blocks"][2]["faded"], json!(true));

    // Step 2: append_items on sketch-main:
    //  - Upsert new shape `aligned` with `from: "misread"`
    //  - In-place update existing `misread` -> gray + dashed + updated text
    let r2 = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "whiteboard-evolve-338",
            "note": "纠偏旧假设并连接新结论",
            "ops": [
                {
                    "op": "append_items",
                    "blockId": "sketch-main",
                    "items": [
                        { "id": "misread", "color": "gray", "dashed": true, "text": "旧假设（已推翻）" },
                        { "id": "aligned", "kind": "ellipse", "text": "修正结论：资产链接需保留原始前缀", "color": "green", "fill": true },
                        { "id": "arr-fix", "kind": "arrow", "from": "misread", "to": "aligned", "label": "纠偏", "color": "green" }
                    ]
                }
            ]
        }),
    )
    .await;
    assert!(r2.error.is_none(), "patch step 2 failed: {:?}", r2.error);
    let c2 = structured_content(&r2);
    assert_eq!(c2["stepSeq"], json!(2));
    assert_eq!(c2["sketchBlockIds"], json!(["sketch-main"]));

    let st2 = store
        .get_widget_state(&pkg1.manifest.id)
        .expect("read state 2")
        .expect("state 2 exists")
        .state;
    let shapes2 = st2["blocks"][1]["shapes"].as_array().expect("shapes2");
    // No duplicate `misread`: 4 original + 2 new = 6
    assert_eq!(shapes2.len(), 6);
    let misread2 = shapes2
        .iter()
        .find(|s| s["id"] == json!("misread"))
        .expect("misread exists");
    assert_eq!(misread2["color"], json!("gray"));
    assert_eq!(misread2["dashed"], json!(true));
    assert_eq!(misread2["text"], json!("旧假设（已推翻）"));
    assert_eq!(misread2["kind"], json!("rect"));
    let arr_fix = shapes2
        .iter()
        .find(|s| s["id"] == json!("arr-fix"))
        .expect("arr-fix exists");
    assert_eq!(arr_fix["from"], json!("misread"));
    assert_eq!(arr_fix["to"], json!("aligned"));

    // Step 3: append_items removing `probe-a` -> cleans dangling `arr-probe` (no explicit points)
    // while keeping `arr-explicit` (has explicit points) and appending `next-check`.
    let r3 = call_mcp_tool(
        &mcp,
        3,
        "canvas_rich_patch",
        json!({
            "artifactId": "whiteboard-evolve-338",
            "note": "清理废弃探针并添加回归检查",
            "ops": [
                {
                    "op": "append_items",
                    "blockId": "sketch-main",
                    "items": [
                        { "id": "probe-a", "remove": true },
                        { "id": "next-check", "kind": "rect", "columns": 2, "text": "回归验证通过", "color": "teal", "fill": true },
                        { "id": "arr-next", "kind": "arrow", "from": "aligned", "to": "next-check", "color": "teal" }
                    ]
                }
            ]
        }),
    )
    .await;
    assert!(r3.error.is_none(), "patch step 3 failed: {:?}", r3.error);
    let c3 = structured_content(&r3);
    assert_eq!(c3["stepSeq"], json!(3));

    let st3 = store
        .get_widget_state(&pkg1.manifest.id)
        .expect("read state 3")
        .expect("state 3 exists")
        .state;
    let shapes3 = st3["blocks"][1]["shapes"].as_array().expect("shapes3");
    assert!(shapes3.iter().all(|s| s["id"] != json!("probe-a")));
    assert!(
        shapes3.iter().all(|s| s["id"] != json!("arr-probe")),
        "dangling connector without explicit points must be removed"
    );
    assert!(
        shapes3.iter().any(|s| s["id"] == json!("arr-explicit")),
        "connector with explicit points must be preserved"
    );
    assert!(shapes3.iter().any(|s| s["id"] == json!("next-check")));

    // Step 4: append_items 3rd consecutive call + append_block second anonymous sketch -> gets `sketch-2`
    let r4 = call_mcp_tool(
        &mcp,
        4,
        "canvas_rich_patch",
        json!({
            "artifactId": "whiteboard-evolve-338",
            "note": "第三步追加验收节点与第二块草图",
            "surface": "whiteboard",
            "inkStyle": "clean",
            "ops": [
                {
                    "op": "append_items",
                    "blockId": "sketch-main",
                    "items": [
                        { "id": "final-ok", "kind": "ellipse", "text": "闭环完成", "color": "green", "fill": true }
                    ]
                },
                {
                    "op": "append_block",
                    "block": {
                        "type": "sketch",
                        "layout": "stack",
                        "shapes": [
                            { "id": "s2-a", "kind": "rect", "text": "补充子图", "color": "violet", "fill": true }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(r4.error.is_none(), "patch step 4 failed: {:?}", r4.error);
    let c4 = structured_content(&r4);
    assert_eq!(c4["stepSeq"], json!(4));
    assert_eq!(c4["sketchBlockIds"], json!(["sketch-main", "sketch-2"]));

    // Verify update_block with mergeShapes: true also merges by id and audits geometry warnings
    let r5 = call_mcp_tool(
        &mcp,
        5,
        "canvas_rich_patch",
        json!({
            "artifactId": "whiteboard-evolve-338",
            "note": "mergeShapes 更新与几何体检",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "sketch-2",
                    "patch": {
                        "layout": "free",
                        "mergeShapes": true,
                        "shapes": [
                            { "id": "s2-a", "color": "teal", "text": "补充子图（已更新）" },
                            { "id": "s2-b", "kind": "rect", "x": 10, "y": 10, "w": 180, "h": 60, "text": "显式几何碰撞测试" },
                            { "id": "s2-c", "kind": "rect", "x": 20, "y": 20, "w": 180, "h": 60, "text": "重叠盒" }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(r5.error.is_none(), "patch step 5 failed: {:?}", r5.error);
    let c5 = structured_content(&r5);
    assert_eq!(c5["stepSeq"], json!(5));
    assert_eq!(c5["sketchBlockIds"], json!(["sketch-2"]));
    assert!(
        c5.get("layoutWarnings")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty()),
        "expected layoutWarnings from audit_sketch_geometry after merge: {c5}"
    );

    // Verify rich_history sequence, per-step shapeIds diffs, and step snapshot restoration
    let meta = store
        .get_rich_history_meta(&canonical_id, &pkg1.manifest.id)
        .expect("get rich history meta");
    assert_eq!(meta.total_steps, 5);
    assert_eq!(meta.latest_seq, 5);
    assert_eq!(meta.steps[0].seq, 1);
    assert!(meta.steps[0]
        .added_shape_ids
        .contains(&"misread".to_string()));
    assert_eq!(meta.steps[1].seq, 2);
    assert!(meta.steps[1]
        .added_shape_ids
        .contains(&"misread".to_string()));
    assert!(meta.steps[1]
        .added_shape_ids
        .contains(&"aligned".to_string()));
    assert_eq!(meta.steps[2].seq, 3);
    assert!(meta.steps[2]
        .added_shape_ids
        .contains(&"next-check".to_string()));
    assert_eq!(meta.steps[3].seq, 4);
    assert!(meta.steps[3]
        .added_shape_ids
        .contains(&"final-ok".to_string()));

    let snap1 = store
        .read_rich_step_snapshot(&canonical_id, &pkg1.manifest.id, Some(1))
        .expect("snapshot 1");
    assert_eq!(
        snap1.state["blocks"][1]["shapes"].as_array().map(Vec::len),
        Some(4)
    );
    let snap2 = store
        .read_rich_step_snapshot(&canonical_id, &pkg1.manifest.id, Some(2))
        .expect("snapshot 2");
    assert_eq!(
        snap2.state["blocks"][1]["shapes"].as_array().map(Vec::len),
        Some(6)
    );
    let snap3 = store
        .read_rich_step_snapshot(&canonical_id, &pkg1.manifest.id, Some(3))
        .expect("snapshot 3");
    assert!(snap3.state["blocks"][1]["shapes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s["id"] != json!("probe-a")));

    // Verify observer existing_artifacts_summary includes blockId and last <=6 non-connector shapeIds
    let summary = build_existing_artifacts_summary_for_session(&store, "acp-main-338", &[]);
    assert!(
        summary.contains("[sketch blockId=\"sketch-main\" shapes=\""),
        "summary missing sketch-main blockId & shapes:\n{summary}"
    );
    assert!(
        summary.contains("misread,aligned,next-check,final-ok"),
        "summary should list non-connector tail shapeIds and omit arrows:\n{summary}"
    );
    assert!(
        !summary.contains("arr-fix") && !summary.contains("arr-next"),
        "summary must exclude connector shapes:\n{summary}"
    );
    assert!(
        summary.contains("[sketch blockId=\"sketch-2\""),
        "summary should include second sketch blockId:\n{summary}"
    );
}

#[tokio::test]
async fn existing_artifacts_summary_caps_tail_non_connector_shapes_at_six() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-summary-cap-338"),
        "tok",
    );

    let mut shapes = Vec::new();
    for idx in 1..=9 {
        shapes.push(json!({
            "id": format!("n{idx}"),
            "kind": "rect",
            "text": format!("Node {idx}"),
            "color": "blue"
        }));
        if idx > 1 {
            shapes.push(json!({
                "id": format!("e{idx}"),
                "kind": "arrow",
                "from": format!("n{}", idx - 1),
                "to": format!("n{idx}")
            }));
        }
    }

    let res = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "cap-six-338",
            "kind": "rich",
            "title": "Tail Six Cap",
            "sourceSessionId": "acp-cap-338",
            "content": {
                "blocks": [
                    {
                        "type": "sketch",
                        "layout": "stack",
                        "shapes": shapes
                    }
                ]
            }
        }),
    )
    .await;
    assert!(res.error.is_none());

    let summary = build_existing_artifacts_summary_for_session(&store, "acp-cap-338", &[]);
    assert!(
        summary.contains("[sketch blockId=\"sketch-main\" shapes=\"n4,n5,n6,n7,n8,n9\"]"),
        "expected last 6 non-connector shapeIds, got:\n{summary}"
    );
}

#[test]
fn bilingual_observer_and_main_prompts_enforce_inplace_sketch_growth_and_anti_monochrome_recipes() {
    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let main = build_auto_deliver_artifacts_guidance_for_locale("acp-338", locale);
        let obs_mcp = build_mcp_observer_instructions("acp-338", locale);
        let obs_sys = build_observer_system_prompt("acp-338", "default", locale);
        let summary_title = match locale {
            ResolvedLocale::ZhCn => "排查",
            ResolvedLocale::EnUs => "Triage",
        };
        let obs_inc = build_observer_incremental_prompt(
            "acp-338",
            "default",
            "running",
            1,
            3,
            &format!("- artifactId=\"brief\" kind=rich title=\"{summary_title}\" v2 [sketch blockId=\"sketch-main\" shapes=\"misread,aligned\"]"),
            "[seq=2 Tool: read_file (completed)]",
            1,
            4,
            false,
            locale,
        );

        assert!(main.chars().count() <= 1100);
        for text in [&main, &obs_mcp, &obs_sys, &obs_inc] {
            assert!(
                text.contains("append_items"),
                "missing append_items guidance for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("columns: 2"),
                "missing columns: 2 recipe for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("group"),
                "missing group guidance for {:?}:\n{text}",
                locale
            );
            assert!(
                text.contains("ellipse"),
                "missing ellipse highlight guidance for {:?}:\n{text}",
                locale
            );
        }

        match locale {
            ResolvedLocale::ZhCn => {
                assert!(obs_mcp.contains("原地续画同一 sketch"));
                assert!(obs_sys.contains("按 id 更新/标灰旧图元"));
                assert!(obs_mcp.contains("禁用单列黑白无填充 rect 叠叠乐"));
                assert!(obs_sys.contains("禁用全 color: \"default\" 无填充单列 rect 叠叠乐"));
            }
            ResolvedLocale::EnUs => {
                assert!(obs_mcp.contains("evolve the same sketch in place"));
                assert!(obs_sys.contains("update/gray out old shapes by id"));
                assert!(obs_mcp.contains("no single-column default un-filled rect stacks"));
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
