mod common;

use agent_workspace::resolve_rich_artifact_widget;
use common::{call_mcp_tool, in_memory_bus, structured_content, test_mcp_server_from_bus};
use serde_json::{json, Value};

#[tokio::test]
async fn mcp_deliver_and_rich_patch_record_step_history_diffs_and_restore_by_up_to_seq() {
    let (store, bus) = in_memory_bus();
    let mcp = test_mcp_server_from_bus(
        &store,
        &bus,
        std::env::temp_dir().join("pulse-hub-test-mcp-rich-history"),
        "tok",
    );

    // Step 1: canvas_deliver(kind: "rich") with KPI + sketch (2 initial shapes)
    let r1 = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "arch-evolution-329",
            "kind": "rich",
            "title": "Architecture Evolution",
            "summary": "Step 1: Intake layer",
            "content": {
                "blocks": [
                    { "id": "kpi-1", "type": "kpi", "label": "Stages", "value": "1" },
                    {
                        "id": "sketch-main",
                        "type": "sketch",
                        "width": 600,
                        "height": 700,
                        "style": "hand",
                        "shapes": [
                            { "id": "sh-1", "kind": "rect", "x": 40, "y": 30, "w": 160, "h": 60, "text": "Webhook" },
                            { "id": "sh-2", "kind": "rect", "x": 280, "y": 30, "w": 160, "h": 60, "text": "Router" }
                        ]
                    }
                ]
            }
        }),
    )
    .await;
    assert!(r1.error.is_none(), "deliver step 1 failed: {:?}", r1.error);
    let c1 = structured_content(&r1);
    assert_eq!(c1.get("stepSeq").and_then(Value::as_u64), Some(1));

    // Step 2: canvas_rich_patch with note + incremental sketch shapes
    let r2 = call_mcp_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "arch-evolution-329",
            "note": "Connect Webhook to Router and add Worker",
            "ops": [
                {
                    "op": "update_block",
                    "blockId": "kpi-1",
                    "patch": { "value": "2" }
                },
                {
                    "op": "update_block",
                    "blockId": "sketch-main",
                    "patch": {
                        "shapes": [
                            { "id": "sh-1", "kind": "rect", "x": 40, "y": 30, "w": 160, "h": 60, "text": "Webhook" },
                            { "id": "sh-2", "kind": "rect", "x": 280, "y": 30, "w": 160, "h": 60, "text": "Router" },
                            { "id": "sh-3", "kind": "arrow", "from": "sh-1", "to": "sh-2", "color": "blue" },
                            { "id": "sh-4", "kind": "rect", "x": 280, "y": 240, "w": 160, "h": 60, "text": "Worker", "color": "green", "fill": true }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(r2.error.is_none(), "patch step 2 failed: {:?}", r2.error);
    let c2 = structured_content(&r2);
    assert_eq!(c2.get("stepSeq").and_then(Value::as_u64), Some(2));

    // Step 3: canvas_rich_patch appending a timeline block
    let r3 = call_mcp_tool(
        &mcp,
        3,
        "canvas_rich_patch",
        json!({
            "artifactId": "arch-evolution-329",
            "note": "Add rollout timeline",
            "ops": [
                {
                    "op": "append_block",
                    "block": {
                        "id": "tl-rollout",
                        "type": "timeline",
                        "items": [
                            { "title": "Schema ready", "status": "done", "time": "10:00" }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(r3.error.is_none(), "patch step 3 failed: {:?}", r3.error);
    let c3 = structured_content(&r3);
    assert_eq!(c3.get("stepSeq").and_then(Value::as_u64), Some(3));

    // Step 4: canvas_deliver update (re-deliver updated rich card) also increments stepSeq cleanly
    let r4 = call_mcp_tool(
        &mcp,
        4,
        "canvas_deliver",
        json!({
            "artifactId": "arch-evolution-329",
            "kind": "rich",
            "title": "Architecture Evolution",
            "summary": "Step 4: Final verified state",
            "content": {
                "blocks": [
                    { "id": "kpi-1", "type": "kpi", "label": "Stages", "value": "4" },
                    {
                        "id": "sketch-main",
                        "type": "sketch",
                        "width": 600,
                        "height": 700,
                        "style": "hand",
                        "shapes": [
                            { "id": "sh-1", "kind": "rect", "x": 40, "y": 30, "w": 160, "h": 60, "text": "Webhook" },
                            { "id": "sh-2", "kind": "rect", "x": 280, "y": 30, "w": 160, "h": 60, "text": "Router" },
                            { "id": "sh-3", "kind": "arrow", "from": "sh-1", "to": "sh-2", "color": "blue" },
                            { "id": "sh-4", "kind": "rect", "x": 280, "y": 240, "w": 160, "h": 60, "text": "Worker", "color": "green", "fill": true },
                            { "id": "sh-5", "kind": "arrow", "from": "sh-2", "to": "sh-4", "color": "green" }
                        ]
                    },
                    {
                        "id": "tl-rollout",
                        "type": "timeline",
                        "items": [
                            { "title": "Schema ready", "status": "done", "time": "10:00" }
                        ]
                    },
                    { "id": "callout-final", "type": "callout", "tone": "success", "title": "Complete" }
                ]
            }
        }),
    )
    .await;
    assert!(r4.error.is_none(), "deliver step 4 failed: {:?}", r4.error);
    let c4 = structured_content(&r4);
    assert_eq!(c4.get("stepSeq").and_then(Value::as_u64), Some(4));

    let (canonical_id, pkg) =
        resolve_rich_artifact_widget(&store, "arch-evolution-329").expect("resolve rich widget");
    let meta = store
        .get_rich_history_meta(&canonical_id, &pkg.manifest.id)
        .expect("get meta");

    assert_eq!(meta.total_steps, 4);
    assert_eq!(meta.min_seq, 1);
    assert_eq!(meta.latest_seq, 4);

    assert_eq!(meta.steps[0].seq, 1);
    assert_eq!(meta.steps[0].note.as_deref(), Some("Step 1: Intake layer"));
    assert_eq!(meta.steps[0].added_block_ids, vec!["kpi-1", "sketch-main"]);
    assert_eq!(meta.steps[0].added_shape_ids, vec!["sh-1", "sh-2"]);

    assert_eq!(meta.steps[1].seq, 2);
    assert_eq!(
        meta.steps[1].note.as_deref(),
        Some("Connect Webhook to Router and add Worker")
    );
    assert_eq!(meta.steps[1].added_block_ids, vec!["kpi-1", "sketch-main"]);
    assert_eq!(meta.steps[1].added_shape_ids, vec!["sh-3", "sh-4"]);

    assert_eq!(meta.steps[2].seq, 3);
    assert_eq!(meta.steps[2].note.as_deref(), Some("Add rollout timeline"));
    assert_eq!(meta.steps[2].added_block_ids, vec!["tl-rollout"]);
    assert!(meta.steps[2].added_shape_ids.is_empty());

    assert_eq!(meta.steps[3].seq, 4);
    assert_eq!(
        meta.steps[3].note.as_deref(),
        Some("Step 4: Final verified state")
    );
    assert_eq!(
        meta.steps[3].added_block_ids,
        vec!["kpi-1", "sketch-main", "callout-final"]
    );
    assert_eq!(meta.steps[3].added_shape_ids, vec!["sh-5"]);

    // Verify upToSeq snapshot restoration for every step
    let s1 = store
        .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, Some(1))
        .expect("step 1");
    assert_eq!(
        s1.state["blocks"][1]["shapes"].as_array().map(Vec::len),
        Some(2)
    );
    let s2 = store
        .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, Some(2))
        .expect("step 2");
    assert_eq!(
        s2.state["blocks"][1]["shapes"].as_array().map(Vec::len),
        Some(4)
    );
    let s3 = store
        .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, Some(3))
        .expect("step 3");
    assert_eq!(s3.state["blocks"].as_array().map(Vec::len), Some(3));
    let s4 = store
        .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, Some(4))
        .expect("step 4");
    assert_eq!(s4.state["blocks"].as_array().map(Vec::len), Some(4));
    assert_eq!(
        s4.state["blocks"][1]["shapes"].as_array().map(Vec::len),
        Some(5)
    );
}
