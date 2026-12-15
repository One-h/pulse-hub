mod common;

use agent_workspace::{load_graph_snapshot_via_ops, McpServer};
use serde_json::Value;

const MAX_SINGLE_TOOL_BYTES: usize = 20_000;
const MAX_TOTAL_TOOLS_BYTES: usize = 90_000;
const MAX_CANVAS_DELIVER_BYTES: usize = 18_500;
const MAX_CANVAS_RICH_PATCH_BYTES: usize = 17_500;
const MAX_CANVAS_GRAPH_PATCH_BYTES: usize = 17_500;

fn check_schema_invariants(
    node: &Value,
    root_defs: Option<&serde_json::Map<String, Value>>,
    path: &str,
    violations: &mut Vec<String>,
) {
    let Some(obj) = node.as_object() else {
        if let Some(arr) = node.as_array() {
            for (i, item) in arr.iter().enumerate() {
                check_schema_invariants(item, root_defs, &format!("{path}[{i}]"), violations);
            }
        }
        return;
    };

    if obj.contains_key("$schema") {
        violations.push(format!("{path}: forbidden keyword '$schema'"));
    }
    if obj.contains_key("minItems") {
        violations.push(format!("{path}: forbidden keyword 'minItems'"));
    }
    if obj.contains_key("maxItems") {
        violations.push(format!("{path}: forbidden keyword 'maxItems'"));
    }
    if obj.get("type").and_then(Value::as_str) == Some("array") && !obj.contains_key("items") {
        violations.push(format!("{path}: array schema missing required 'items'"));
    }
    if let Some(reference) = obj.get("$ref").and_then(Value::as_str) {
        let valid = reference
            .strip_prefix("#/definitions/")
            .is_some_and(|name| root_defs.is_some_and(|defs| defs.contains_key(name)));
        if !valid {
            violations.push(format!("{path}: unresolved '$ref' '{reference}'"));
        }
    }

    for (key, val) in obj {
        if matches!(key.as_str(), "properties" | "definitions") {
            if let Some(props) = val.as_object() {
                for (prop_name, prop_schema) in props {
                    check_schema_invariants(
                        prop_schema,
                        root_defs,
                        &format!("{path}.{key}.{prop_name}"),
                        violations,
                    );
                }
            }
        } else if matches!(key.as_str(), "items" | "additionalProperties") {
            check_schema_invariants(val, root_defs, &format!("{path}.{key}"), violations);
        } else if matches!(key.as_str(), "oneOf" | "anyOf" | "allOf") {
            if let Some(branches) = val.as_array() {
                for (idx, branch) in branches.iter().enumerate() {
                    check_schema_invariants(
                        branch,
                        root_defs,
                        &format!("{path}.{key}[{idx}]"),
                        violations,
                    );
                }
            }
        }
    }
}

