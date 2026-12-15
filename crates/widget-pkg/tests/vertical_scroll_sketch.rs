use hub_contracts::blocks::RichSketchBlock;
use hub_contracts::sketch::{
    MAX_SKETCH_COORD, MAX_SKETCH_DIM, MAX_SKETCH_HEIGHT, MAX_SKETCH_SHAPES,
};
use serde_json::{json, Value};

#[test]
fn vertical_scroll_sketch_allows_height_up_to_6000_and_300_shapes() {
    assert_eq!(MAX_SKETCH_HEIGHT, 6000.0);
    assert_eq!(MAX_SKETCH_SHAPES, 300);
    assert_eq!(MAX_SKETCH_COORD, 8000.0);
    assert_eq!(MAX_SKETCH_DIM, 8000.0);

    let shapes: Vec<Value> = (0..220)
        .map(|i| {
            let y = 24.0 + (i as f64) * 15.0;
            json!({
                "id": format!("row-{i}"),
                "kind": if i % 5 == 0 { "rect" } else { "text" },
                "x": 24,
                "y": y,
                "w": 560,
                "h": 42,
                "text": format!("Stage {i} detailed checkpoint"),
                "color": if i % 2 == 0 { "blue" } else { "teal" },
                "size": 13
            })
        })
        .collect();

    let parsed: RichSketchBlock = serde_json::from_value(json!({
        "type": "sketch",
        "id": "vertical-scroll-pkg-test",
        "title": "Vertical Scroll Spec",
        "width": 620,
        "height": 3600,
        "style": "clean",
        "shapes": shapes
    }))
    .expect("620x3600 sketch with 220 shapes must pass deserialization");
    let block = serde_json::to_value(&parsed).expect("serialize sketch");

    assert_eq!(block["width"], json!(620.0));
    assert_eq!(block["height"], json!(3600.0));
    let out_shapes = block["shapes"].as_array().expect("shapes array");
    assert_eq!(out_shapes.len(), 220);
    assert_eq!(out_shapes[219]["y"], json!(24.0 + 219.0 * 15.0));
}
