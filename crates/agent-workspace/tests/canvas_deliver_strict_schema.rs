mod common;

use agent_workspace::{load_graph_snapshot_via_ops, JsonRpcRequest, JsonRpcResponse, McpServer};
use common::{test_mcp_server, test_mcp_server_with_store};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const ALL_18_RICH_BLOCKS: [&str; 18] = [
    "kpi",
    "progress",
    "sparkline",
    "bar_chart",
    "status_grid",
    "table",
    "checklist",
    "timeline",
    "log",
    "callout",
    "flow",
    "sketch",
    "media_compare",
    "image",
    "markdown",
    "row",
    "grid",
    "tabs",
];

async fn call_tool(mcp: &McpServer, id: i64, name: &str, arguments: Value) -> JsonRpcResponse {
    mcp.handle_rpc(JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(id)),
        method: "tools/call".into(),
        params: json!({
            "name": name,
            "arguments": arguments,
        }),
    })
    .await
}

async fn get_canvas_deliver_tool(mcp: &McpServer) -> Value {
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
        .expect("tools array")
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("canvas_deliver"))
        .cloned()
        .expect("canvas_deliver tool definition")
}

/// Simulated strict JSON Schema validator (matching strict MCP clients like AGY):
/// By default, any property NOT declared in `properties` is REJECTED on object schemas
/// UNLESS the schema node explicitly declares `"additionalProperties": true`.
fn validate_strict(schema: &Value, value: &Value, path: &str) -> Result<(), Vec<String>> {
    validate_strict_with_root(schema, schema, value, path)
}

