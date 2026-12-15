mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_truncated_fork_context,
    project_graph_at_step_via_ops, JsonRpcRequest, McpServer,
};
use common::test_mcp_server_with_store;
use hub_contracts::blocks::RichBlock;
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::graph::{
    validate_graph_node_blocks, GraphNodeStatus, GraphOp, MAX_GRAPH_NODE_BLOCKS,
    MAX_GRAPH_NODE_BLOCKS_BYTES, MAX_GRAPH_NODE_BLOCK_DEPTH, MAX_GRAPH_NODE_TOTAL_BLOCKS,
};
use serde_json::{json, Value};

const TINY_PNG_DATA_URL: &str =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=";

async fn call_tool(
    mcp: &McpServer,
    id: i64,
    name: &str,
    arguments: Value,
) -> Result<Value, String> {
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(id)),
            method: "tools/call".into(),
            params: json!({
                "name": name,
                "arguments": arguments,
            }),
        })
        .await;
    if let Some(err) = resp.error {
        return Err(err.message);
    }
    let result = resp.result.expect("tool call result");
    let text = result
        .pointer("/content/0/text")
        .and_then(Value::as_str)
        .expect("MCP text content");
    serde_json::from_str(text).map_err(|e| format!("invalid tool JSON: {e}"))
}

