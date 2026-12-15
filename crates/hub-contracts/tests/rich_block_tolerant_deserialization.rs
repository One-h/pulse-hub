//! Rust-specific boundary and API tests for `RichBlock`.
//! Shared cross-boundary tolerant parsing conformance cases live in `fixtures/rich-blocks/`
//! and are verified by `crates/hub-contracts/tests/rich_blocks_conformance.rs` and
//! `tests/rich-blocks-conformance.test.ts`.

use hub_contracts::blocks::{RichBlock, RichBlockKind, RichKpiBlock, RichTone};
use serde_json::{json, Value};

#[test]
fn rejects_invalid_rust_strict_deserialization_boundaries() {
    assert!(serde_json::from_value::<RichTone>(json!("not-a-tone")).is_err());
    assert!(serde_json::from_value::<RichBlock>(json!({
        "type": "sketch",
        "shapes": [{ "id": "bad", "kind": "star" }]
    }))
    .is_err());
    assert!(serde_json::from_value::<RichBlock>(json!({
        "type": "sketch"
    }))
    .is_err());
    assert!(serde_json::from_value::<RichBlock>(json!({
        "type": "callout"
    }))
    .is_err());
}

#[test]
fn all_18_variants_and_unknown_variant_round_trip_verbatim() {
    assert_eq!(RichBlockKind::ALL.len(), 18);

    let unknown_raw = json!({
        "type": "custom_plugin_widget_v9",
        "id": "u-1",
        "faded": true,
        "customPayload": {
            "nestedArray": [1, "two", { "three": 3 }],
            "flag": false
        },
        "extraTag": "keep-me"
    });
    let parsed_unknown: RichBlock =
        serde_json::from_value(unknown_raw.clone()).expect("unknown type must deserialize");
    assert!(parsed_unknown.is_unknown());
    assert_eq!(parsed_unknown.block_type(), "custom_plugin_widget_v9");
    assert_eq!(parsed_unknown.id(), Some("u-1"));
    assert_eq!(parsed_unknown.faded(), Some(true));

    let round_tripped: Value =
        serde_json::to_value(&parsed_unknown).expect("unknown must serialize verbatim");
    assert_eq!(round_tripped, unknown_raw);

    // Ensure serialization outputs canonical "kpi" tag and fields
    let single_kpi: RichBlock = serde_json::from_value(json!({
        "type": "kpi",
        "title": "Latency",
        "value": 12.5,
        "tone": "info"
    }))
    .expect("kpi");
    let v = serde_json::to_value(&single_kpi).expect("serialize kpi");
    assert_eq!(v["type"], json!("kpi"));
    assert_eq!(v["label"], json!("Latency"));
    assert_eq!(v["tone"], json!("accent"));
    let _: RichKpiBlock = serde_json::from_value(v).expect("re-deserialize kpi");
}
