mod common;

use agent_workspace::{
    build_acp_auto_deliver_delta_prompt, build_acp_context_prompt_with_options,
    build_acp_initial_wire_prompt_with_options, build_auto_deliver_artifacts_guidance,
    JsonRpcRequest, McpServer,
};
use common::test_mcp_server;
use hub_contracts::acp::{strip_injected_acp_prompt_context, AcpTimelineItem};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;

const EXPECTED_RICH_BLOCKS: [&str; 18] = [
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

fn parse_frontend_schema_block_types() -> BTreeSet<String> {
    let schema_blocks_dir =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src/features/widgets/renderers");
    let schema_blocks_path = schema_blocks_dir.join("schemaBlocks.ts");
    let source = std::fs::read_to_string(&schema_blocks_path).unwrap_or_else(|err| {
        panic!(
            "failed to read frontend schemaBlocks.ts at {}: {err}",
            schema_blocks_path.display()
        )
    });
    let sketch_types_path = schema_blocks_dir.join("schema-blocks/sketchTypes.ts");
    let sketch_types_source = std::fs::read_to_string(&sketch_types_path).unwrap_or_else(|err| {
        panic!(
            "failed to read frontend sketchTypes.ts at {}: {err}",
            sketch_types_path.display()
        )
    });
    let combined_sources = format!("{source}\n{sketch_types_source}");

    // Extract every interface named in `export type SchemaBlock = ...;`
    let union_start = source
        .find("export type SchemaBlock =")
        .expect("SchemaBlock union must exist in src/features/widgets/renderers/schemaBlocks.ts");
    let union_tail = &source[union_start..];
    let union_end = union_tail
        .find(';')
        .expect("SchemaBlock union must terminate with ';'");
    let union_block = &union_tail[..union_end];

    let interface_names: Vec<&str> = union_block
        .lines()
        .skip(1)
        .filter_map(|line| {
            let trimmed = line.trim().trim_start_matches('|').trim();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .collect();

    assert_eq!(
        interface_names.len(),
        EXPECTED_RICH_BLOCKS.len(),
        "SchemaBlock union count drifted in schemaBlocks.ts: {interface_names:?}"
    );

    let mut block_types = BTreeSet::new();
    for iface in interface_names {
        let header = format!("export interface {iface} {{");
        let start = combined_sources.find(&header).unwrap_or_else(|| {
            panic!(
                "interface '{iface}' not found in schemaBlocks.ts or schema-blocks/sketchTypes.ts"
            )
        });
        let body = &combined_sources[start..];
        let type_line = body
            .lines()
            .skip(1)
            .take(5)
            .find(|line| line.trim().starts_with("type:"))
            .unwrap_or_else(|| panic!("interface '{iface}' missing 'type:' discriminator"));
        let literal = type_line
            .split('\'')
            .nth(1)
            .unwrap_or_else(|| panic!("failed to parse string literal in '{type_line}'"));
        block_types.insert(literal.to_string());
    }

    block_types
}

#[tokio::test]
async fn canvas_deliver_schema_exposes_all_17_rich_blocks_synced_with_frontend() {
    let frontend_types = parse_frontend_schema_block_types();
    let expected_set: BTreeSet<String> = EXPECTED_RICH_BLOCKS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(
        frontend_types, expected_set,
        "frontend src/features/widgets/renderers/schemaBlocks.ts block types diverged from expected 17 Rich Blocks"
    );

    let (mcp, _bus) = test_mcp_server();
    let tools = list_tools(&mcp).await;
    let deliver = find_tool(&tools, "canvas_deliver");

    let content_desc = deliver
        .pointer("/inputSchema/properties/content/description")
        .and_then(Value::as_str)
        .expect("canvas_deliver content.description must be a string");

    // Verify all 5 artifact kinds remain clearly documented and token budget stays compact
    for kind in ["rich", "html", "pr", "graph", "markdown"] {
        assert!(
            content_desc.contains(kind),
            "canvas_deliver content.description missing kind '{kind}'"
        );
    }
    assert!(
        content_desc.chars().count() <= 400,
        "canvas_deliver content.description should stay concise (got {} chars)",
        content_desc.chars().count()
    );

    // Verify structured JSON Schema enum on RichBlock matches all 18 Rich Blocks
    let object_branch = deliver
        .pointer("/inputSchema/properties/content/oneOf")
        .and_then(Value::as_array)
        .expect("content.oneOf array")
        .iter()
        .find(|branch| branch.get("type").and_then(Value::as_str) == Some("object"))
        .expect("content.oneOf object branch");

    assert_eq!(
        object_branch
            .pointer("/properties/blocks/items/$ref")
            .and_then(Value::as_str),
        Some("#/definitions/RichBlock"),
        "content.blocks.items must reference #/definitions/RichBlock"
    );
    let rich_block_variants = deliver
        .pointer("/inputSchema/definitions/RichBlock/oneOf")
        .and_then(Value::as_array)
        .expect("definitions.RichBlock.oneOf must exist");

    let schema_block_enum: Vec<String> = rich_block_variants
        .iter()
        .map(|variant| {
            variant
                .pointer("/properties/type/enum/0")
                .and_then(Value::as_str)
                .expect("RichBlock variant must expose properties.type.enum[0]")
                .to_string()
        })
        .collect();

    assert_eq!(
        schema_block_enum.len(),
        frontend_types.len(),
        "duplicate or missing Rich Block enum entries in canvas_deliver schema: {schema_block_enum:?}"
    );
    let schema_set: BTreeSet<String> = schema_block_enum.into_iter().collect();
    assert_eq!(
        schema_set, frontend_types,
        "canvas_deliver structured blocks[].type enum must match src/features/widgets/renderers/schemaBlocks.ts 100%"
    );

    // End-to-end smoke check: canvas_deliver(kind: "rich") accepts new Rich Blocks (#231, #258)
    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "rich-blocks-smoke",
                    "kind": "rich",
                    "title": "Release & Perf Report",
                    "content": {
                        "badge": "READY",
                        "badgeTone": "success",
                        "blocks": [
                            {
                                "type": "callout",
                                "badge": "ROOT CAUSE",
                                "tone": "danger",
                                "title": "Retry storm triggered by transient timeout",
                                "detail": "Guard `maxRetries=1` was bypassed on `status=failed`"
                            },
                            {
                                "type": "flow",
                                "label": "Causal Chain",
                                "direction": "LR",
                                "nodes": [
                                    { "id": "req", "label": "Ingest", "tone": "accent" },
                                    { "id": "worker", "label": "Retry", "sublabel": "maxRetries=1", "tone": "warning" },
                                    { "id": "fail", "label": "Failed", "sublabel": "status=failed", "tone": "danger" }
                                ],
                                "edges": [
                                    { "from": "req", "to": "worker" },
                                    { "from": "worker", "to": "fail", "label": "timeout" },
                                    { "from": "fail", "to": "req", "label": "re-enqueue", "dashed": true, "tone": "warning" }
                                ]
                            },
                            {
                                "type": "bar_chart",
                                "label": "P95 Latency",
                                "unit": "ms",
                                "showDelta": true,
                                "items": [
                                    { "label": "Push", "value": 18, "compareValue": 34 }
                                ]
                            },
                            {
                                "type": "timeline",
                                "label": "Rollout",
                                "items": [
                                    { "title": "Build", "status": "done", "time": "10:00" },
                                    { "title": "Verify", "status": "active", "detail": "Running checks" }
                                ]
                            },
                            {
                                "type": "media_compare",
                                "mode": "slider",
                                "before": { "src": "/assets/before.png", "label": "Before" },
                                "after": { "src": "/assets/after.png", "label": "After" }
                            }
                        ]
                    }
                }
            }),
        })
        .await;
    assert!(
        resp.error.is_none(),
        "canvas_deliver(kind: 'rich') unexpectedly failed: {:?}",
        resp.error
    );
}

