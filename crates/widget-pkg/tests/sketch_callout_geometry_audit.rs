use hub_contracts::blocks::{RichBlock, RichCalloutBlock, RichSketchBlock};
use hub_contracts::graph::validate_graph_node_blocks;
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
