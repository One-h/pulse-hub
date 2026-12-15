mod common;

use agent_workspace::{JsonRpcRequest, McpServer};
use common::test_mcp_server;
use hub_contracts::graph::{GraphEdgeKind, GraphGroupTone, GraphNodeStatus, GraphOp};
use serde_json::{json, Value};

async fn list_tools(mcp: &McpServer) -> Vec<Value> {
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(
        resp.error.is_none(),
        "tools/list unexpectedly failed: {:?}",
        resp.error
    );
    resp.result
        .expect("tools/list result")
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .expect("tools array")
}

fn find_tool<'a>(tools: &'a [Value], name: &str) -> &'a Value {
    tools
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some(name))
        .unwrap_or_else(|| panic!("tool '{name}' missing from tools/list"))
}

fn read_string_array(val: &Value, pointer: &str) -> Vec<String> {
    val.pointer(pointer)
        .and_then(Value::as_array)
        .unwrap_or_else(|| panic!("expected string array at JSON pointer '{pointer}' in {val}"))
        .iter()
        .map(|entry| {
            entry
                .as_str()
                .unwrap_or_else(|| panic!("expected string entry at '{pointer}', got {entry}"))
                .to_string()
        })
        .collect()
}

fn read_str<'a>(val: &'a Value, pointer: &str) -> &'a str {
    val.pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("expected string at JSON pointer '{pointer}' in {val}"))
}

