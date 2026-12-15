use hub_contracts::blocks::RichSketchBlock;
use serde_json::json;

#[test]
fn validate_and_normalize_sketch_block_maps_all_semantic_aliases_and_hex_colors() {
    let parsed: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "layout": "stack",
        "width": 600,
        "shapes": [
            { "id": "s1", "kind": "rect", "label": "信息", "text": "正文", "color": "info" },
            { "id": "s2", "kind": "rect", "label": "成功", "text": "通过", "color": "success", "fill": true },
            { "id": "s3", "kind": "rect", "text": "告警", "color": "warning" },
            { "id": "s4", "kind": "rect", "text": "错误", "color": "danger" },
            { "id": "s5", "kind": "ellipse", "text": "结论", "color": "#8b5cf6", "fill": true },
            { "id": "s6", "kind": "rect", "text": "次要", "color": "muted" },
            { "id": "s7", "kind": "rect", "text": "蓝Hex", "color": "#3b82f6" },
            { "id": "s8", "kind": "rect", "text": "青Alias", "color": "cyan" },
            { "id": "s9", "kind": "rect", "text": "粉Alias", "color": "magenta" },
            { "id": "s10", "kind": "rect", "text": "未知", "color": "unknown-color" }
        ]
    }))
    .expect("sketch block with aliases and hex colors should deserialize cleanly");

    let block = serde_json::to_value(&parsed).expect("serialize sketch");
    let shapes = block["shapes"].as_array().expect("shapes array");
    let colors: Vec<&str> = shapes
        .iter()
        .map(|s| s["color"].as_str().unwrap_or(""))
        .collect();
    assert_eq!(
        colors,
        vec!["blue", "green", "orange", "red", "violet", "gray", "blue", "teal", "pink", "default"]
    );
}
