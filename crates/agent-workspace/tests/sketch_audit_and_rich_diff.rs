use agent_workspace::{
    audit_sketch_block, collect_sketch_layout_warnings_in_blocks, compute_rich_step_diff,
};
use hub_contracts::blocks::{RichBlock, RichSketchBlock};
use serde_json::json;

#[test]
fn rich_step_diff_tracks_added_and_updated_flow_node_ids() {
    let prev = json!({
        "blocks": [
            {
                "id": "flow-main",
                "type": "diagram",
                "direction": "right",
                "nodes": [
                    { "id": "n1", "label": "Scan", "state": "doing" },
                    { "id": "n2", "label": "Parse", "state": "todo" }
                ],
                "edges": [
                    { "from": "n1", "to": "n2" }
                ]
            }
        ]
    });

    let next = json!({
        "blocks": [
            {
                "id": "flow-main",
                "type": "flow",
                "direction": "LR",
                "nodes": [
                    { "id": "n1", "label": "Scan", "state": "done" },
                    { "id": "n2", "label": "Parse", "state": "todo" },
                    { "id": "n3", "label": "Verify", "state": "doing" }
                ],
                "edges": [
                    { "from": "n1", "to": "n2" },
                    { "from": "n2", "to": "n3" }
                ]
            }
        ]
    });

    let diff = compute_rich_step_diff(Some(&prev), &next);
    assert_eq!(diff.added_block_ids, vec!["flow-main".to_string()]);
    assert!(diff.added_shape_ids.contains(&"n1".to_string()));
    assert!(diff.added_shape_ids.contains(&"n3".to_string()));
    assert!(!diff.added_shape_ids.contains(&"n2".to_string()));
}

#[test]
fn audit_sketch_block_detects_observer_acp_32a462b9_severe_overlap_and_suggests_coordinates() {
    let dirty_block: RichSketchBlock = serde_json::from_value(json!({
        "id": "observer-acp-32a462b9-board",
        "type": "sketch",
        "layout": "free",
        "width": 640,
        "height": 420,
        "shapes": [
            { "id": "check", "kind": "rect", "x": 270, "y": 110, "w": 220, "h": 88, "label": "check", "text": "权限校验" },
            { "id": "codeHit", "kind": "rect", "x": 270, "y": 122, "w": 220, "h": 88, "label": "codeHit", "text": "代码命中" },
            { "id": "cliQuery", "kind": "rect", "x": 270, "y": 136, "w": 220, "h": 88, "label": "cliQuery", "text": "CLI 查询" },
            { "id": "v2Gap", "kind": "rect", "x": 270, "y": 148, "w": 220, "h": 88, "label": "v2Gap", "text": "V2 缺口" }
        ]
    }))
    .expect("deserialize dirty sketch");

    let warnings = audit_sketch_block(&dirty_block);
    assert!(
        !warnings.is_empty(),
        "expected overlap audit warnings for dirty 4-box stack"
    );
    assert!(
        warnings[0].starts_with("SEVERE SKETCH OVERLAP:"),
        "expected top-pinned SEVERE SKETCH OVERLAP banner, got: {:?}",
        warnings
    );
    assert!(
        warnings.iter().any(|w| w.contains("type: \"flow\"")),
        "expected recommendation to switch to type: \"flow\": {:?}",
        warnings
    );
    assert!(
        warnings.iter().any(|w| w.contains("suggestedX=")
            && w.contains("suggestedY=")
            && w.contains("% overlap")),
        "expected conflict IDs, overlap percentage, and suggested coordinates: {:?}",
        warnings
    );
}

#[test]
fn audit_sketch_block_does_not_flag_valid_nested_parent_containment() {
    let nested_ok: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "free",
        "width": 560,
        "height": 260,
        "shapes": [
            { "id": "frame", "kind": "rect", "x": 20, "y": 20, "w": 460, "h": 180, "label": "Zone" },
            { "id": "card-a", "kind": "rect", "x": 40, "y": 60, "w": 180, "h": 90, "text": "Child A", "group": "frame" },
            { "id": "card-b", "kind": "rect", "x": 250, "y": 60, "w": 180, "h": 90, "text": "Child B", "group": "frame" }
        ]
    }))
    .expect("deserialize nested sketch");

    let warnings = audit_sketch_block(&nested_ok);
    assert!(
        !warnings.iter().any(|w| w.contains("overlap=")),
        "valid nested containment must not trigger sibling overlap warning: {:?}",
        warnings
    );
}

#[test]
fn geometry_auditor_flags_overlap_overflow_bounds_and_missing_dims_with_zero_nested_false_positives(
) {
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