fn validate_strict_with_root(
    root: &Value,
    schema: &Value,
    value: &Value,
    path: &str,
) -> Result<(), Vec<String>> {
    let Some(schema_obj) = schema.as_object() else {
        return Ok(());
    };

    if let Some(reference) = schema_obj.get("$ref").and_then(Value::as_str) {
        let Some(def_name) = reference.strip_prefix("#/definitions/") else {
            return Err(vec![format!("{path}: unsupported $ref '{reference}'")]);
        };
        let Some(target) = root.get("definitions").and_then(|d| d.get(def_name)) else {
            return Err(vec![format!("{path}: unresolved $ref '{reference}'")]);
        };
        return validate_strict_with_root(root, target, value, path);
    }

    if let Some(all_of) = schema_obj.get("allOf").and_then(Value::as_array) {
        let mut errors = Vec::new();
        for branch in all_of {
            if let Err(errs) = validate_strict_with_root(root, branch, value, path) {
                errors.extend(errs);
            }
        }
        if !errors.is_empty() {
            return Err(errors);
        }
        return Ok(());
    }

    if let Some(any_of) = schema_obj.get("anyOf").and_then(Value::as_array) {
        let mut branch_errors = Vec::new();
        for (idx, branch) in any_of.iter().enumerate() {
            match validate_strict_with_root(root, branch, value, path) {
                Ok(()) => return Ok(()),
                Err(errs) => branch_errors.push(format!("branch[{idx}]: {}", errs.join("; "))),
            }
        }
        return Err(vec![format!(
            "{path}: expected value to match at least 1 anyOf branch; {}",
            branch_errors.join(" | ")
        )]);
    }

    if let Some(one_of) = schema_obj.get("oneOf").and_then(Value::as_array) {
        let mut branch_errors = Vec::new();
        let mut matched = 0usize;
        for (idx, branch) in one_of.iter().enumerate() {
            match validate_strict_with_root(root, branch, value, path) {
                Ok(()) => matched += 1,
                Err(errs) => branch_errors.push(format!("branch[{idx}]: {}", errs.join("; "))),
            }
        }
        if matched != 1 {
            return Err(vec![format!(
                "{path}: expected value to match exactly 1 oneOf branch (matched {matched}); {}",
                branch_errors.join(" | ")
            )]);
        }
        return Ok(());
    }

    let check_single_type = |expected_type: &str| -> bool {
        match expected_type {
            "object" => value.is_object(),
            "array" => value.is_array(),
            "string" => value.is_string(),
            "integer" => value.is_i64() || value.is_u64(),
            "number" => value.is_number(),
            "boolean" => value.is_boolean(),
            "null" => value.is_null(),
            _ => true,
        }
    };

    if let Some(type_val) = schema_obj.get("type") {
        let type_ok = match type_val {
            Value::String(s) => check_single_type(s),
            Value::Array(arr) => arr.iter().filter_map(Value::as_str).any(check_single_type),
            _ => true,
        };
        if !type_ok {
            return Err(vec![format!(
                "{path}: expected type {type_val}, got {value}"
            )]);
        }
    }

    if let Some(enum_vals) = schema_obj.get("enum").and_then(Value::as_array) {
        if !enum_vals.iter().any(|allowed| allowed == value) {
            return Err(vec![format!(
                "{path}: value {value} not in enum {enum_vals:?}"
            )]);
        }
    }

    if let Some(num) = value.as_f64() {
        if let Some(min) = schema_obj.get("minimum").and_then(Value::as_f64) {
            if num < min {
                return Err(vec![format!("{path}: {num} < minimum {min}")]);
            }
        }
        if let Some(max) = schema_obj.get("maximum").and_then(Value::as_f64) {
            if num > max {
                return Err(vec![format!("{path}: {num} > maximum {max}")]);
            }
        }
    }

    if let Some(arr) = value.as_array() {
        if let Some(min_items) = schema_obj.get("minItems").and_then(Value::as_u64) {
            if (arr.len() as u64) < min_items {
                return Err(vec![format!(
                    "{path}: array length {} < minItems {min_items}",
                    arr.len()
                )]);
            }
        }
        if let Some(max_items) = schema_obj.get("maxItems").and_then(Value::as_u64) {
            if (arr.len() as u64) > max_items {
                return Err(vec![format!(
                    "{path}: array length {} > maxItems {max_items}",
                    arr.len()
                )]);
            }
        }
        if let Some(item_schema) = schema_obj.get("items") {
            let mut errors = Vec::new();
            for (idx, item) in arr.iter().enumerate() {
                if let Err(errs) =
                    validate_strict_with_root(root, item_schema, item, &format!("{path}[{idx}]"))
                {
                    errors.extend(errs);
                }
            }
            if !errors.is_empty() {
                return Err(errors);
            }
        }
    }

    if let Some(obj) = value.as_object() {
        let mut errors = Vec::new();
        if let Some(required) = schema_obj.get("required").and_then(Value::as_array) {
            for req in required.iter().filter_map(Value::as_str) {
                if !obj.contains_key(req) {
                    errors.push(format!("{path}: missing required property '{req}'"));
                }
            }
        }

        let props = schema_obj.get("properties").and_then(Value::as_object);
        // Strict validator rule: undeclared properties are forbidden unless explicitly opted in.
        let allow_additional = matches!(
            schema_obj.get("additionalProperties"),
            Some(Value::Bool(true))
        );
        let additional_schema = schema_obj
            .get("additionalProperties")
            .filter(|v| v.is_object());

        for (key, val) in obj {
            let child_path = format!("{path}.{key}");
            if let Some(prop_schema) = props.and_then(|p| p.get(key)) {
                if let Err(errs) = validate_strict_with_root(root, prop_schema, val, &child_path) {
                    errors.extend(errs);
                }
            } else if let Some(add_schema) = additional_schema {
                if let Err(errs) = validate_strict_with_root(root, add_schema, val, &child_path) {
                    errors.extend(errs);
                }
            } else if !allow_additional {
                errors.push(format!(
                    "{child_path}: undeclared property '{key}' rejected by strict validator (additionalProperties != true)"
                ));
            }
        }

        if !errors.is_empty() {
            return Err(errors);
        }
    }

    Ok(())
}

