use hub_contracts::blocks::RichSketchBlock;
use hub_contracts::sketch::normalize_sketch_layout;
use serde_json::{json, Value};

#[test]
fn normalize_sketch_layout_defaults_to_free_and_accepts_stack() {
    assert_eq!(normalize_sketch_layout(None), "free");
    assert_eq!(normalize_sketch_layout(Some("")), "free");
    assert_eq!(normalize_sketch_layout(Some("free")), "free");
    assert_eq!(normalize_sketch_layout(Some("  STACK ")), "stack");
    assert_eq!(normalize_sketch_layout(Some("grid")), "free");
    assert_eq!(normalize_sketch_layout(Some("invalid-mode")), "free");
}

#[test]
fn validate_and_normalize_sketch_block_supports_stack_without_coords_and_falls_back_invalid_layout()
{
    let parsed_stack: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "id": "stack-board",
        "title": "竖向方案演进",
        "layout": "STACK",
        "columns": 2,
        "shapes": [
            {
                "id": "grp-1",
                "kind": "rect",
                "label": "阶段一 · 诊断",
                "color": "blue",
                "dashed": true,
                "columns": 2
            },
            {
                "id": "s1",
                "kind": "rect",
                "group": "grp-1",
                "text": "定位到主渲染循环无缓存命中",
                "color": "teal",
                "fill": true
            },
            {
                "id": "s2",
                "kind": "ellipse",
                "group": "grp-1",
                "text": "P95 延迟降低 64%",
                "color": "green",
                "fill": true
            },
            {
                "id": "link-1",
                "kind": "arrow",
                "from": "s1",
                "to": "s2",
                "label": "优化后",
                "color": "orange"
            }
        ]
    }))
    .expect("stack sketch without x/y/h should deserialize cleanly");
    let stack_block = serde_json::to_value(&parsed_stack).expect("serialize stack sketch");
    assert_eq!(stack_block["layout"], "stack");
    assert_eq!(stack_block["columns"], json!(2));
    assert!(stack_block.get("height").is_none());

    let shapes = stack_block["shapes"].as_array().expect("shapes array");
    assert_eq!(shapes.len(), 4);
    assert_eq!(shapes[0]["columns"], json!(2));
    assert_eq!(shapes[1]["group"], "grp-1");
    assert!(shapes[1].get("x").is_none());
    assert!(shapes[1].get("y").is_none());
    assert!(shapes[1].get("h").is_none());

    // Tall explicit height in stack mode is allowed up to 4000
    let parsed_tall: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "stack",
        "height": 2400,
        "shapes": [
            { "id": "a", "kind": "rect", "text": "Stage A" }
        ]
    }))
    .expect("tall stack should deserialize");
    let tall_stack = serde_json::to_value(&parsed_tall).expect("serialize tall stack");
    assert_eq!(tall_stack["height"], json!(2400.0));

    // Invalid layout silently falls back to "free"
    let parsed_invalid: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "masonry-unknown",
        "columns": 99,
        "shapes": [
            { "id": "a", "kind": "rect", "x": 10, "y": 10, "w": 120, "h": 60, "text": "Fallback" }
        ]
    }))
    .expect("invalid layout should safely fall back to free");
    let invalid_layout = serde_json::to_value(&parsed_invalid).expect("serialize fallback");
    assert_eq!(invalid_layout["layout"], "free");
    assert_eq!(invalid_layout["columns"], json!(2));
    assert_eq!(
        invalid_layout["shapes"][0]
            .get("kind")
            .and_then(Value::as_str),
        Some("rect")
    );
}