fn expected_node_statuses() -> Vec<String> {
    // Exhaustive match guarantees compile-time failure if GraphNodeStatus gains a variant.
    for status in GraphNodeStatus::ALL {
        let _exhaustive = match status {
            GraphNodeStatus::Exploring => "exploring",
            GraphNodeStatus::Active => "active",
            GraphNodeStatus::Verified => "verified",
            GraphNodeStatus::Rejected => "rejected",
            GraphNodeStatus::Blocked => "blocked",
            GraphNodeStatus::Decided => "decided",
        };
        assert_eq!(status.as_str(), _exhaustive);
    }
    GraphNodeStatus::ALL_STRS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

fn expected_edge_kinds() -> Vec<String> {
    // Exhaustive match guarantees compile-time failure if GraphEdgeKind gains a variant.
    for kind in GraphEdgeKind::ALL {
        let _exhaustive = match kind {
            GraphEdgeKind::LeadsTo => "leads_to",
            GraphEdgeKind::Supports => "supports",
            GraphEdgeKind::Refutes => "refutes",
            GraphEdgeKind::EvolvesTo => "evolves_to",
            GraphEdgeKind::Spawns => "spawns",
        };
        assert_eq!(kind.as_str(), _exhaustive);
    }
    GraphEdgeKind::ALL_STRS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

fn expected_group_tones() -> Vec<String> {
    // Exhaustive match guarantees compile-time failure if GraphGroupTone gains a variant.
    for tone in GraphGroupTone::ALL {
        let _exhaustive = match tone {
            GraphGroupTone::Default => "default",
            GraphGroupTone::Neutral => "neutral",
            GraphGroupTone::Accent => "accent",
            GraphGroupTone::Info => "info",
            GraphGroupTone::Success => "success",
            GraphGroupTone::Warning => "warning",
            GraphGroupTone::Danger => "danger",
            GraphGroupTone::Muted => "muted",
        };
        assert_eq!(tone.as_str(), _exhaustive);
    }
    GraphGroupTone::ALL_STRS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

fn expected_graph_ops() -> Vec<String> {
    let samples = [
        GraphOp::UpsertGroup {
            id: "g1".into(),
            title: "Group".into(),
            tone: None,
        },
        GraphOp::AddNode {
            id: "n1".into(),
            title: "Node".into(),
            summary: None,
            status: GraphNodeStatus::Exploring,
            group_id: None,
            evidence: None,
            file_ref: None,
            url: None,
            session_id: None,
            tags: vec![],
            blocks: vec![],
        },
        GraphOp::UpdateNode {
            id: "n1".into(),
            title: Some("Updated".into()),
            summary: None,
            status: None,
            group_id: None,
            evidence: None,
            file_ref: None,
            url: None,
            reason: None,
            blocks: None,
        },
        GraphOp::AddEdge {
            id: None,
            from: "n1".into(),
            to: "n2".into(),
            kind: GraphEdgeKind::LeadsTo,
            label: None,
        },
        GraphOp::MarkMilestone {
            title: "Milestone".into(),
            summary: None,
        },
    ];
    for op in &samples {
        // Exhaustive match guarantees compile-time failure if GraphOp gains a variant.
        let _exhaustive = match op {
            GraphOp::UpsertGroup { .. } => "upsert_group",
            GraphOp::AddNode { .. } => "add_node",
            GraphOp::UpdateNode { .. } => "update_node",
            GraphOp::AddEdge { .. } => "add_edge",
            GraphOp::MarkMilestone { .. } => "mark_milestone",
        };
        assert_eq!(op.op_name(), _exhaustive);
        let serialized = serde_json::to_value(op).expect("serialize GraphOp");
        assert_eq!(
            serialized.get("op").and_then(Value::as_str),
            Some(_exhaustive)
        );
    }
    GraphOp::ALL_OP_NAMES
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

#[tokio::test]
async fn mcp_tools_list_living_graph_schemas_match_widget_pkg_enums() {
    let (mcp, _bus) = test_mcp_server();
    let tools = list_tools(&mcp).await;

    let expected_statuses = expected_node_statuses();
    let expected_edges = expected_edge_kinds();
    let _expected_tones = expected_group_tones();
    let expected_ops = expected_graph_ops();

    // 1. Validate slimmed canvas_deliver graph schema structure
    let deliver = find_tool(&tools, "canvas_deliver");
    let deliver_content_desc = read_str(deliver, "/inputSchema/properties/content/description");
    for graph_key in ["groups", "nodes", "edges", "milestones", "ops"] {
        assert!(
            deliver_content_desc.contains(graph_key),
            "canvas_deliver content.description missing graph key '{graph_key}': {deliver_content_desc}"
        );
    }

    let content_one_of = deliver
        .pointer("/inputSchema/properties/content/oneOf")
        .and_then(Value::as_array)
        .expect("canvas_deliver content must expose oneOf for string | object");
    assert!(
        content_one_of
            .iter()
            .any(|branch| branch.get("type").and_then(Value::as_str) == Some("string")),
        "canvas_deliver content.oneOf must allow string for markdown/html"
    );
    let object_branch = content_one_of
        .iter()
        .find(|branch| branch.get("type").and_then(Value::as_str) == Some("object"))
        .expect("canvas_deliver content.oneOf must include object branch for pr/rich/graph");

    assert_eq!(
        object_branch.get("additionalProperties"),
        Some(&Value::Bool(true)),
        "canvas_deliver content object branch must declare additionalProperties: true"
    );
    let deliver_op_variants = object_branch
        .pointer("/properties/ops/items/oneOf")
        .and_then(Value::as_array)
        .expect("canvas_deliver content.ops.items.oneOf");
    let deliver_ops: Vec<String> = deliver_op_variants
        .iter()
        .map(|v| read_str(v, "/properties/op/enum/0").to_string())
        .collect();
    assert_eq!(deliver_ops, expected_ops);

    // 2. Validate canvas_graph_patch schema enums match hub-contracts GraphOp single source of truth
    let patch = find_tool(&tools, "canvas_graph_patch");
    let patch_op_variants = patch
        .pointer("/inputSchema/properties/ops/items/oneOf")
        .and_then(Value::as_array)
        .expect("canvas_graph_patch ops.items.oneOf");
    let patch_ops: Vec<String> = patch_op_variants
        .iter()
        .map(|v| {
            let req = read_string_array(v, "/required");
            assert!(
                req.contains(&"op".to_string()),
                "GraphOp variant required must contain 'op', got {req:?}"
            );
            read_str(v, "/properties/op/enum/0").to_string()
        })
        .collect();
    assert_eq!(patch_ops, expected_ops);

    let add_node_variant = patch_op_variants
        .iter()
        .find(|v| v.pointer("/properties/op/enum/0").and_then(Value::as_str) == Some("add_node"))
        .expect("add_node variant");
    assert_eq!(
        read_string_array(add_node_variant, "/properties/status/enum"),
        expected_statuses
    );
    assert_eq!(
        add_node_variant
            .pointer("/properties/blocks/items/$ref")
            .and_then(Value::as_str),
        Some("#/definitions/RichBlock")
    );

    let add_edge_variant = patch_op_variants
        .iter()
        .find(|v| v.pointer("/properties/op/enum/0").and_then(Value::as_str) == Some("add_edge"))
        .expect("add_edge variant");
    assert_eq!(
        read_string_array(add_edge_variant, "/properties/kind/enum"),
        expected_edges
    );

    let ops_desc = read_str(patch, "/inputSchema/properties/ops/description");
    for op in &expected_ops {
        assert!(ops_desc.contains(op), "ops.description missing '{op}'");
    }
}

#[tokio::test]
async fn every_schema_advertised_graph_enum_value_is_accepted_at_runtime() {
    let (mcp, _bus) = test_mcp_server();
    let tools = list_tools(&mcp).await;
    let patch = find_tool(&tools, "canvas_graph_patch");
    let patch_op_variants = patch
        .pointer("/inputSchema/properties/ops/items/oneOf")
        .and_then(Value::as_array)
        .expect("canvas_graph_patch ops.items.oneOf");
    let add_node_variant = patch_op_variants
        .iter()
        .find(|v| v.pointer("/properties/op/enum/0").and_then(Value::as_str) == Some("add_node"))
        .expect("add_node variant");
    let add_edge_variant = patch_op_variants
        .iter()
        .find(|v| v.pointer("/properties/op/enum/0").and_then(Value::as_str) == Some("add_edge"))
        .expect("add_edge variant");

    let advertised_tones = expected_group_tones();
    let advertised_statuses = read_string_array(add_node_variant, "/properties/status/enum");
    let advertised_edges = read_string_array(add_edge_variant, "/properties/kind/enum");

    let groups: Vec<Value> = advertised_tones
        .iter()
        .enumerate()
        .map(|(i, tone)| {
            json!({
                "id": format!("g-{i}"),
                "title": format!("Tone {tone}"),
                "tone": tone,
            })
        })
        .collect();
    let nodes: Vec<Value> = advertised_statuses
        .iter()
        .enumerate()
        .map(|(i, status)| {
            json!({
                "id": format!("n-{i}"),
                "title": format!("Status {status}"),
                "status": status,
                "groupId": "g-0",
            })
        })
        .collect();
    let edges: Vec<Value> = advertised_edges
        .iter()
        .enumerate()
        .map(|(i, kind)| {
            json!({
                "from": "n-0",
                "to": format!("n-{}", (i % (advertised_statuses.len() - 1)) + 1),
                "kind": kind,
                "label": kind,
            })
        })
        .collect();

    // 1. canvas_deliver(kind: "graph") accepts every advertised tone, status, and edge kind
    let deliver_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "schema-enum-roundtrip",
                    "kind": "graph",
                    "title": "Schema Enum Roundtrip",
                    "content": {
                        "groups": groups,
                        "nodes": nodes,
                        "edges": edges
                    }
                }
            }),
        })
        .await;
    assert!(
        deliver_resp.error.is_none(),
        "canvas_deliver rejected schema-advertised graph enums: {:?}",
        deliver_resp.error
    );

    // 2. canvas_graph_patch accepts all 5 op discriminators with schema-advertised enum values
    let patch_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_graph_patch",
                "arguments": {
                    "artifactId": "schema-enum-roundtrip",
                    "ops": [
                        { "op": "upsert_group", "id": "g-extra", "title": "Extra", "tone": "neutral" },
                        { "op": "add_node", "id": "n-extra", "title": "Extra Node", "status": "active", "groupId": "g-extra" },
                        { "op": "update_node", "id": "n-extra", "status": "verified", "reason": "tested" },
                        { "op": "add_edge", "from": "n-0", "to": "n-extra", "kind": "spawns", "label": "follow-up" },
                        { "op": "mark_milestone", "title": "All enums verified" }
                    ]
                }
            }),
        })
        .await;
    assert!(
        patch_resp.error.is_none(),
        "canvas_graph_patch rejected schema-advertised ops: {:?}",
        patch_resp.error
    );

    // 3. Unknown status like "running" is still strictly rejected with expected variants
    let err_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(12)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "schema-enum-invalid",
                    "kind": "graph",
                    "title": "Invalid Status",
                    "content": {
                        "nodes": [{ "id": "n1", "title": "Bad", "status": "running" }]
                    }
                }
            }),
        })
        .await;
    let err_msg = err_resp
        .error
        .expect("unknown status 'running' must fail")
        .message;
    assert!(err_msg.contains("running"), "unexpected error: {err_msg}");
    for status in &advertised_statuses {
        assert!(
            err_msg.contains(status),
            "invalid status error '{err_msg}' should list '{status}'"
        );
    }
}
