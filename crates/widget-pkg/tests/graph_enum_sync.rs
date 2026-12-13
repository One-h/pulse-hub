use hub_contracts::graph::{
    validate_and_normalize_graph_op, GraphEdgeKind, GraphGroupTone, GraphNodeStatus, GraphOp,
};
use schemars::schema_for;
use serde_json::Value;

fn extract_root_enum(schema: Value) -> Vec<String> {
    schema
        .get("enum")
        .and_then(Value::as_array)
        .expect("root JSON Schema must expose an enum array")
        .iter()
        .map(|v| {
            v.as_str()
                .expect("schema enum entry must be a string")
                .to_string()
        })
        .collect()
}

fn extract_graph_op_discriminators(schema: Value) -> Vec<String> {
    schema
        .get("oneOf")
        .and_then(Value::as_array)
        .expect("GraphOp JSON Schema must expose oneOf variants")
        .iter()
        .map(|variant| {
            let op_enum = variant
                .pointer("/properties/op/enum")
                .and_then(Value::as_array)
                .expect("GraphOp variant must expose properties.op.enum");
            assert_eq!(op_enum.len(), 1, "each GraphOp variant has one op tag");
            op_enum[0]
                .as_str()
                .expect("GraphOp op tag must be string")
                .to_string()
        })
        .collect()
}

#[test]
fn graph_enum_constants_match_schemars_and_serde_single_source_of_truth() {
    let status_schema = serde_json::to_value(schema_for!(GraphNodeStatus)).expect("status schema");
    let status_from_schema = extract_root_enum(status_schema);
    let status_from_const: Vec<String> = GraphNodeStatus::ALL_STRS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(status_from_const, status_from_schema);
    assert_eq!(GraphNodeStatus::ALL.len(), GraphNodeStatus::ALL_STRS.len());
    for (variant, expected) in GraphNodeStatus::ALL
        .iter()
        .zip(GraphNodeStatus::ALL_STRS.iter())
    {
        assert_eq!(variant.as_str(), *expected);
        let serialized = serde_json::to_value(variant).expect("serialize status");
        assert_eq!(serialized, Value::String((*expected).to_string()));
    }

    let edge_schema = serde_json::to_value(schema_for!(GraphEdgeKind)).expect("edge schema");
    let edge_from_schema = extract_root_enum(edge_schema);
    let edge_from_const: Vec<String> = GraphEdgeKind::ALL_STRS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(edge_from_const, edge_from_schema);
    assert_eq!(GraphEdgeKind::ALL.len(), GraphEdgeKind::ALL_STRS.len());
    for (variant, expected) in GraphEdgeKind::ALL
        .iter()
        .zip(GraphEdgeKind::ALL_STRS.iter())
    {
        assert_eq!(variant.as_str(), *expected);
        let serialized = serde_json::to_value(variant).expect("serialize edge kind");
        assert_eq!(serialized, Value::String((*expected).to_string()));
    }

    let tone_schema = serde_json::to_value(schema_for!(GraphGroupTone)).expect("tone schema");
    let tone_from_schema = extract_root_enum(tone_schema);
    let tone_from_const: Vec<String> = GraphGroupTone::ALL_STRS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(tone_from_const, tone_from_schema);
    assert_eq!(GraphGroupTone::ALL.len(), GraphGroupTone::ALL_STRS.len());
    for (variant, expected) in GraphGroupTone::ALL
        .iter()
        .zip(GraphGroupTone::ALL_STRS.iter())
    {
        assert_eq!(variant.as_str(), *expected);
        assert_eq!(GraphGroupTone::parse(expected), Some(*variant));
        assert_eq!(
            GraphGroupTone::parse(&expected.to_ascii_uppercase()),
            Some(*variant)
        );
        let serialized = serde_json::to_value(variant).expect("serialize tone");
        assert_eq!(serialized, Value::String((*expected).to_string()));

        let validated = validate_and_normalize_graph_op(&GraphOp::UpsertGroup {
            id: format!("g-{expected}"),
            title: format!("Group {expected}"),
            tone: Some((*expected).to_string()),
        })
        .expect("every GraphGroupTone variant must pass validation");
        assert_eq!(validated.op_name(), "upsert_group");
    }

    let op_schema = serde_json::to_value(schema_for!(GraphOp)).expect("op schema");
    let op_from_schema = extract_graph_op_discriminators(op_schema);
    let op_from_const: Vec<String> = GraphOp::ALL_OP_NAMES
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(op_from_const, op_from_schema);
}

#[test]
fn invalid_group_tone_error_lists_all_supported_variants() {
    let err = validate_and_normalize_graph_op(&GraphOp::UpsertGroup {
        id: "g-bad".into(),
        title: "Bad".into(),
        tone: Some("neon".into()),
    })
    .expect_err("unsupported tone must fail")
    .to_string();

    for tone in GraphGroupTone::ALL_STRS {
        assert!(
            err.contains(tone),
            "expected tone error '{err}' to mention '{tone}'"
        );
    }
}
