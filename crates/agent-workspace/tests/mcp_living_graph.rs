mod common;

use agent_workspace::{
    build_default_acp_context_prompt, fork_artifact_graph, AcpSessionPool, ArtifactGraphForkParams,
    JsonRpcRequest, McpServer,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::graph::{
    contains_raw_html, validate_and_normalize_graph_op, validate_graph_ops_batch, GraphEdgeKind,
    GraphNodeStatus, GraphOp, MAX_GRAPH_PATCH_OPS,
};
use hub_store::StateStore;
use serde_json::{json, Value};
use std::sync::Arc;

async fn call_tool(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> Value {
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(id)),
            method: "tools/call".into(),
            params: json!({ "name": name, "arguments": arguments }),
        })
        .await;
    assert!(
        resp.error.is_none(),
        "tool {name} unexpectedly failed: {:?}",
        resp.error
    );
    resp.result
        .expect("result")
        .get("structuredContent")
        .cloned()
        .expect("structuredContent")
}

async fn call_tool_err(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> String {
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(id)),
            method: "tools/call".into(),
            params: json!({ "name": name, "arguments": arguments }),
        })
        .await;
    resp.error.expect("expected tool error").message
}

fn seed_acp_session(store: &StateStore, session_id: &str, title: &str, cwd: &str) {
    let now = EventBus::now_ms();
    let rec = AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: "default".into(),
        title: title.into(),
        engine: "claude".into(),
        command: None,
        args: vec![],
        cwd: cwd.into(),
        remote_session_id: None,
        model: Some("claude-sonnet".into()),
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 440,
        h: 320,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: Some("claude-sonnet".into()),
        available_models: vec![],
        model_switch_supported: false,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        prompt_capabilities: Default::default(),
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: now,
        updated_at: now,
    };
    store.upsert_acp_session(&rec).expect("seed session");
}

#[test]
fn graph_contract_validation_blocks_raw_html_unsafe_urls_and_oversized_batches() {
    assert!(contains_raw_html("<script>alert(1)</script>"));
    assert!(contains_raw_html("<img src=x onerror=alert(1)>"));
    assert!(contains_raw_html("<a href=\"https://example.com\">x</a>"));
    assert!(!contains_raw_html("P95 latency < 50ms and queue > 10"));
    assert!(!contains_raw_html("Vec<String> buffer check"));

    // Raw HTML in node summary must fail
    let html_op = GraphOp::AddNode {
        id: "n-xss".into(),
        title: "Check".into(),
        summary: Some("<div>injected</div>".into()),
        status: GraphNodeStatus::Exploring,
        group_id: None,
        evidence: None,
        file_ref: None,
        url: None,
        session_id: None,
        tags: vec![],
        blocks: vec![],
    };
    assert!(validate_and_normalize_graph_op(&html_op).is_err());

    // Dangerous URLs must fail
    for bad_url in [
        "javascript:alert(1)",
        "data:text/html,<h1>hi</h1>",
        "file:///etc/passwd",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let bad_url_op = GraphOp::AddNode {
            id: "n-url".into(),
            title: "Link".into(),
            summary: None,
            status: GraphNodeStatus::Exploring,
            group_id: None,
            evidence: None,
            file_ref: None,
            url: Some(bad_url.into()),
            session_id: None,
            tags: vec![],
            blocks: vec![],
        };
        assert!(
            validate_and_normalize_graph_op(&bad_url_op).is_err(),
            "expected URL '{bad_url}' to be rejected"
        );
    }

    // Valid https URL + technical inequality passes
    let ok_op = GraphOp::AddNode {
        id: "n-ok".into(),
        title: "Latency < 50ms check".into(),
        summary: Some("Verified p95 < 42ms on staging".into()),
        status: GraphNodeStatus::Verified,
        group_id: Some("g-verify".into()),
        evidence: Some("wrk benchmark: 38ms".into()),
        file_ref: Some("crates/core-bus/src/bus.rs:42".into()),
        url: Some("https://github.com/One-h/pulse-hub/issues/186".into()),
        session_id: None,
        tags: vec!["perf".into()],
        blocks: vec![],
    };
    assert!(validate_and_normalize_graph_op(&ok_op).is_ok());

    // Batch limit enforced
    let oversized: Vec<GraphOp> = (0..=MAX_GRAPH_PATCH_OPS)
        .map(|i| GraphOp::MarkMilestone {
            title: format!("m-{i}"),
            summary: None,
        })
        .collect();
    assert!(validate_graph_ops_batch(&oversized).is_err());
}