#[test]
fn auto_deliver_guidance_covers_all_positive_scenarios_within_budget() {
    let guidance = build_auto_deliver_artifacts_guidance("acp-232");

    // Attribution & header
    assert!(guidance.contains("Auto-Deliver Canvas Artifacts: ENABLED"));
    assert!(guidance.contains("sourceSessionId: \"acp-232\""));
    assert!(guidance.contains("canvas_deliver"));

    // Positive scenario mappings covering every card kind and key Rich Blocks
    for required_token in [
        "timeline",
        "progress",
        "checklist",
        "status_grid",
        "graph",
        "verified",
        "rejected",
        "fileRef",
        "evidence",
        "canvas_graph_patch",
        "kpi",
        "bar_chart",
        "table",
        "sparkline",
        "media_compare",
        "slider",
        "gallery",
        "decided",
        "tabs",
        "sketch",
        "kind: \"rich\"",
        "kind: \"graph\"",
        "kind: \"html\"",
        "kind: \"pr\"",
        "kind: \"markdown\"",
        "reply directly in text",
    ] {
        assert!(
            guidance.contains(required_token),
            "build_auto_deliver_artifacts_guidance missing '{required_token}':\n{guidance}"
        );
    }

    // Positive framing: avoid piled-up negative prohibitions
    for negative_phrase in [
        "do NOT",
        "DO NOT",
        "NEVER",
        "FORBIDDEN",
        "Anti-noise boundary",
    ] {
        assert!(
            !guidance.contains(negative_phrase),
            "guidance should stay positive without '{negative_phrase}':\n{guidance}"
        );
    }

    // Keep character/token footprint tightly bounded
    let char_len = guidance.chars().count();
    assert!(
        char_len <= 1100,
        "build_auto_deliver_artifacts_guidance exceeded 1100-char budget (got {char_len} chars):\n{guidance}"
    );

    // Ensure frontend preview mirror in src/features/agent/model/agentConfig.ts stays aligned with Rust guidance
    let frontend_agent_cfg = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../src/features/agent/model/agentConfig.ts"),
    )
    .expect("read src/features/agent/model/agentConfig.ts");
    for token in [
        "timeline",
        "bar_chart",
        "media_compare",
        "sketch",
        "canvas_graph_patch",
        "decided",
    ] {
        assert!(
            frontend_agent_cfg.contains(token),
            "src/features/agent/model/agentConfig.ts guidance mirror missing '{token}'"
        );
    }
}