#[tokio::test]
async fn canvas_deliver_schema_declares_rich_pr_properties_and_explicit_additional_properties() {
    let (mcp, _bus) = test_mcp_server();
    let tool = get_canvas_deliver_tool(&mcp).await;

    let desc = tool["description"]
        .as_str()
        .expect("canvas_deliver description");
    assert!(
        desc.contains("Minimal valid content by kind"),
        "tool description should include minimal valid structure hints: {desc}"
    );
    for hint_token in ["rich=", "pr=", "graph=", "markdown=", "html="] {
        assert!(
            desc.contains(hint_token),
            "tool description missing minimal hint '{hint_token}': {desc}"
        );
    }

    let input_schema = &tool["inputSchema"];
    let object_branch = input_schema
        .pointer("/properties/content/oneOf")
        .and_then(Value::as_array)
        .expect("content.oneOf array")
        .iter()
        .find(|branch| branch.get("type").and_then(Value::as_str) == Some("object"))
        .expect("content.oneOf object branch");

    assert_eq!(
        object_branch.get("additionalProperties"),
        Some(&Value::Bool(true)),
        "deliver_content_object_schema root must explicitly declare additionalProperties: true"
    );

    let props = object_branch["properties"]
        .as_object()
        .expect("content object branch properties");

    // Slimmed schema keeps key structural properties + explicit additionalProperties: true
    // so strict validators accept all rich/pr/graph fields without bloated per-field schemas.
    for core_prop in [
        "blocks",
        "badgeTone",
        "url",
        "groups",
        "nodes",
        "edges",
        "ops",
    ] {
        assert!(
            props.contains_key(core_prop),
            "content object schema missing core property '{core_prop}'"
        );
    }

    assert_eq!(
        object_branch
            .pointer("/properties/blocks/items/$ref")
            .and_then(Value::as_str),
        Some("#/definitions/RichBlock"),
        "blocks.items must reference #/definitions/RichBlock"
    );

    let rich_block_variants = input_schema
        .pointer("/definitions/RichBlock/oneOf")
        .and_then(Value::as_array)
        .expect("definitions.RichBlock.oneOf");

    let block_enum: BTreeSet<&str> = rich_block_variants
        .iter()
        .map(|variant| {
            variant
                .pointer("/properties/type/enum/0")
                .and_then(Value::as_str)
                .expect("RichBlock variant properties.type.enum[0]")
        })
        .collect();
    let expected_blocks: BTreeSet<&str> = ALL_18_RICH_BLOCKS.into_iter().collect();
    assert_eq!(block_enum, expected_blocks);

    // Sanity check: the strict validator rejects undeclared top-level args and unknown block types.
    let bad_top_level = json!({
        "artifactId": "strict-sanity",
        "kind": "markdown",
        "title": "Sanity",
        "content": "# OK",
        "unexpectedTopLevelField": true
    });
    assert!(
        validate_strict(input_schema, &bad_top_level, "$").is_err(),
        "strict validator must reject undeclared top-level properties"
    );

    let bad_block_type = json!({
        "artifactId": "strict-sanity-block",
        "kind": "rich",
        "title": "Sanity Block",
        "content": {
            "blocks": [{ "type": "nonexistent_block", "label": "Oops" }]
        }
    });
    assert!(
        validate_strict(input_schema, &bad_block_type, "$").is_err(),
        "strict validator must still reject unknown blocks[].type enum values"
    );
}