#[tokio::test]
async fn graph_rich_nodes_deliver_patch_replay_and_fork_isolation() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    // 1. canvas_deliver(kind: "graph") with rich node blocks (including shorthand table columns & safe raster image)
    let deliver_out = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "tap-commission-graph",
            "kind": "graph",
            "title": "TAP Commission Split Graph",
            "content": {
                "groups": [
                    { "id": "g-rules", "title": "Rate Rules", "tone": "accent" },
                    { "id": "g-settle", "title": "Settlement", "tone": "success" }
                ],
                "nodes": [
                    {
                        "id": "n-matrix",
                        "title": "Multi-Case Rate Matrix",
                        "summary": "Platform vs creator split by tier",
                        "status": "active",
                        "groupId": "g-rules",
                        "fileRef": "services/billing/commission.ts:88",
                        "blocks": [
                            {
                                "id": "tbl-rates",
                                "type": "table",
                                "columns": ["Case", "Creator", "Platform"],
                                "rows": [
                                    { "Case": "Standard", "Creator": "80%", "Platform": "20%" },
                                    { "Case": "VIP", "Creator": "85%", "Platform": "15%" }
                                ]
                            },
                            {
                                "id": "img-sample",
                                "type": "image",
                                "src": TINY_PNG_DATA_URL,
                                "alt": "Rate tier preview"
                            }
                        ]
                    }
                ]
            }
        }),
    )
    .await
    .expect("deliver rich graph");

    assert_eq!(deliver_out.get("ok"), Some(&json!(true)));

    // Verify table shorthand columns were normalized to { key, label } objects in projection
    let read_step3 = call_tool(
        &mcp,
        2,
        "canvas_graph_read",
        json!({
            "artifactId": "tap-commission-graph",
            "includeHistory": true
        }),
    )
    .await
    .expect("read initial graph");

    let node_v1 = read_step3
        .pointer("/projection/nodes/0")
        .expect("n-matrix node");
    assert_eq!(node_v1.pointer("/blocks/0/type"), Some(&json!("table")));
    assert_eq!(
        node_v1.pointer("/blocks/0/columns/0"),
        Some(&json!({ "key": "Case", "label": "Case" }))
    );
    assert_eq!(node_v1.pointer("/blocks/1/type"), Some(&json!("image")));
    assert_eq!(
        node_v1.pointer("/blocks/1/src"),
        Some(&json!(TINY_PNG_DATA_URL))
    );
    let step_after_deliver = read_step3
        .pointer("/projection/stepSeq")
        .and_then(Value::as_u64)
        .expect("stepSeq");
    assert_eq!(step_after_deliver, 3);

    // 2. canvas_graph_patch: update ONLY `blocks` on n-matrix, and add another rich node with row/kpi/callout/tabs
    let patch_out = call_tool(
        &mcp,
        3,
        "canvas_graph_patch",
        json!({
            "artifactId": "tap-commission-graph",
            "note": "Refresh matrix with Enterprise tier & settlement KPIs",
            "ops": [
                {
                    "op": "update_node",
                    "id": "n-matrix",
                    "blocks": [
                        {
                            "id": "tbl-rates",
                            "type": "table",
                            "columns": ["Case", "Creator", "Platform"],
                            "rows": [
                                { "Case": "Standard", "Creator": "80%", "Platform": "20%" },
                                { "Case": "VIP", "Creator": "85%", "Platform": "15%" },
                                { "Case": "Enterprise", "Creator": "90%", "Platform": "10%" }
                            ]
                        }
                    ]
                },
                {
                    "op": "add_node",
                    "id": "n-settle",
                    "title": "Settlement Summary",
                    "status": "verified",
                    "groupId": "g-settle",
                    "blocks": [
                        {
                            "type": "row",
                            "children": [
                                { "type": "kpi", "label": "GMV", "value": "$42.8K", "delta": "+14%" },
                                { "type": "kpi", "label": "Take Rate", "value": "16.2%", "tone": "success" }
                            ]
                        },
                        {
                            "type": "tabs",
                            "tabs": [
                                {
                                    "id": "checks",
                                    "label": "Checks",
                                    "blocks": [
                                        {
                                            "type": "checklist",
                                            "items": [
                                                { "label": "Tax withheld", "checked": true },
                                                { "label": "Payout queued", "checked": false }
                                            ]
                                        }
                                    ]
                                },
                                {
                                    "id": "risk",
                                    "label": "Risk",
                                    "blocks": [
                                        {
                                            "type": "callout",
                                            "title": "Chargeback buffer active",
                                            "tone": "warning"
                                        }
                                    ]
                                }
                            ]
                        }
                    ]
                },
                {
                    "op": "add_edge",
                    "from": "n-matrix",
                    "to": "n-settle",
                    "kind": "leads_to",
                    "label": "settle"
                }
            ]
        }),
    )
    .await
    .expect("patch rich nodes");

    assert_eq!(patch_out.get("ok"), Some(&json!(true)));

    // 3. Time-travel replay (upToSeq = 3) must show original 2-row table & NOT n-settle
    let historical = call_tool(
        &mcp,
        4,
        "canvas_graph_read",
        json!({
            "artifactId": "tap-commission-graph",
            "upToSeq": 3
        }),
    )
    .await
    .expect("read upToSeq=3");

    let hist_nodes = historical
        .pointer("/projection/nodes")
        .and_then(Value::as_array)
        .expect("historical nodes");
    assert_eq!(hist_nodes.len(), 1);
    assert_eq!(
        hist_nodes[0]
            .pointer("/blocks/0/rows")
            .and_then(Value::as_array)
            .map(Vec::len),
        Some(2),
        "upToSeq=3 must preserve the original 2-row table before Step 4 update_node"
    );

    // Latest projection (Step 6) must have 3-row table & n-settle with 2 blocks
    let latest = call_tool(
        &mcp,
        5,
        "canvas_graph_read",
        json!({
            "artifactId": "tap-commission-graph",
            "includeHistory": true
        }),
    )
    .await
    .expect("read latest");

    let latest_nodes = latest
        .pointer("/projection/nodes")
        .and_then(Value::as_array)
        .expect("latest nodes");
    assert_eq!(latest_nodes.len(), 2);
    assert_eq!(
        latest_nodes[0]
            .pointer("/blocks/0/rows")
            .and_then(Value::as_array)
            .map(Vec::len),
        Some(3)
    );
    assert_eq!(
        latest_nodes[0]
            .pointer("/history/1/blocks/0/rows")
            .and_then(Value::as_array)
            .map(Vec::len),
        Some(3)
    );
    assert_eq!(
        latest_nodes[1]
            .pointer("/blocks")
            .and_then(Value::as_array)
            .map(Vec::len),
        Some(2)
    );

    // 4. Branch fork at Step 3 strictly inherits Step 3 blocks and isolates Step 4..6 updates
    let fork_branch = store
        .create_graph_fork_branch(
            "tap-commission-graph",
            "main",
            3,
            Some("n-matrix"),
            "Flat 15% Experiment",
            None,
            1_700_000_000_000,
        )
        .expect("create fork branch at step 3");

    let fork_proj =
        project_graph_at_step_via_ops(&store, "tap-commission-graph", &fork_branch.branch_id, None)
            .expect("project fork branch");
    assert_eq!(fork_proj.nodes.len(), 1);
    assert_eq!(fork_proj.nodes[0].blocks.len(), 2);
    let fork_block_0 =
        serde_json::to_value(&fork_proj.nodes[0].blocks[0]).expect("serialize fork block 0");
    assert_eq!(
        fork_block_0
            .pointer("/rows")
            .and_then(Value::as_array)
            .map(Vec::len),
        Some(2)
    );

    let fork_ctx = build_truncated_fork_context(
        &fork_proj,
        &fork_branch,
        Some("n-matrix"),
        "Evaluate flat 15% platform fee across all tiers",
    );
    assert!(
        fork_ctx.contains("blocks: 2 (table, image)"),
        "fork context should summarize embedded blocks up to fromSeq: {fork_ctx}"
    );
    assert!(
        !fork_ctx.contains("n-settle"),
        "fork context must not leak nodes added after fromSeq"
    );

    // Append a new rich block update exclusively on the forked branch
    store
        .append_graph_ops(
            "tap-commission-graph",
            &fork_branch.branch_id,
            None,
            Some("Tester"),
            Some("Flat fee trial"),
            &[GraphOp::UpdateNode {
                id: "n-matrix".into(),
                title: None,
                summary: None,
                status: Some(GraphNodeStatus::Decided),
                group_id: None,
                evidence: None,
                file_ref: None,
                url: None,
                reason: Some("Flat fee chosen on fork".into()),
                blocks: Some(vec![serde_json::from_value::<RichBlock>(json!({
                    "type": "kpi",
                    "label": "Flat Rate",
                    "value": "15%"
                }))
                .expect("kpi block")]),
            }],
            1_700_000_001_000,
        )
        .expect("append op on fork");

    let fork_after =
        project_graph_at_step_via_ops(&store, "tap-commission-graph", &fork_branch.branch_id, None)
            .expect("project fork after append");
    assert_eq!(fork_after.nodes[0].blocks.len(), 1);
    assert_eq!(fork_after.nodes[0].blocks[0].block_type(), "kpi");

    // Main branch remains untouched
    let main_after = project_graph_at_step_via_ops(&store, "tap-commission-graph", "main", None)
        .expect("project main after fork append");
    assert_eq!(main_after.nodes.len(), 2);
    assert_eq!(main_after.nodes[0].blocks[0].block_type(), "table");
}