#[test]
fn mcp_tool_schemas_obey_size_budget_and_strict_compatibility_invariants() {
    let tools_val = McpServer::tool_definitions();
    let tools = tools_val
        .as_array()
        .expect("McpServer::tool_definitions() must return a JSON array");

    assert_eq!(
        tools.len(),
        29,
        "expected 29 registered MCP tools, got {}",
        tools.len()
    );

    let mut total_bytes = 0usize;
    let mut size_violations = Vec::new();
    let mut schema_violations = Vec::new();

    for tool in tools {
        let name = tool
            .get("name")
            .and_then(Value::as_str)
            .expect("tool must have string name");
        let serialized = serde_json::to_string(tool).expect("serialize tool definition");
        let bytes = serialized.len();
        total_bytes += bytes;

        if bytes > MAX_SINGLE_TOOL_BYTES {
            size_violations.push(format!(
                "{name}: {bytes} B exceeds single-tool limit {MAX_SINGLE_TOOL_BYTES} B"
            ));
        }
        match name {
            "canvas_deliver" => {
                if bytes > MAX_CANVAS_DELIVER_BYTES {
                    size_violations.push(format!(
                        "canvas_deliver: {bytes} B exceeds target {MAX_CANVAS_DELIVER_BYTES} B"
                    ));
                }
                let content_obj = tool
                    .pointer("/inputSchema/properties/content/oneOf")
                    .and_then(Value::as_array)
                    .and_then(|branches| {
                        branches
                            .iter()
                            .find(|b| b.get("type").and_then(Value::as_str) == Some("object"))
                    })
                    .expect("canvas_deliver content object branch");
                assert_eq!(
                    content_obj.get("additionalProperties"),
                    Some(&Value::Bool(true)),
                    "canvas_deliver content object schema must declare additionalProperties: true"
                );
            }
            "canvas_rich_patch" => {
                if bytes > MAX_CANVAS_RICH_PATCH_BYTES {
                    size_violations.push(format!(
                        "canvas_rich_patch: {bytes} B exceeds target {MAX_CANVAS_RICH_PATCH_BYTES} B"
                    ));
                }
                let op_branches = tool
                    .pointer("/inputSchema/properties/ops/items/oneOf")
                    .and_then(Value::as_array)
                    .expect("canvas_rich_patch ops.items.oneOf");
                let update_branch = op_branches
                    .iter()
                    .find(|b| {
                        b.pointer("/properties/op/enum/0").and_then(Value::as_str)
                            == Some("update_block")
                    })
                    .expect("update_block branch");
                assert_eq!(
                    update_branch.pointer("/properties/patch/additionalProperties"),
                    Some(&Value::Bool(true)),
                    "canvas_rich_patch update_block.patch must declare additionalProperties: true"
                );
            }
            "canvas_graph_patch" => {
                if bytes > MAX_CANVAS_GRAPH_PATCH_BYTES {
                    size_violations.push(format!(
                        "canvas_graph_patch: {bytes} B exceeds target {MAX_CANVAS_GRAPH_PATCH_BYTES} B"
                    ));
                }
                let op_branches = tool
                    .pointer("/inputSchema/properties/ops/items/oneOf")
                    .and_then(Value::as_array)
                    .expect("canvas_graph_patch ops.items.oneOf");
                assert_eq!(
                    op_branches.len(),
                    5,
                    "canvas_graph_patch ops.items.oneOf must cover all 5 GraphOp variants"
                );
            }
            _ => {}
        }

        let input_schema = tool
            .get("inputSchema")
            .unwrap_or_else(|| panic!("tool '{name}' missing inputSchema"));
        let root_defs = input_schema.get("definitions").and_then(Value::as_object);
        check_schema_invariants(
            input_schema,
            root_defs,
            &format!("{name}.inputSchema"),
            &mut schema_violations,
        );
    }

    let full_array_bytes = serde_json::to_string(&tools_val)
        .expect("serialize all tool definitions")
        .len();
    assert!(
        total_bytes <= MAX_TOTAL_TOOLS_BYTES,
        "sum of MCP tool definitions {total_bytes} B exceeds {MAX_TOTAL_TOOLS_BYTES} B"
    );

    assert!(
        schema_violations.is_empty(),
        "MCP tool schema invariant violations:\n{}",
        schema_violations.join("\n")
    );
    assert!(
        size_violations.is_empty(),
        "MCP tool size budget violations:\n{}",
        size_violations.join("\n")
    );
    assert!(
        full_array_bytes <= MAX_TOTAL_TOOLS_BYTES,
        "total MCP tool_definitions() size {full_array_bytes} B exceeds {MAX_TOTAL_TOOLS_BYTES} B"
    );
}