#[tokio::test]
async fn strict_validator_and_runtime_accept_all_5_kinds_and_all_17_rich_blocks_with_nesting() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let tool = get_canvas_deliver_tool(&mcp).await;
    let input_schema = &tool["inputSchema"];

    // 1. Markdown
    let md_args = json!({
        "artifactId": "strict-md",
        "kind": "markdown",
        "title": "Markdown Report",
        "content": "# Release Notes\n\nAll gates green."
    });
    validate_strict(input_schema, &md_args, "$").expect("markdown passes strict schema");
    let md_resp = call_tool(&mcp, 10, "canvas_deliver", md_args).await;
    assert!(md_resp.error.is_none(), "md err: {:?}", md_resp.error);

    // 2. HTML
    let html_args = json!({
        "artifactId": "strict-html",
        "kind": "html",
        "title": "HTML Prototype",
        "content": "<!doctype html><html><body><h1>Interactive Chart</h1></body></html>"
    });
    validate_strict(input_schema, &html_args, "$").expect("html passes strict schema");
    let html_resp = call_tool(&mcp, 11, "canvas_deliver", html_args).await;
    assert!(html_resp.error.is_none(), "html err: {:?}", html_resp.error);

    // 3. Graph (both full payload and empty {})
    let graph_args = json!({
        "artifactId": "strict-graph",
        "kind": "graph",
        "title": "Root Cause Graph",
        "content": {
            "note": "Initial investigation",
            "groups": [{ "id": "g-mcp", "title": "MCP Layer", "tone": "accent" }],
            "nodes": [
                { "id": "n-1", "title": "Strict client rejected rich/pr", "status": "verified", "groupId": "g-mcp", "fileRef": "crates/agent-workspace/src/mcp/tools_deliver.rs:60" },
                { "id": "n-2", "title": "Add explicit schema + additionalProperties", "status": "decided", "groupId": "g-mcp" }
            ],
            "edges": [
                { "from": "n-1", "to": "n-2", "kind": "leads_to", "label": "fixed by" }
            ],
            "milestones": [{ "title": "Root cause confirmed", "summary": "Missing schema props" }]
        }
    });
    validate_strict(input_schema, &graph_args, "$").expect("graph passes strict schema");
    let graph_resp = call_tool(&mcp, 12, "canvas_deliver", graph_args).await;
    assert!(
        graph_resp.error.is_none(),
        "graph err: {:?}",
        graph_resp.error
    );

    let graph_empty_args = json!({
        "artifactId": "strict-graph-empty",
        "kind": "graph",
        "title": "Empty Graph",
        "content": {}
    });
    validate_strict(input_schema, &graph_empty_args, "$")
        .expect("empty graph passes strict schema");
    let graph_empty_resp = call_tool(&mcp, 13, "canvas_deliver", graph_empty_args).await;
    assert!(
        graph_empty_resp.error.is_none(),
        "empty graph err: {:?}",
        graph_empty_resp.error
    );

    // 4. PR (full payload with integer number + mixed object/string checklist)
    let pr_args = json!({
        "artifactId": "strict-pr-257",
        "kind": "pr",
        "title": "PR #257 Schema Fix",
        "content": {
            "url": "https://github.com/One-h/pulse-hub/pull/257",
            "number": 257,
            "title": "fix(agent-workspace): fix canvas_deliver strict JSON Schema",
            "status": "open",
            "branch": "fix/issue-257-canvas-deliver-schema",
            "base": "main",
            "ci": "passed",
            "summary": "Declares rich/pr fields and explicit additionalProperties: true.",
            "filesChanged": 3,
            "additions": 210,
            "deletions": 18,
            "checklist": [
                { "id": "c1", "label": "Strict schema test passes", "checked": true, "meta": "cargo test", "tone": "success" },
                "Manual review pending"
            ]
        }
    });
    validate_strict(input_schema, &pr_args, "$").expect("full PR passes strict schema");
    let pr_resp = call_tool(&mcp, 14, "canvas_deliver", pr_args).await;
    assert!(pr_resp.error.is_none(), "pr err: {:?}", pr_resp.error);

    // PR with string number ("#257") also passes strict schema
    let pr_str_num_args = json!({
        "artifactId": "strict-pr-str-num",
        "kind": "pr",
        "title": "PR #257 String Number",
        "content": {
            "url": "https://github.com/One-h/pulse-hub/pull/257",
            "number": "#257",
            "status": "review",
            "checklist": ["Checks green", "Docs updated"]
        }
    });
    validate_strict(input_schema, &pr_str_num_args, "$")
        .expect("PR with string number and string checklist passes strict schema");
    let pr_str_resp = call_tool(&mcp, 15, "canvas_deliver", pr_str_num_args).await;
    assert!(
        pr_str_resp.error.is_none(),
        "pr str num err: {:?}",
        pr_str_resp.error
    );

    // 5. Rich covering ALL 15 Rich Blocks + nested row/grid/tabs + subtitle/badge/badgeTone/footer/metrics/items
    let rich_args = json!({
        "artifactId": "strict-rich-all-15",
        "kind": "rich",
        "title": "Full 15-Block Release Dashboard",
        "content": {
            "subtitle": "macOS Apple Silicon · Strict Schema Verification",
            "badge": "READY",
            "badgeTone": "success",
            "footer": "crates/agent-workspace/src/mcp/tools_deliver.rs",
            "metrics": [
                { "label": "Idle FPS", "value": "0", "tone": "success" },
                { "label": "RSS", "value": "72 MB", "tone": "accent" }
            ],
            "items": [
                { "title": "Schema validated", "detail": "15/15 blocks", "level": "success", "time": "just now" }
            ],
            "blocks": [
                { "type": "kpi", "label": "Pass Rate", "value": 100, "unit": "%", "delta": "+100%", "hint": "Strict MCP", "tone": "success" },
                { "type": "progress", "label": "Rollout", "value": 85, "max": 100, "detail": "17/20 checks", "tone": "accent" },
                { "type": "sparkline", "label": "Latency P95", "values": [34, 28, 22, 19, 18], "variant": "area", "valueLabel": "18ms", "tone": "success" },
                {
                    "type": "bar_chart",
                    "label": "Benchmark Comparison",
                    "unit": "ms",
                    "orientation": "horizontal",
                    "showDelta": true,
                    "items": [
                        { "label": "Push P95", "value": 18, "compareValue": 34, "tone": "success" },
                        { "label": "Cold Start", "value": 640, "compareValue": 900, "tone": "accent" }
                    ]
                },
                {
                    "type": "status_grid",
                    "label": "Gate Matrix",
                    "columns": 2,
                    "items": [
                        { "label": "cargo clippy", "status": "passed", "detail": "0 warnings" },
                        { "label": "pnpm schema:check", "status": "passed", "detail": "synced" }
                    ]
                },
                {
                    "type": "table",
                    "label": "Checks",
                    "compact": true,
                    "columns": [
                        { "key": "suite", "label": "Suite" },
                        { "key": "result", "label": "Result", "align": "right" }
                    ],
                    "rows": [
                        { "suite": "rust-check", "result": { "text": "PASS", "tone": "success", "badge": true } }
                    ]
                },
                {
                    "type": "checklist",
                    "label": "Verification",
                    "items": [
                        { "label": "All 15 blocks pass strict validator", "checked": true, "tone": "success" },
                        { "label": "PR ready for review", "checked": false, "meta": "pending" }
                    ]
                },
                {
                    "type": "timeline",
                    "label": "Pipeline",
                    "compact": false,
                    "items": [
                        { "title": "Schema Fix", "status": "done", "time": "10:00", "badge": "v1" },
                        { "title": "Tests", "status": "active", "detail": "Running workspace suite" }
                    ]
                },
                {
                    "type": "log",
                    "label": "Build Output",
                    "entries": [
                        { "time": "10:01", "level": "info", "message": "cargo test --workspace passed" },
                        "0 warnings"
                    ]
                },
                {
                    "type": "callout",
                    "badge": "ROOT CAUSE",
                    "tone": "danger",
                    "title": "Retry storm triggered by transient timeout",
                    "detail": "Bypassed `maxRetries=1` guard on `status=failed`"
                },
                {
                    "type": "flow",
                    "label": "Causal Chain",
                    "direction": "LR",
                    "nodes": [
                        { "id": "req", "label": "Ingest", "tone": "accent", "targetTab": "overview" },
                        { "id": "fail", "label": "Failed", "sublabel": "status=failed", "tone": "danger" }
                    ],
                    "edges": [
                        { "from": "req", "to": "fail", "label": "timeout" },
                        { "from": "fail", "to": "req", "label": "retry loop", "dashed": true, "tone": "warning" }
                    ]
                },
                {
                    "type": "sketch",
                    "title": "Board",
                    "width": 320,
                    "height": 180,
                    "shapes": [
                        { "id": "r1", "kind": "rect", "x": 16, "y": 16, "w": 120, "h": 56, "text": "Box", "color": "blue" }
                    ]
                },
                {
                    "type": "media_compare",
                    "mode": "slider",
                    "before": { "src": "/assets/before.png", "label": "Before" },
                    "after": { "src": "/assets/after.png", "label": "After" }
                },
                {
                    "type": "image",
                    "src": "/assets/diagram.png",
                    "alt": "Architecture",
                    "caption": "MCP Schema Flow"
                },
                {
                    "type": "markdown",
                    "content": "**All 15 Rich Blocks** verified under strict JSON Schema."
                },
                {
                    "type": "row",
                    "gap": "sm",
                    "children": [
                        { "type": "kpi", "label": "Nested Row KPI", "value": 15, "tone": "accent" },
                        { "type": "progress", "label": "Nested Row Progress", "value": 15, "max": 15 }
                    ]
                },
                {
                    "type": "grid",
                    "columns": 2,
                    "gap": "sm",
                    "children": [
                        {
                            "type": "status_grid",
                            "items": [{ "label": "AGY", "status": "ok" }]
                        },
                        {
                            "type": "markdown",
                            "content": "Nested grid cell"
                        }
                    ]
                },
                {
                    "type": "tabs",
                    "defaultTab": "overview",
                    "tabs": [
                        {
                            "id": "overview",
                            "label": "Overview",
                            "badge": "2",
                            "blocks": [
                                { "type": "kpi", "label": "Tab KPI", "value": "OK", "tone": "success" },
                                { "type": "markdown", "content": "Nested inside `tabs`" }
                            ]
                        },
                        {
                            "id": "logs",
                            "label": "Logs",
                            "blocks": [
                                { "type": "log", "entries": ["Tab log line"] }
                            ]
                        }
                    ]
                }
            ]
        }
    });

    // Confirm our payload actually covers every single one of the 17 Rich Block types.
    let used_types: BTreeSet<&str> = rich_args["content"]["blocks"]
        .as_array()
        .expect("blocks")
        .iter()
        .map(|b| b["type"].as_str().expect("block type"))
        .collect();
    let expected_types: BTreeSet<&str> = ALL_18_RICH_BLOCKS.into_iter().collect();
    assert_eq!(used_types, expected_types);

    validate_strict(input_schema, &rich_args, "$")
        .expect("full 18-block rich payload must pass strict JSON Schema validator");

    let rich_resp = call_tool(&mcp, 16, "canvas_deliver", rich_args).await;
    assert!(rich_resp.error.is_none(), "rich err: {:?}", rich_resp.error);

    let saved_state = store
        .get_widget_state("com.pulsehub.artifact.strict-rich-all-15")
        .expect("read rich state")
        .expect("rich state exists");
    assert_eq!(saved_state.state["badge"], "READY");
    assert_eq!(saved_state.state["badgeTone"], "success");
    assert_eq!(
        saved_state.state["blocks"].as_array().map(Vec::len),
        Some(18)
    );
}