#[test]
fn graph_rich_nodes_reject_invalid_block_types_unsafe_media_and_limits() {
    // 1. Unsupported block type
    let bad_type: Vec<RichBlock> =
        vec![
            serde_json::from_value(json!({ "type": "script_eval", "code": "alert(1)" }))
                .expect("unknown block"),
        ];
    assert!(validate_graph_node_blocks(&bad_type, "test").is_err());

    // 2. Unsafe media URLs in image and media_compare
    for bad_src in [
        "javascript:alert(1)",
        "vbscript:msgbox(1)",
        "data:image/svg+xml,<svg onload=alert(1)></svg>",
        "data:text/html,<h1>xss</h1>",
        "https://cdn.example.com/vector.svg",
        "http://169.254.169.254/latest/meta-data/icon.png",
        "/assets/../../etc/passwd.png",
        "asset://localhost/../../secret.png",
    ] {
        let img_block: Vec<RichBlock> =
            vec![serde_json::from_value(json!({ "type": "image", "src": bad_src })).expect("img")];
        assert!(
            validate_graph_node_blocks(&img_block, "img").is_err(),
            "expected unsafe image src '{bad_src}' to be rejected"
        );
        let cmp_block: Vec<RichBlock> = vec![serde_json::from_value(json!({
            "type": "media_compare",
            "before": { "src": TINY_PNG_DATA_URL },
            "after": { "src": bad_src }
        }))
        .expect("cmp")];
        assert!(
            validate_graph_node_blocks(&cmp_block, "cmp").is_err(),
            "expected unsafe media_compare src '{bad_src}' to be rejected"
        );
    }

    // 3. Exceeding top-level block limit
    let too_many: Vec<RichBlock> = (0..=MAX_GRAPH_NODE_BLOCKS)
        .map(|i| {
            serde_json::from_value(json!({ "type": "kpi", "label": format!("K{i}"), "value": i }))
                .expect("kpi")
        })
        .collect();
    assert!(validate_graph_node_blocks(&too_many, "too-many").is_err());

    // 4. Exceeding total nested block count
    let nested_children: Vec<Value> = (0..MAX_GRAPH_NODE_TOTAL_BLOCKS)
        .map(|i| json!({ "type": "kpi", "label": format!("N{i}"), "value": i }))
        .collect();
    let too_many_nested: Vec<RichBlock> = vec![serde_json::from_value(
        json!({ "type": "grid", "columns": 2, "children": nested_children }),
    )
    .expect("grid")];
    assert!(validate_graph_node_blocks(&too_many_nested, "too-many-nested").is_err());

    // 5. Exceeding nesting depth
    let mut deep = json!({ "type": "kpi", "label": "Leaf", "value": "1" });
    for _ in 0..=MAX_GRAPH_NODE_BLOCK_DEPTH {
        deep = json!({ "type": "row", "children": [deep] });
    }
    let deep_blocks: Vec<RichBlock> = vec![serde_json::from_value(deep).expect("nested row")];
    assert!(validate_graph_node_blocks(&deep_blocks, "too-deep").is_err());

    // 6. Exceeding payload byte size limit
    let huge_md = "x".repeat(MAX_GRAPH_NODE_BLOCKS_BYTES + 128);
    let oversized: Vec<RichBlock> =
        vec![
            serde_json::from_value(json!({ "type": "markdown", "content": huge_md })).expect("md"),
        ];
    assert!(validate_graph_node_blocks(&oversized, "oversized").is_err());
}

#[test]
fn acp_guidance_mentions_inline_graph_blocks_for_both_locales() {
    let zh = build_auto_deliver_artifacts_guidance_for_locale("acp-304", ResolvedLocale::ZhCn);
    let en = build_auto_deliver_artifacts_guidance_for_locale("acp-304", ResolvedLocale::EnUs);

    assert!(zh.contains("blocks"), "zh guidance missing 'blocks': {zh}");
    assert!(zh.contains("table"), "zh guidance missing 'table': {zh}");
    assert!(en.contains("blocks"), "en guidance missing 'blocks': {en}");
    assert!(en.contains("table"), "en guidance missing 'table': {en}");
    assert!(
        en.chars().count() <= 1100,
        "en guidance exceeded 1100-char budget: {}",
        en.chars().count()
    );
}