#[tokio::test]
#[ignore = "real local AGY CLI end-to-end verification (run with --ignored --nocapture)"]
async fn e2e_real_agy_loads_and_invokes_deliver_rich_patch_graph_patch_and_honors_turn1_system_prompt(
) {
    use agent_workspace::{
        build_mcp_router, detect_available_agents, AcpSessionPool, AcpSessionSpec,
    };
    use common::{create_temp_dir, in_memory_bus, make_acp_card};
    use core_bus::bind_local_listener;
    use hub_contracts::acp::AcpPermissionMode;
    use hub_contracts::canvas::DEFAULT_CANVAS_ID;
    use hub_contracts::ipc::AcpTimelineItemRecord;
    use std::sync::Arc;
    use tokio::time::{timeout, Duration};

    let detected = std::env::var("PULSE_HUB_LOCALE")
        .or_else(|_| std::env::var("LC_ALL"))
        .or_else(|_| std::env::var("LANG"))
        .ok();
    eprintln!(
        "E2E_ENV_LOCALE={:?} (LANG={:?}, LC_ALL={:?}, LC_MESSAGES={:?}, PULSE_HUB_LOCALE={:?})",
        detected,
        std::env::var("LANG").ok(),
        std::env::var("LC_ALL").ok(),
        std::env::var("LC_MESSAGES").ok(),
        std::env::var("PULSE_HUB_LOCALE").ok(),
    );

    let agy = detect_available_agents()
        .into_iter()
        .find(|a| a.id == "agy" && a.installed)
        .expect("local agy CLI must be installed for ignored real E2E test");

    let dir = create_temp_dir("pulse-hub-issue-292-agy-e2e");
    let cwd = dir.to_string_lossy().to_string();
    let (store, bus) = in_memory_bus();

    // Ephemeral random port (127.0.0.1:0) — never touches running Pulse Hub on port 4820
    let (listener, addr) = bind_local_listener(0).await.expect("bind ephemeral port");
    let mcp_url = format!("http://{addr}/mcp");
    let token = "tok-issue-292-agy-e2e".to_string();

    let pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        mcp_url.clone(),
        token.clone(),
    ));
    let server = common::test_mcp_server_with_pool(
        &store,
        &bus,
        dir.join("exports"),
        token.clone(),
        pool.clone(),
    );
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, build_mcp_router(server)).await;
    });

    let mut card = make_acp_card(
        "acp-issue-292-agy",
        DEFAULT_CANVAS_ID,
        "Issue 292 AGY E2E",
        "agy",
        &cwd,
    );
    card.permission_mode = AcpPermissionMode::AutoSession;
    card.auto_deliver_artifacts = true;
    card.system_prompt =
        Some("You MUST include the exact marker [ISSUE-292-SYS-OK] in your final reply.".into());
    store.upsert_acp_session(&card).expect("seed agy session");

    pool.register_session(AcpSessionSpec {
        session_id: card.session_id.clone(),
        canvas_id: card.canvas_id.clone(),
        engine: "agy".into(),
        title: card.title.clone(),
        command: Some(agy.command),
        args: agy.args,
        cwd: cwd.clone(),
        system_prompt: card.system_prompt.clone(),
        interactive_permissions: false,
        permission_mode: AcpPermissionMode::AutoSession,
        auto_deliver_artifacts: true,
        ..AcpSessionSpec::default()
    })
    .await;

    let prompt = "Run a quick MCP verification using the pulse-hub MCP server tools (do NOT use shell/file tools): \
        1) Call canvas_deliver with artifactId=\"agy-e2e-rich\", kind=\"rich\", title=\"AGY Rich E2E\", content={\"blocks\":[{\"id\":\"k1\",\"type\":\"kpi\",\"label\":\"Check\",\"value\":\"v1\"}]}. \
        2) Call canvas_rich_patch with artifactId=\"agy-e2e-rich\", ops=[{\"op\":\"update_block\",\"blockId\":\"k1\",\"patch\":{\"value\":\"v2\"}}]. \
        3) Call canvas_deliver with artifactId=\"agy-e2e-graph\", kind=\"graph\", title=\"AGY Graph E2E\", content={}. \
        4) Call canvas_graph_patch with artifactId=\"agy-e2e-graph\", ops=[{\"op\":\"add_node\",\"id\":\"n1\",\"title\":\"AGY OK\",\"status\":\"verified\"}]. \
        Then reply concisely listing which of those 3 tools succeeded.";

    let _turn = timeout(
        Duration::from_secs(120),
        pool.prompt_session("acp-issue-292-agy", prompt),
    )
    .await
    .expect("real agy Turn 1 timed out")
    .expect("real agy Turn 1 failed");

    let timeline = pool
        .get_session_timeline("acp-issue-292-agy")
        .await
        .expect("timeline");
    let assistant_reply: String = timeline
        .items
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItemRecord::Assistant { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    eprintln!("E2E_AGY_REPLY:\n{assistant_reply}");

    // Verify custom systemPrompt took effect on Turn 1
    assert!(
        assistant_reply.contains("[ISSUE-292-SYS-OK]"),
        "expected Turn 1 reply to contain custom systemPrompt marker [ISSUE-292-SYS-OK], got:\n{assistant_reply}"
    );

    // Verify canvas_deliver (rich) + canvas_rich_patch executed against our ephemeral MCP server
    let rich_pkg = store
        .get_widget("com.pulsehub.artifact.agy-e2e-rich")
        .expect("query rich widget")
        .expect("canvas_deliver(rich) must have created com.pulsehub.artifact.agy-e2e-rich");
    let rich_version = rich_pkg
        .manifest
        .artifact
        .as_ref()
        .map(|a| a.version)
        .unwrap_or(0);
    let rich_state = store
        .get_widget_state("com.pulsehub.artifact.agy-e2e-rich")
        .expect("query rich state")
        .expect("rich state exists");
    eprintln!(
        "E2E_RICH_RESULT version={rich_version} state={}",
        rich_state.state
    );
    assert!(
        rich_version >= 2,
        "expected canvas_rich_patch to bump rich artifact version >= 2, got {rich_version}"
    );

    // Verify canvas_deliver (graph) + canvas_graph_patch executed against our ephemeral MCP server
    let graph_pkg = store
        .get_widget("com.pulsehub.artifact.agy-e2e-graph")
        .expect("query graph widget")
        .expect("canvas_deliver(graph) must have created com.pulsehub.artifact.agy-e2e-graph");
    assert!(graph_pkg.manifest.artifact.is_some());
    let graph_snap =
        load_graph_snapshot_via_ops(&store, "agy-e2e-graph", None).expect("query graph snapshot");
    eprintln!(
        "E2E_GRAPH_RESULT nodes={} step_seq={}",
        graph_snap.projection.nodes.len(),
        graph_snap.projection.step_seq
    );
    assert!(
        !graph_snap.projection.nodes.is_empty(),
        "expected canvas_graph_patch to add at least 1 node to agy-e2e-graph"
    );

    let _ = pool.destroy_session("acp-issue-292-agy").await;
    server_handle.abort();
    let _ = std::fs::remove_dir_all(&dir);
}