#[tokio::test]
async fn accepts_stringified_json_content_for_rich_pr_and_graph() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let tool = get_canvas_deliver_tool(&mcp).await;
    let input_schema = &tool["inputSchema"];

    // 1. Stringified JSON for kind='rich'
    let rich_str_args = json!({
        "artifactId": "stringified-rich",
        "kind": "rich",
        "title": "Stringified Rich",
        "content": serde_json::to_string(&json!({
            "subtitle": "Parsed from string",
            "badge": "OK",
            "badgeTone": "success",
            "blocks": [
                { "type": "kpi", "label": "Parsed", "value": "Yes" },
                { "type": "table", "columns": ["Col A", "Col B"], "rows": [["1", "2"]] }
            ]
        })).expect("serialize rich")
    });
    validate_strict(input_schema, &rich_str_args, "$")
        .expect("stringified rich matches string branch in oneOf");
    let rich_resp = call_tool(&mcp, 20, "canvas_deliver", rich_str_args).await;
    assert!(
        rich_resp.error.is_none(),
        "stringified rich failed: {:?}",
        rich_resp.error
    );
    let rich_state = store
        .get_widget_state("com.pulsehub.artifact.stringified-rich")
        .expect("get state")
        .expect("state exists");
    assert_eq!(rich_state.state["subtitle"], "Parsed from string");
    assert_eq!(
        rich_state.state["blocks"][1]["columns"][0],
        json!({ "key": "Col A", "label": "Col A" })
    );

    // 2. Stringified JSON for kind='pr'
    let pr_str_args = json!({
        "artifactId": "stringified-pr",
        "kind": "pr",
        "title": "Stringified PR",
        "content": serde_json::to_string(&json!({
            "url": "https://github.com/One-h/pulse-hub/pull/257",
            "number": 257,
            "status": "merged",
            "checklist": ["Tests pass"]
        })).expect("serialize pr")
    });
    validate_strict(input_schema, &pr_str_args, "$")
        .expect("stringified pr matches string branch in oneOf");
    let pr_resp = call_tool(&mcp, 21, "canvas_deliver", pr_str_args).await;
    assert!(
        pr_resp.error.is_none(),
        "stringified pr failed: {:?}",
        pr_resp.error
    );
    let pr_state = store
        .get_widget_state("com.pulsehub.artifact.stringified-pr")
        .expect("get pr state")
        .expect("pr state exists");
    assert_eq!(pr_state.state["badge"], "MERGED");
    assert_eq!(pr_state.state["badgeTone"], "success");

    // 3. Stringified JSON for kind='graph' (including initial note and ops)
    let graph_str_args = json!({
        "artifactId": "stringified-graph",
        "kind": "graph",
        "title": "Stringified Graph",
        "content": serde_json::to_string(&json!({
            "note": "Seeded from JSON string",
            "nodes": [
                { "id": "n1", "title": "Root Cause", "status": "verified" }
            ]
        })).expect("serialize graph")
    });
    validate_strict(input_schema, &graph_str_args, "$")
        .expect("stringified graph matches string branch in oneOf");
    let graph_resp = call_tool(&mcp, 22, "canvas_deliver", graph_str_args).await;
    assert!(
        graph_resp.error.is_none(),
        "stringified graph failed: {:?}",
        graph_resp.error
    );
    let snapshot = load_graph_snapshot_via_ops(&store, "stringified-graph", None)
        .expect("read graph snapshot");
    assert_eq!(snapshot.projection.nodes.len(), 1);
    assert_eq!(snapshot.projection.nodes[0].id, "n1");

    // 4. Malformed stringified JSON returns self-healing error with minimal example
    let bad_json_resp = call_tool(
        &mcp,
        23,
        "canvas_deliver",
        json!({
            "artifactId": "bad-stringified-rich",
            "kind": "rich",
            "title": "Bad JSON",
            "content": "{not valid json"
        }),
    )
    .await;
    let bad_msg = bad_json_resp
        .error
        .expect("invalid stringified JSON must fail")
        .message;
    assert!(
        bad_msg.contains("Minimal valid example") && bad_msg.contains("\"blocks\""),
        "expected self-healing minimal example in error, got: {bad_msg}"
    );

    // 5. Stringified JSON array (not an object) returns self-healing error
    let array_json_resp = call_tool(
        &mcp,
        24,
        "canvas_deliver",
        json!({
            "artifactId": "array-stringified-pr",
            "kind": "pr",
            "title": "Array JSON",
            "content": "[1, 2, 3]"
        }),
    )
    .await;
    let arr_msg = array_json_resp
        .error
        .expect("stringified non-object JSON must fail")
        .message;
    assert!(
        arr_msg.contains("Minimal valid example") && arr_msg.contains("\"url\""),
        "expected self-healing minimal example in error, got: {arr_msg}"
    );
}

