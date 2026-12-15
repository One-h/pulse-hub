use hub_contracts::blocks::{RichBlock, RichCalloutBlock, RichSketchBlock};
use hub_contracts::graph::validate_graph_node_blocks;
use hub_contracts::sketch::{audit_sketch_block, collect_sketch_layout_warnings_in_blocks};
use serde_json::json;

#[test]
fn sketch_and_callout_alias_normalization_covers_width_height_content_and_body() {
    let raw_sketch = json!({
        "type": "sketch",
        "width": 640,
        "height": 360,
        "shapes": [
            {
                "id": "r1",
                "kind": "rect",
                "x": 20,
                "y": 20,
                "width": 210,
                "height": 90,
                "content": "根因与修复对比\n支持 width/height/content 别名"
            },
            {
                "id": "e1",
                "kind": "ellipse",
                "x": 280,
                "y": 30,
                "width": 180,
                "height": 84,
                "label": "92% 通过率"
            }
        ]
    });
    let parsed_sketch: RichSketchBlock =
        serde_json::from_value(raw_sketch.clone()).expect("sketch deserialization succeeds");
    let sketch = serde_json::to_value(&parsed_sketch).expect("serialize sketch");

    let shapes = sketch["shapes"].as_array().expect("shapes array");
    assert_eq!(shapes[0]["w"], json!(210.0));
    assert_eq!(shapes[0]["h"], json!(90.0));
    assert_eq!(
        shapes[0]["text"],
        json!("根因与修复对比\n支持 width/height/content 别名")
    );
    assert_eq!(shapes[1]["w"], json!(180.0));
    assert_eq!(shapes[1]["h"], json!(84.0));

    let raw_callout_content = json!({
        "type": "callout",
        "title": "关键结论",
        "content": "通过 `content` 字段传入的正文不应空白",
        "tone": "warning"
    });
    let callout_content: RichCalloutBlock =
        serde_json::from_value(raw_callout_content.clone()).expect("callout content");
    assert_eq!(
        callout_content.detail.as_deref(),
        Some("通过 `content` 字段传入的正文不应空白")
    );

    let callout_body: RichCalloutBlock = serde_json::from_value(json!({
        "type": "callout",
        "title": "回退结论",
        "body": "通过 `body` 字段传入的正文同样可见"
    }))
    .expect("callout body");
    assert_eq!(
        callout_body.detail.as_deref(),
        Some("通过 `body` 字段传入的正文同样可见")
    );

    let callout_text: RichCalloutBlock = serde_json::from_value(json!({
        "type": "callout",
        "title": "文本结论",
        "text": "通过 `text` 字段传入的正文同样可见"
    }))
    .expect("callout text");
    assert_eq!(
        callout_text.detail.as_deref(),
        Some("通过 `text` 字段传入的正文同样可见")
    );

    // Explicit detail takes precedence over aliases
    let callout_explicit: RichCalloutBlock = serde_json::from_value(json!({
        "type": "callout",
        "title": "显式优先",
        "detail": "canonical detail",
        "content": "fallback content"
    }))
    .expect("callout explicit");
    assert_eq!(callout_explicit.detail.as_deref(), Some("canonical detail"));

    // Graph node blocks normalize both sketch and callout aliases
    let input_blocks = vec![
        serde_json::from_value::<RichBlock>(raw_callout_content).expect("callout block"),
        serde_json::from_value::<RichBlock>(raw_sketch).expect("sketch block"),
    ];
    let normalized_graph_blocks = validate_graph_node_blocks(&input_blocks, "graph.node.blocks")
        .expect("graph node blocks normalize cleanly");
    let v0 = serde_json::to_value(&normalized_graph_blocks[0]).expect("serialize v0");
    let v1 = serde_json::to_value(&normalized_graph_blocks[1]).expect("serialize v1");
    assert_eq!(v0["detail"], json!("通过 `content` 字段传入的正文不应空白"));
    assert_eq!(v1["shapes"][0]["w"], json!(210.0));
}

#[test]
fn geometry_auditor_flags_overlap_overflow_bounds_and_missing_dims_with_zero_nested_false_positives(
) {
    // 1. Valid parent-child nesting must produce ZERO warnings
    let valid_nested: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "width": 640,
        "height": 360,
        "shapes": [
            {
                "id": "group-outer",
                "kind": "rect",
                "x": 16,
                "y": 16,
                "w": 320,
                "h": 220,
                "label": "核心分区",
                "dashed": true
            },
            {
                "id": "child-1",
                "kind": "rect",
                "x": 28,
                "y": 54,
                "w": 138,
                "h": 78,
                "text": "子模块 A"
            },
            {
                "id": "child-2",
                "kind": "rect",
                "x": 182,
                "y": 54,
                "w": 138,
                "h": 78,
                "text": "子模块 B"
            },
            {
                "id": "focus-ell",
                "kind": "ellipse",
                "x": 360,
                "y": 40,
                "w": 220,
                "h": 110,
                "text": "完成率 96%"
            }
        ]
    }))
    .expect("valid nested sketch");
    let nested_warnings = audit_sketch_block(&valid_nested);
    assert!(
        nested_warnings.is_empty(),
        "valid parent-child nested sketch must emit zero warnings, got: {nested_warnings:?}"
    );

    // 2. Sibling overlap, text overflow (including ellipse 0.7x), out-of-bounds, and missing w/h
    let defective: RichBlock = serde_json::from_value(json!({
        "type": "sketch",
        "width": 400,
        "height": 260,
        "shapes": [
            {
                "id": "sib-a",
                "kind": "rect",
                "x": 20,
                "y": 20,
                "w": 140,
                "h": 64,
                "text": "节点 A"
            },
            {
                "id": "sib-b",
                "kind": "rect",
                "x": 90,
                "y": 40,
                "w": 140,
                "h": 64,
                "text": "节点 B"
            },
            {
                "id": "tight-ell",
                "kind": "ellipse",
                "x": 250,
                "y": 20,
                "w": 110,
                "h": 48,
                "text": "这是一段明显超出椭圆 0.7 倍有效书写宽度与高度限制的长结论文案"
            },
            {
                "id": "oob-box",
                "kind": "rect",
                "x": 310,
                "y": 190,
                "w": 140,
                "h": 90,
                "text": "越界"
            },
            {
                "id": "missing-dims",
                "kind": "rect",
                "x": 20,
                "y": 140,
                "label": "缺失宽高的自由布局卡片"
            }
        ]
    }))
    .expect("defective sketch block");
    let warnings = collect_sketch_layout_warnings_in_blocks(&[defective]);
    let joined = warnings.join("\n");

    assert!(
        warnings
            .iter()
            .any(|w| w.contains("sib-a") && w.contains("sib-b") && w.contains("overlap")),
        "expected sibling overlap warning, got:\n{joined}"
    );
    assert!(
        warnings
            .iter()
            .any(|w| w.contains("tight-ell") && w.contains("overflow")),
        "expected ellipse text overflow warning, got:\n{joined}"
    );
    assert!(
        warnings
            .iter()
            .any(|w| w.contains("oob-box") && w.contains("exceeds canvas bounds")),
        "expected out-of-bounds warning, got:\n{joined}"
    );
    assert!(
        warnings
            .iter()
            .any(|w| w.contains("missing-dims") && w.contains("missing 'w' and 'h'")),
        "expected missing w/h fallback warning, got:\n{joined}"
    );
}
