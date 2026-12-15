use hub_contracts::blocks::RichSketchBlock;
use hub_contracts::sketch::{normalize_sketch_color, SKETCH_COLORS};
use serde_json::json;

#[test]
fn normalize_sketch_color_maps_all_semantic_and_common_aliases() {
    for canonical in SKETCH_COLORS {
        assert_eq!(normalize_sketch_color(Some(canonical)), *canonical);
        let upper = canonical.to_ascii_uppercase();
        assert_eq!(
            normalize_sketch_color(Some(&format!("  {upper}  "))),
            *canonical
        );
    }

    let expected_aliases = [
        ("info", "blue"),
        ("primary", "blue"),
        ("active", "blue"),
        ("sky", "blue"),
        ("azure", "blue"),
        ("success", "green"),
        ("ok", "green"),
        ("done", "green"),
        ("emerald", "green"),
        ("mint", "green"),
        ("warning", "orange"),
        ("warn", "orange"),
        ("pending", "orange"),
        ("amber", "orange"),
        ("gold", "orange"),
        ("danger", "red"),
        ("error", "red"),
        ("failed", "red"),
        ("critical", "red"),
        ("rose", "red"),
        ("crimson", "red"),
        ("accent", "violet"),
        ("purple", "violet"),
        ("indigo", "violet"),
        ("lavender", "violet"),
        ("cyan", "teal"),
        ("aqua", "teal"),
        ("turquoise", "teal"),
        ("magenta", "pink"),
        ("fuchsia", "pink"),
        ("muted", "gray"),
        ("secondary", "gray"),
        ("neutral", "gray"),
        ("slate", "gray"),
        ("zinc", "gray"),
    ];

    for (alias, expected) in expected_aliases {
        assert_eq!(
            normalize_sketch_color(Some(alias)),
            expected,
            "alias '{alias}' should map to '{expected}'"
        );
        assert_eq!(
            normalize_sketch_color(Some(&format!(" {} ", alias.to_ascii_uppercase()))),
            expected,
            "uppercase/padded alias '{alias}' should map to '{expected}'"
        );
    }
}

#[test]
fn normalize_sketch_color_maps_3_and_6_digit_hex_by_hsl_to_semantic_palette() {
    let expected_hex = [
        ("#3b82f6", "blue"),
        ("#60a5fa", "blue"),
        ("#00f", "blue"),
        ("#10b981", "green"),
        ("#22c55e", "green"),
        ("#0f0", "green"),
        ("#ef4444", "red"),
        ("#fb7185", "red"),
        ("#f00", "red"),
        ("#f59e0b", "orange"),
        ("#fb923c", "orange"),
        ("#eab308", "yellow"),
        ("#facc15", "yellow"),
        ("#ff0", "yellow"),
        ("#14b8a6", "teal"),
        ("#06b6d4", "teal"),
        ("#0ff", "teal"),
        ("#8b5cf6", "violet"),
        ("#a78bfa", "violet"),
        ("#ec4899", "pink"),
        ("#d946ef", "pink"),
        ("#f0f", "pink"),
        ("#6b7280", "gray"),
        ("#64748b", "gray"),
        ("#9ca3af", "gray"),
        ("#888", "gray"),
        ("#ffffff", "default"),
        ("#fff", "default"),
        ("#000000", "default"),
        ("#000", "default"),
    ];

    for (hex, expected) in expected_hex {
        assert_eq!(
            normalize_sketch_color(Some(hex)),
            expected,
            "hex '{hex}' should map to '{expected}'"
        );
        assert_eq!(
            normalize_sketch_color(Some(&hex.to_ascii_uppercase())),
            expected,
            "uppercase hex '{hex}' should map to '{expected}'"
        );
    }

    for invalid in [
        "",
        "   ",
        "#12",
        "#1234",
        "#12345678",
        "#gggggg",
        "rgb(255, 0, 0)",
        "var(--ph-danger)",
        "unknown-color",
    ] {
        assert_eq!(
            normalize_sketch_color(Some(invalid)),
            "default",
            "invalid color '{invalid}' should fall back to 'default'"
        );
    }
    assert_eq!(normalize_sketch_color(None), "default");
}

#[test]
fn validate_and_normalize_sketch_block_preserves_mapped_semantic_and_hex_colors() {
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
            { "id": "s6", "kind": "rect", "text": "次要", "color": "muted" }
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
        vec!["blue", "green", "orange", "red", "violet", "gray"]
    );
}