#[tokio::test]
async fn normalizes_forgiving_pr_checklist_and_nested_rich_table_columns() {
    let (store, mcp, _bus) = test_mcp_server_with_store();
    let tool = get_canvas_deliver_tool(&mcp).await;
    let input_schema = &tool["inputSchema"];

    // 1. PR checklist accepts both string array and { label, checked } objects
    let pr_args = json!({
        "artifactId": "forgiving-pr-checklist",
        "kind": "pr",
        "title": "Forgiving Checklist PR",
        "content": {
            "url": "https://github.com/One-h/pulse-hub/pull/257",
            "checklist": [
                "Run cargo fmt",
                { "label": "Run cargo clippy", "checked": true },
                { "label": "Wait for review" }
            ]
        }
    });
    validate_strict(input_schema, &pr_args, "$")
        .expect("mixed PR checklist must pass strict schema");
    let pr_resp = call_tool(&mcp, 30, "canvas_deliver", pr_args).await;
    assert!(pr_resp.error.is_none(), "pr err: {:?}", pr_resp.error);
    let pr_state = store
        .get_widget_state("com.pulsehub.artifact.forgiving-pr-checklist")
        .expect("get pr state")
        .expect("pr state exists");
    let checklist_block = pr_state.state["blocks"]
        .as_array()
        .expect("blocks")
        .iter()
        .find(|b| b.get("type").and_then(Value::as_str) == Some("checklist"))
        .expect("checklist block rendered");
    let chk_items = checklist_block["items"].as_array().expect("items");
    assert_eq!(chk_items.len(), 3);
    assert_eq!(chk_items[0]["label"], "Run cargo fmt");
    assert_eq!(chk_items[0]["checked"], false);
    assert_eq!(chk_items[1]["label"], "Run cargo clippy");
    assert_eq!(chk_items[1]["checked"], true);
    assert_eq!(chk_items[2]["label"], "Wait for review");
    assert_eq!(chk_items[2]["checked"], false);

    // 2. Rich table.columns accepts string array, standard objects, and nested tables in row/grid/tabs
    let rich_args = json!({
        "artifactId": "forgiving-rich-tables",
        "kind": "rich",
        "title": "Forgiving Table Columns",
        "content": {
            "blocks": [
                {
                    "type": "table",
                    "label": "Top-level String Columns",
                    "columns": ["Metric", "Before", "After"],
                    "rows": [["P95", "34ms", "18ms"]]
                },
                {
                    "type": "table",
                    "label": "Standard + Partial Column Objects",
                    "columns": [
                        { "key": "id", "label": "ID", "align": "right" },
                        { "key": "status" },
                        { "label": "Notes" }
                    ],
                    "rows": [{ "id": "1", "status": "ok", "Notes": "clean" }]
                },
                {
                    "type": "row",
                    "children": [
                        {
                            "type": "table",
                            "columns": ["RowCol1", "RowCol2"],
                            "rows": [["a", "b"]]
                        }
                    ]
                },
                {
                    "type": "grid",
                    "columns": 1,
                    "children": [
                        {
                            "type": "table",
                            "columns": ["GridCol"],
                            "rows": [["g"]]
                        }
                    ]
                },
                {
                    "type": "tabs",
                    "tabs": [
                        {
                            "id": "t1",
                            "label": "Tab 1",
                            "blocks": [
                                {
                                    "type": "table",
                                    "columns": ["TabColA", "TabColB"],
                                    "rows": [["x", "y"]]
                                }
                            ]
                        }
                    ]
                }
            ]
        }
    });
    let rich_resp = call_tool(&mcp, 31, "canvas_deliver", rich_args).await;
    assert!(rich_resp.error.is_none(), "rich err: {:?}", rich_resp.error);

    let rich_state = store
        .get_widget_state("com.pulsehub.artifact.forgiving-rich-tables")
        .expect("get rich state")
        .expect("rich state exists");
    let blocks = rich_state.state["blocks"].as_array().expect("blocks");

    // Top-level string array mapped to { key, label }
    assert_eq!(
        blocks[0]["columns"],
        json!([
            { "key": "Metric", "label": "Metric" },
            { "key": "Before", "label": "Before" },
            { "key": "After", "label": "After" }
        ])
    );
    // Standard objects preserved; partial objects backfilled
    assert_eq!(
        blocks[1]["columns"],
        json!([
            { "key": "id", "label": "ID", "align": "right" },
            { "key": "status", "label": "status" },
            { "key": "Notes", "label": "Notes" }
        ])
    );
    // Nested inside row.children
    assert_eq!(
        blocks[2]["children"][0]["columns"],
        json!([
            { "key": "RowCol1", "label": "RowCol1" },
            { "key": "RowCol2", "label": "RowCol2" }
        ])
    );
    // Nested inside grid.children
    assert_eq!(
        blocks[3]["children"][0]["columns"],
        json!([{ "key": "GridCol", "label": "GridCol" }])
    );
    // Nested inside tabs.tabs[].blocks
    assert_eq!(
        blocks[4]["tabs"][0]["blocks"][0]["columns"],
        json!([
            { "key": "TabColA", "label": "TabColA" },
            { "key": "TabColB", "label": "TabColB" }
        ])
    );
}