#[test]
fn strip_injected_acp_prompt_context_strips_updated_guidance_cleanly() {
    let user_msg = "Compare p95 latency before and after worker pool tuning";

    // 1. Initial wire prompt without system prompt
    let wire_plain = build_acp_initial_wire_prompt_with_options(
        "github-dev-flow",
        Some("github-dev-flow"),
        "acp-232",
        None,
        None,
        user_msg,
        true,
    );
    assert!(wire_plain.contains("bar_chart"));
    assert!(wire_plain.contains("media_compare"));
    assert!(wire_plain.contains("timeline"));
    assert_eq!(strip_injected_acp_prompt_context(&wire_plain), user_msg);

    // 2. Initial wire prompt with system prompt + resumed prior timeline
    let prior = vec![
        AcpTimelineItem::User {
            id: "u1".into(),
            text: "Earlier question".into(),
            attachments: vec![],
            ts: 1000,
        },
        AcpTimelineItem::Assistant {
            id: "a1".into(),
            text: "Earlier answer".into(),
            ts: 1001,
        },
    ];
    let wire_resumed = build_acp_initial_wire_prompt_with_options(
        "github-dev-flow",
        Some("github-dev-flow"),
        "acp-232",
        Some("Be concise and data-driven."),
        Some(&prior),
        user_msg,
        true,
    );
    let stripped_resumed = strip_injected_acp_prompt_context(&wire_resumed);
    assert_eq!(stripped_resumed, user_msg);
    for leaked in [
        "[Pulse Hub Context]",
        "Auto-Deliver Canvas Artifacts",
        "timeline",
        "bar_chart",
        "media_compare",
        "canvas_deliver",
    ] {
        assert!(
            !stripped_resumed.contains(leaked),
            "stripped prompt leaked '{leaked}': {stripped_resumed}"
        );
    }

    // 3. Context prompt + delta prompts (ON and OFF)
    let ctx_on = build_acp_context_prompt_with_options(
        "github-dev-flow",
        Some("github-dev-flow"),
        "acp-232",
        true,
    );
    let wrapped_ctx = format!("{ctx_on}\n\nUser request: {user_msg}");
    assert_eq!(strip_injected_acp_prompt_context(&wrapped_ctx), user_msg);

    let delta_on = format!(
        "{}\n\nUser request: {user_msg}",
        build_acp_auto_deliver_delta_prompt(
            "github-dev-flow",
            Some("github-dev-flow"),
            "acp-232",
            true
        )
    );
    assert_eq!(strip_injected_acp_prompt_context(&delta_on), user_msg);

    let delta_off = format!(
        "{}\n\nUser request: {user_msg}",
        build_acp_auto_deliver_delta_prompt(
            "github-dev-flow",
            Some("github-dev-flow"),
            "acp-232",
            false
        )
    );
    assert_eq!(strip_injected_acp_prompt_context(&delta_off), user_msg);
}