#[test]
fn prompt_mentions_living_graph_tools_within_three_lines() {
    let prompt = build_default_acp_context_prompt("dev-flow", Some("dev-flow"), "acp-graph-1");
    assert!(
        prompt.lines().count() <= 3,
        "default ACP context must stay <= 3 lines, got:\n{prompt}"
    );
    assert!(prompt.contains("canvas_deliver"));
    assert!(prompt.contains("canvas_graph_patch"));
    assert!(prompt.contains("canvas_graph_read"));
}

#[tokio::test]
async fn mcp_living_graph_deliver_patch_read_replay_and_sqlite_restart_recovery() {
    let db_path = std::env::temp_dir().join(format!(
        "pulse-hub-living-graph-{}.db",
        uuid::Uuid::new_v4()
    ));
    let store = StateStore::open_file(&db_path).expect("open sqlite file");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let mcp = McpServer::new(
        store.clone(),
        bus.clone(),
        std::env::temp_dir().join("pulse-hub-graph-exports"),
        "tok".into(),
    );
    let mut rx = bus.subscribe();

    // 1. Verify tools/list exposes canvas_graph_patch & canvas_graph_read
    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    let tools = list_resp
        .result
        .expect("tools/list")
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .expect("tools array");
    assert!(tools.iter().any(|t| t["name"] == "canvas_graph_patch"));
    assert!(tools.iter().any(|t| t["name"] == "canvas_graph_read"));

    // 2. Deliver empty Living Graph card via canvas_deliver(kind: "graph")
    let deliver = call_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "checkout-latency-debug",
            "kind": "graph",
            "title": "Checkout Latency Debug",
            "content": {},
            "summary": "Live root-cause investigation"
        }),
    )
    .await;
    assert_eq!(deliver["ok"], json!(true));
    assert_eq!(deliver["kind"], json!("graph"));
    let widget_id = deliver["widgetId"].as_str().expect("widgetId").to_string();

    let stored_pkg = store
        .get_widget(&widget_id)
        .expect("get widget")
        .expect("widget exists");
    assert_eq!(
        stored_pkg
            .manifest
            .artifact
            .as_ref()
            .expect("artifact meta")
            .kind,
        WidgetArtifactKind::Graph
    );

    // 3. Incrementally patch 8 steps including a rejected hypothesis (preserved, not deleted)
    let p1 = call_tool(
        &mcp,
        3,
        "canvas_graph_patch",
        json!({
            "artifactId": "checkout-latency-debug",
            "actor": "Claude Code",
            "note": "Initial symptoms and Redis lock hypothesis",
            "ops": [
                { "op": "upsert_group", "id": "g-symptom", "title": "Symptoms", "tone": "warning" },
                { "op": "upsert_group", "id": "g-hypo", "title": "Hypotheses", "tone": "accent" },
                { "op": "upsert_group", "id": "g-fix", "title": "Resolution", "tone": "success" },
                { "op": "add_node", "id": "n-sym", "title": "Checkout P99 spiked to 4.2s", "status": "blocked", "groupId": "g-symptom", "evidence": "Prometheus p99=4210ms" },
                { "op": "add_node", "id": "n-redis", "title": "Hypothesis A: Redis lock contention", "status": "exploring", "groupId": "g-hypo" },
                { "op": "add_edge", "from": "n-sym", "to": "n-redis", "kind": "leads_to", "label": "check locks" }
            ]
        }),
    )
    .await;
    assert_eq!(p1["startSeq"], json!(1));
    assert_eq!(p1["endSeq"], json!(6));
    assert_eq!(p1["totalSteps"], json!(6));

    // Verify hub.graph.patched broadcast was published
    let mut saw_graph_patch_event = false;
    while let Ok(ev) = rx.try_recv() {
        if ev.topic == "hub.graph.patched"
            && ev.payload.get("artifactId").and_then(Value::as_str)
                == Some("checkout-latency-debug")
        {
            saw_graph_patch_event = true;
        }
    }
    assert!(
        saw_graph_patch_event,
        "expected hub.graph.patched broadcast"
    );

    // Step 7: Refute Redis hypothesis (mark rejected with reason) + Step 8..10: DB pool root cause & decided fix
    let p2 = call_tool(
        &mcp,
        4,
        "canvas_graph_patch",
        json!({
            "artifactId": "checkout-latency-debug",
            "actor": "Claude Code",
            "note": "Ruled out Redis lock; DB pool exhausted",
            "ops": [
                {
                    "op": "update_node",
                    "id": "n-redis",
                    "status": "rejected",
                    "reason": "Redis INFO shows < 2ms lock wait and 0 contention"
                },
                {
                    "op": "add_node",
                    "id": "n-db",
                    "title": "Root cause: DB pool exhausted",
                    "status": "blocked",
                    "groupId": "g-hypo",
                    "fileRef": "src/db/pool.rs:88"
                },
                { "op": "add_edge", "from": "n-redis", "to": "n-db", "kind": "refutes", "label": "ruled out" },
                { "op": "add_node", "id": "n-fix", "title": "Raise pool + add statement timeout", "status": "decided", "groupId": "g-fix" },
                { "op": "add_edge", "from": "n-db", "to": "n-fix", "kind": "leads_to", "label": "mitigate" },
                { "op": "mark_milestone", "title": "Checkout latency stabilized" }
            ]
        }),
    )
    .await;
    assert_eq!(p2["startSeq"], json!(7));
    assert_eq!(p2["endSeq"], json!(12));

    // 4. Time-travel read at Step 7: n-redis is rejected, but n-db & n-fix MUST NOT exist!
    let read_step7 = call_tool(
        &mcp,
        5,
        "canvas_graph_read",
        json!({
            "artifactId": "checkout-latency-debug",
            "branchId": "main",
            "upToSeq": 7,
            "includeHistory": true
        }),
    )
    .await;
    let proj7 = &read_step7["projection"];
    assert_eq!(proj7["stepSeq"], json!(7));
    assert_eq!(proj7["totalSteps"], json!(12));
    let nodes7 = proj7["nodes"].as_array().expect("nodes at step 7");
    assert_eq!(nodes7.len(), 2);
    let redis_node = nodes7
        .iter()
        .find(|n| n["id"] == "n-redis")
        .expect("n-redis preserved as rejected");
    assert_eq!(redis_node["status"], json!("rejected"));
    assert!(
        !nodes7
            .iter()
            .any(|n| n["id"] == "n-db" || n["id"] == "n-fix"),
        "steps > 7 must be strictly excluded from Step 7 projection"
    );
    assert_eq!(read_step7["ops"].as_array().expect("ops").len(), 7);

    // 5. Reject XSS in canvas_graph_patch
    let err_msg = call_tool_err(
        &mcp,
        6,
        "canvas_graph_patch",
        json!({
            "artifactId": "checkout-latency-debug",
            "ops": [
                { "op": "add_node", "id": "n-bad", "title": "<script>evil()</script>", "status": "exploring" }
            ]
        }),
    )
    .await;
    assert!(err_msg.contains("HTML"), "unexpected error: {err_msg}");

    // 6. Simulate app restart: reopen same SQLite database file and confirm full graph recovery
    drop(mcp);
    drop(bus);
    let reopened = StateStore::open_file(&db_path).expect("reopen sqlite");
    let snapshot = reopened
        .get_graph_snapshot("checkout-latency-debug", Some("main"))
        .expect("recover graph snapshot");
    assert_eq!(snapshot.projection.total_steps, 12);
    assert_eq!(snapshot.projection.nodes.len(), 4);
    assert_eq!(snapshot.projection.milestones.len(), 1);
    assert_eq!(snapshot.branches.len(), 1);

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn fork_from_historical_step_isolates_future_conclusions_and_spawns_linked_acp_branch() {
    let (store, mcp, bus) = common::test_mcp_server_with_store();
    let cwd = std::env::temp_dir().to_string_lossy().to_string();
    seed_acp_session(&store, "acp-parent-debug", "Main Debugger", &cwd);

    // Build an AcpSessionPool wired to our EventBus with an inert command override (echo) so spawn succeeds in tests
    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok".into(),
    ));
    let mcp = mcp.with_acp_pool(pool.clone());

    call_tool(
        &mcp,
        10,
        "canvas_deliver",
        json!({
            "artifactId": "cache-strategy",
            "kind": "graph",
            "title": "Cache Architecture Evolution",
            "sourceSessionId": "acp-parent-debug",
            "content": {
                "groups": [
                    { "id": "g-explore", "title": "Exploration", "tone": "accent" }
                ],
                "nodes": [
                    { "id": "n1", "title": "Baseline read bottleneck", "status": "verified", "groupId": "g-explore" },
                    { "id": "n2", "title": "Try local LRU cache", "status": "rejected", "groupId": "g-explore", "summary": "Stale across pods" }
                ],
                "edges": [
                    { "from": "n1", "to": "n2", "kind": "leads_to" }
                ]
            }
        }),
    )
    .await;

    // Step 5 & 6 on main (AFTER our planned fork point at Step 4!)
    call_tool(
        &mcp,
        11,
        "canvas_graph_patch",
        json!({
            "artifactId": "cache-strategy",
            "branchId": "main",
            "ops": [
                { "op": "add_node", "id": "n-secret-future", "title": "Main-only Redis Cluster Conclusion", "status": "decided", "groupId": "g-explore", "summary": "FUTURE_ONLY_SECRET_CONCLUSION" },
                { "op": "add_edge", "from": "n1", "to": "n-secret-future", "kind": "evolves_to" }
            ]
        }),
    )
    .await;

    // Fork at Step 4 (right after initial 4 ops, strictly before Steps 5..6!)
    let fork_res = fork_artifact_graph(
        &store,
        &bus,
        &pool,
        ArtifactGraphForkParams {
            artifact_id: "cache-strategy".into(),
            from_branch: "main".into(),
            from_seq: 4,
            focus_node_id: Some("n1".into()),
            title: "Read/Write Replica Split".into(),
            engine: Some("claude".into()),
            prompt: "Evaluate PostgreSQL read replicas instead of distributed cache".into(),
            cwd: Some(cwd),
        },
    )
    .await
    .expect("fork_artifact_graph should succeed");

    assert!(fork_res.ok);
    assert_eq!(fork_res.branch.branch_id, "fork-1");
    assert_eq!(fork_res.branch.forked_from_branch.as_deref(), Some("main"));
    assert_eq!(fork_res.branch.forked_from_seq, Some(4));
    assert_eq!(fork_res.branch.forked_from_node_id.as_deref(), Some("n1"));
    assert_eq!(
        fork_res.session.parent_session_id.as_deref(),
        Some("acp-parent-debug"),
        "forked ACP session must establish lineage to parent session"
    );

    // STRICT ISOLATION CHECK: truncated_context MUST contain <= 4 facts and MUST NOT leak > 4 conclusion!
    assert!(fork_res
        .truncated_context
        .contains("Baseline read bottleneck"));
    assert!(fork_res.truncated_context.contains("Try local LRU cache"));
    assert!(
        !fork_res
            .truncated_context
            .contains("FUTURE_ONLY_SECRET_CONCLUSION"),
        "truncated fork context MUST NOT leak conclusions from steps > K!"
    );
    assert!(
        !fork_res
            .truncated_context
            .contains("Main-only Redis Cluster Conclusion"),
        "truncated fork context MUST NOT leak nodes created after Step K!"
    );
    assert!(fork_res.truncated_context.contains("branchId=\"fork-1\""));

    // New ACP session appends incremental patch to fork-1
    let fork_patch = call_tool(
        &mcp,
        12,
        "canvas_graph_patch",
        json!({
            "artifactId": "cache-strategy",
            "branchId": "fork-1",
            "sessionId": fork_res.session.session_id,
            "ops": [
                { "op": "add_node", "id": "n-replica", "title": "PostgreSQL Read Replica Pool", "status": "verified", "groupId": "g-explore" },
                { "op": "add_edge", "from": "n1", "to": "n-replica", "kind": "evolves_to", "label": "replica path" }
            ]
        }),
    )
    .await;
    assert_eq!(fork_patch["startSeq"], json!(5));
    assert_eq!(fork_patch["endSeq"], json!(6));

    // Reading fork-1 shows inherited 1..=4 + fork-1's 5..=6 (and NO main-only node)
    let read_fork = call_tool(
        &mcp,
        13,
        "canvas_graph_read",
        json!({ "artifactId": "cache-strategy", "branchId": "fork-1" }),
    )
    .await;
    let fork_nodes = read_fork["projection"]["nodes"]
        .as_array()
        .expect("fork nodes");
    assert!(fork_nodes.iter().any(|n| n["id"] == "n1"));
    assert!(fork_nodes.iter().any(|n| n["id"] == "n2"));
    assert!(fork_nodes.iter().any(|n| n["id"] == "n-replica"));
    assert!(!fork_nodes.iter().any(|n| n["id"] == "n-secret-future"));

    // Reading main remains untouched and does NOT contain fork-1's n-replica
    let read_main = call_tool(
        &mcp,
        14,
        "canvas_graph_read",
        json!({ "artifactId": "cache-strategy", "branchId": "main" }),
    )
    .await;
    let main_nodes = read_main["projection"]["nodes"]
        .as_array()
        .expect("main nodes");
    assert!(main_nodes.iter().any(|n| n["id"] == "n-secret-future"));
    assert!(!main_nodes.iter().any(|n| n["id"] == "n-replica"));

    // Clean up any background ACP session handles
    let _ = pool.destroy_session(&fork_res.session.session_id).await;
    let _ = GraphEdgeKind::Spawns;
}