#[tokio::test]
async fn returns_self_healing_minimal_examples_when_required_fields_are_missing() {
    let (mcp, _bus) = test_mcp_server();

    // 1. rich missing blocks
    let rich_no_blocks = call_tool(
        &mcp,
        40,
        "canvas_deliver",
        json!({
            "artifactId": "err-rich-no-blocks",
            "kind": "rich",
            "title": "Missing Blocks",
            "content": { "subtitle": "no blocks here" }
        }),
    )
    .await;
    let msg = rich_no_blocks
        .error
        .expect("rich without blocks must fail")
        .message;
    assert!(
        msg.contains("Minimal valid example:") && msg.contains("\"blocks\""),
        "rich missing blocks error should include minimal valid example: {msg}"
    );

    // 2. rich empty blocks
    let rich_empty_blocks = call_tool(
        &mcp,
        41,
        "canvas_deliver",
        json!({
            "artifactId": "err-rich-empty-blocks",
            "kind": "rich",
            "title": "Empty Blocks",
            "content": { "blocks": [] }
        }),
    )
    .await;
    let msg = rich_empty_blocks
        .error
        .expect("rich with empty blocks must fail")
        .message;
    assert!(
        msg.contains("Minimal valid example:") && msg.contains("\"blocks\""),
        "rich empty blocks error should include minimal valid example: {msg}"
    );

    // 3. pr missing url
    let pr_no_url = call_tool(
        &mcp,
        42,
        "canvas_deliver",
        json!({
            "artifactId": "err-pr-no-url",
            "kind": "pr",
            "title": "Missing URL",
            "content": { "number": 257, "status": "open" }
        }),
    )
    .await;
    let msg = pr_no_url.error.expect("pr without url must fail").message;
    assert!(
        msg.contains("Minimal valid example:") && msg.contains("\"url\""),
        "pr missing url error should include minimal valid example: {msg}"
    );

    // 4. graph non-object content
    let graph_bad = call_tool(
        &mcp,
        43,
        "canvas_deliver",
        json!({
            "artifactId": "err-graph-bad",
            "kind": "graph",
            "title": "Bad Graph",
            "content": [1, 2, 3]
        }),
    )
    .await;
    let msg = graph_bad
        .error
        .expect("graph with array content must fail")
        .message;
    assert!(
        msg.contains("Minimal valid example:") && msg.contains("\"nodes\""),
        "graph bad content error should include minimal valid example: {msg}"
    );

    // 5. markdown empty string
    let md_empty = call_tool(
        &mcp,
        44,
        "canvas_deliver",
        json!({
            "artifactId": "err-md-empty",
            "kind": "markdown",
            "title": "Empty Markdown",
            "content": "   "
        }),
    )
    .await;
    let msg = md_empty.error.expect("empty markdown must fail").message;
    assert!(
        msg.contains("Minimal valid example:"),
        "empty markdown error should include minimal valid example: {msg}"
    );

    // 6. html missing content
    let html_missing = call_tool(
        &mcp,
        45,
        "canvas_deliver",
        json!({
            "artifactId": "err-html-missing",
            "kind": "html",
            "title": "Missing HTML"
        }),
    )
    .await;
    let msg = html_missing
        .error
        .expect("missing html content must fail")
        .message;
    assert!(
        msg.contains("Minimal valid example:") && msg.contains("<!doctype html>"),
        "missing html error should include minimal valid example: {msg}"
    );
}
