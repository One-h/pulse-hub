use hub_contracts::blocks::{RichBlock, RichBlockKind};
use hub_contracts::graph::validate_graph_node_blocks;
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
