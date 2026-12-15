use hub_contracts::blocks::{RichBlock, RichBlockKind, RichSketchBlock};
use hub_contracts::graph::validate_graph_node_blocks;
use hub_contracts::rich::compute_rich_step_diff;
use hub_contracts::sketch::audit_sketch_block;
use serde_json::json;

#[test]
fn normalizes_diagram_alias_direction_shapes_colors_states_sub_and_groups() {
    let raw_blocks = vec![json!({
        "id": "diag-1",
        "type": "diagram",
        "direction": "down",
        "groups": [
            { "id": "api", "label": "API 层", "color": "sky" }
        ],
        "nodes": [
            {
                "id": "entry",
                "label": "请求入口",
                "sub": "Gateway",
                "shape": "ellipse",
                "state": "done",
                "group": "api"
            },
            {
                "id": "branch",
                "label": "命中缓存?",
                "sublabel": "L1 TTL",
                "sub": "ignored when sublabel present",
                "shape": "diamond",
                "color": "amber",
                "state": "doing"
            },
            {
                "id": "fallback",
                "label": "回源查询",
                "state": "failed",
                "group": "origin"
            }
        ],
        "edges": [
            { "from": "entry", "to": "branch", "color": "teal" },
            { "from": "branch", "to": "fallback", "label": "Miss", "dashed": true }
        ]
    })];

    let parsed: Vec<RichBlock> = raw_blocks
        .into_iter()
        .map(|v| serde_json::from_value(v).expect("deserialize diagram->flow"))
        .collect();
    let normalized =
        validate_graph_node_blocks(&parsed, "test").expect("valid diagram->flow block");
    let flow = serde_json::to_value(&normalized[0]).expect("serialize flow");
    assert_eq!(flow["type"], json!("flow"));
    assert_eq!(flow["direction"], json!("TB"));
    assert_eq!(flow["groups"][0]["color"], json!("blue"));

    let nodes = flow["nodes"].as_array().expect("nodes");
    assert_eq!(nodes[0]["shape"], json!("ellipse"));
    assert_eq!(nodes[0]["state"], json!("done"));
    assert_eq!(nodes[0]["sublabel"], json!("Gateway"));
    assert!(nodes[0].get("sub").is_none());

    assert_eq!(nodes[1]["shape"], json!("diamond"));
    assert_eq!(nodes[1]["color"], json!("orange"));
    assert_eq!(nodes[1]["sublabel"], json!("L1 TTL"));
    assert_eq!(nodes[1]["state"], json!("doing"));

    assert!(nodes[2].get("shape").is_none() || nodes[2]["shape"] == json!("rect"));
    assert_eq!(nodes[2]["state"], json!("failed"));

    assert_eq!(
        RichBlockKind::parse_alias("diagram"),
        Some(RichBlockKind::Flow)
    );
    assert_eq!(
        RichBlockKind::parse_alias("flow"),
        Some(RichBlockKind::Flow)
    );
}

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
