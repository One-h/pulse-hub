use hub_contracts::graph::{normalize_callout_block, validate_and_normalize_graph_node_blocks};
use hub_contracts::sketch::{
    audit_sketch_block, collect_sketch_layout_warnings_in_blocks,
    validate_and_normalize_sketch_block,
};
use serde_json::json;

#[test]
fn sketch_and_callout_alias_normalization_covers_width_height_content_and_body() {
    let mut sketch = json!({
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
    validate_and_normalize_sketch_block(&mut sketch, "test.sketch")
        .expect("sketch normalization succeeds");

    let shapes = sketch["shapes"].as_array().expect("shapes array");
    assert_eq!(shapes[0]["w"], json!(210.0));
    assert_eq!(shapes[0]["h"], json!(90.0));
    assert_eq!(
        shapes[0]["text"],
        json!("根因与修复对比\n支持 width/height/content 别名")
    );
    assert_eq!(shapes[1]["w"], json!(180.0));
    assert_eq!(shapes[1]["h"], json!(84.0));

    let mut callout_content = json!({
        "type": "callout",
        "title": "关键结论",
        "content": "通过 `content` 字段传入的正文不应空白",
        "tone": "warning"
    });
    normalize_callout_block(&mut callout_content);
    assert_eq!(
        callout_content["detail"],
        json!("通过 `content` 字段传入的正文不应空白")
    );

    let mut callout_body = json!({
        "type": "callout",
        "title": "回退结论",
        "body": "通过 `body` 字段传入的正文同样可见"
    });
    normalize_callout_block(&mut callout_body);
    assert_eq!(
        callout_body["detail"],
        json!("通过 `body` 字段传入的正文同样可见")
    );

    let mut callout_text = json!({
        "type": "callout",
        "title": "文本结论",
        "text": "通过 `text` 字段传入的正文同样可见"
    });
    normalize_callout_block(&mut callout_text);
    assert_eq!(
        callout_text["detail"],
        json!("通过 `text` 字段传入的正文同样可见")
    );

    // Explicit detail takes precedence over aliases
    let mut callout_explicit = json!({
        "type": "callout",
        "title": "显式优先",
        "detail": "canonical detail",
        "content": "fallback content"
    });
    normalize_callout_block(&mut callout_explicit);
    assert_eq!(callout_explicit["detail"], json!("canonical detail"));

    // Graph node blocks normalize both sketch and callout aliases
    let normalized_graph_blocks =
        validate_and_normalize_graph_node_blocks(&[callout_content, sketch], "graph.node.blocks")
            .expect("graph node blocks normalize cleanly");
    assert_eq!(
        normalized_graph_blocks[0]["detail"],
        json!("通过 `content` 字段传入的正文不应空白")
    );
    assert_eq!(normalized_graph_blocks[1]["shapes"][0]["w"], json!(210.0));
}

#[test]
fn geometry_auditor_flags_overlap_overflow_bounds_and_missing_dims_with_zero_nested_false_positives(
) {
    // 1. Valid parent-child nesting must produce ZERO warnings
    let valid_nested = json!({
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
    });
    let nested_warnings = audit_sketch_block(&valid_nested);
    assert!(
        nested_warnings.is_empty(),
        "valid parent-child nested sketch must emit zero warnings, got: {nested_warnings:?}"
    );

    // 2. Sibling overlap, text overflow (including ellipse 0.7x), out-of-bounds, and missing w/h
    let defective = json!({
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
    });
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
