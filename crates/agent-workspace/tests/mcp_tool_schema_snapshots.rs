mod common;

use agent_workspace::mcp::args::{
    AcpArchiveArgs, AcpCancelArgs, AcpDeleteArgs, AcpListArgs, AcpReadArgs, AcpSendArgs,
    AcpSpawnArgs, CanvasAutoLayoutArgs, CanvasContextArgs, CanvasCreateArgs, CanvasDeliverArgs,
    CanvasGraphPatchArgs, CanvasGraphReadArgs, CanvasLayoutArgs, CanvasListArgs,
    CanvasRichPatchArgs, RuleDeleteArgs, RuleListArgs, RuleUpsertArgs, ScheduleDeleteArgs,
    ScheduleListArgs, ScheduleUpsertArgs, TopicInspectArgs, TopicListArgs, UiAskArgs,
    UiPresentArgs, WidgetDeleteArgs, WidgetExportArgs, WidgetListArgs, WidgetReadArgs,
    WidgetVerifyArgs, WidgetWriteArgs,
};
use agent_workspace::{JsonRpcRequest, McpServer};
use common::{create_temp_dir, make_acp_card, test_mcp_server_with_store};
use hub_contracts::acp::AcpSessionStatus;
use hub_contracts::blocks::RichBlockKind;
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::hitl::{HitlAskStatus, HitlAskSubmission};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use widget_pkg::{RendererKind, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize};

fn snapshots_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/snapshots/mcp_tools")
}

#[test]
fn all_32_mcp_tool_input_schemas_match_snapshots() {
    let tools_val = McpServer::tool_definitions();
    let tools = tools_val
        .as_array()
        .expect("tool_definitions() must return an array");
    assert_eq!(tools.len(), 32, "expected exactly 32 MCP tools");

    let dir = snapshots_dir();
    let update = std::env::var("UPDATE_MCP_SNAPSHOTS").as_deref() == Ok("1");
    if update {
        std::fs::create_dir_all(&dir).expect("create snapshots dir");
    }

    let mut expected_files = BTreeSet::new();
    for tool in tools {
        let name = tool["name"].as_str().expect("tool name");
        let input_schema = &tool["inputSchema"];
        let filename = format!("{name}.json");
        let snap_path = dir.join(&filename);
        expected_files.insert(filename.clone());

        if update {
            let pretty =
                serde_json::to_string_pretty(input_schema).expect("pretty serialize schema");
            std::fs::write(&snap_path, format!("{pretty}\n"))
                .unwrap_or_else(|e| panic!("failed to write {}: {e}", snap_path.display()));
            continue;
        }

        let raw = std::fs::read_to_string(&snap_path).unwrap_or_else(|e| {
            panic!(
                "missing snapshot {} (run with UPDATE_MCP_SNAPSHOTS=1 to generate): {e}",
                snap_path.display()
            )
        });
        let expected: Value = serde_json::from_str(&raw)
            .unwrap_or_else(|e| panic!("invalid JSON in {}: {e}", snap_path.display()));
        assert_eq!(
            input_schema,
            &expected,
            "inputSchema snapshot drift for '{name}' (file: {})",
            snap_path.display()
        );
    }

    let actual_files: BTreeSet<String> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", dir.display()))
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().to_string_lossy().to_string();
            name.ends_with(".json").then_some(name)
        })
        .collect();
    assert_eq!(
        actual_files,
        expected_files,
        "snapshot files in {} must match the 32 MCP tools exactly",
        dir.display()
    );
}

#[test]
fn canvas_deliver_schema_includes_all_18_rich_block_variants() {
    let tools_val = McpServer::tool_definitions();
    let deliver = tools_val
        .as_array()
        .expect("tools array")
        .iter()
        .find(|t| t["name"] == "canvas_deliver")
        .expect("canvas_deliver tool");

    let variants = deliver
        .pointer("/inputSchema/definitions/RichBlock/oneOf")
        .and_then(Value::as_array)
        .expect("canvas_deliver definitions.RichBlock.oneOf");

    let advertised: BTreeSet<&str> = variants
        .iter()
        .map(|v| {
            let req = v["required"].as_array().expect("variant required");
            assert!(
                req.iter().any(|r| r.as_str() == Some("type")),
                "RichBlock variant must require 'type': {v}"
            );
            v.pointer("/properties/type/enum/0")
                .and_then(Value::as_str)
                .expect("variant properties.type.enum[0]")
        })
        .collect();

    let expected: BTreeSet<&str> = RichBlockKind::ALL
        .iter()
        .map(RichBlockKind::as_str)
        .collect();
    assert_eq!(
        advertised, expected,
        "canvas_deliver RichBlock schema variants must match RichBlockKind::ALL"
    );
}

fn sample_widget_package() -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.snapshot-test".into(),
            name: "Snapshot Widget".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["system.pulse".into()],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: None,
        },
        logic_js: Some("export function onEvent(e, s) { return { ...s, v: e.payload }; }".into()),
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[tokio::test]
async fn all_32_mcp_tools_parse_and_execute_valid_schema_arguments() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let dir = create_temp_dir("pulse-hub-mcp-29-smoke");
    let cwd = dir.to_string_lossy().to_string();

    bus.publish("system.pulse", json!({ "ok": true }), "test:seed");
    let pkg = sample_widget_package();
    let pkg_val = serde_json::to_value(&pkg).expect("serialize widget package");

    let mut card = make_acp_card(
        "acp-snap-1",
        DEFAULT_CANVAS_ID,
        "Snapshot ACP",
        "claude",
        &cwd,
    );
    card.status = AcpSessionStatus::Done;
    store.upsert_acp_session(&card).expect("seed acp session");

    let mut payloads: BTreeMap<&str, Value> = BTreeMap::new();
    payloads.insert("topic_list", json!({}));
    payloads.insert(
        "topic_inspect",
        json!({ "topic": "system.pulse", "limit": 5 }),
    );
    payloads.insert("widget_list", json!({ "canvasId": DEFAULT_CANVAS_ID }));
    payloads.insert("widget_read", json!({ "id": "com.pulsehub.snapshot-test" }));
    payloads.insert("widget_write", json!({ "package": pkg_val }));
    payloads.insert(
        "widget_verify",
        json!({
            "package": pkg_val,
            "sampleEvent": { "topic": "system.pulse", "payload": { "ok": true } },
            "sampleState": {},
            "sampleConfig": {}
        }),
    );
    payloads.insert(
        "widget_export",
        json!({ "id": "com.pulsehub.snapshot-test" }),
    );
    payloads.insert(
        "widget_delete",
        json!({ "id": "com.pulsehub.snapshot-test", "confirmed": true }),
    );
    payloads.insert("canvas_list", json!({}));
    payloads.insert(
        "canvas_create",
        json!({ "id": "snap-canvas", "name": "Snap Canvas" }),
    );
    payloads.insert(
        "canvas_layout",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "items": [{
                "widgetId": "com.pulsehub.snapshot-test",
                "x": 60.0,
                "y": 80.0,
                "w": 320,
                "h": 180,
                "visible": true,
                "zIndex": 1,
                "pinned": false
            }]
        }),
    );
    payloads.insert(
        "canvas_auto_layout",
        json!({ "canvasId": DEFAULT_CANVAS_ID, "strategy": "grid", "columns": 2, "gap": 24.0 }),
    );
    payloads.insert(
        "canvas_context",
        json!({ "canvasId": DEFAULT_CANVAS_ID, "includeRecentEvents": true, "eventLimit": 5 }),
    );
    payloads.insert(
        "canvas_deliver",
        json!({
            "artifactId": "snap-rich-card",
            "kind": "rich",
            "title": "Snapshot Rich Card",
            "content": {
                "badge": "OK",
                "badgeTone": "success",
                "blocks": [
                    { "type": "kpi", "id": "k1", "label": "Status", "value": "OK", "tone": "success" }
                ]
            }
        }),
    );
    payloads.insert(
        "canvas_rich_patch",
        json!({
            "artifactId": "snap-rich-card",
            "ops": [
                { "op": "update_block", "blockId": "k1", "patch": { "value": "DONE" } },
                { "op": "append_block", "block": { "type": "markdown", "content": "Patched" } }
            ]
        }),
    );
    payloads.insert(
        "canvas_graph_patch",
        json!({
            "artifactId": "snap-graph-card",
            "branchId": "main",
            "note": "Initial step",
            "ops": [
                { "op": "upsert_group", "id": "g1", "title": "Core", "tone": "accent" },
                { "op": "add_node", "id": "n1", "title": "Node 1", "status": "verified", "groupId": "g1" }
            ]
        }),
    );
    payloads.insert(
        "canvas_graph_read",
        json!({ "artifactId": "snap-graph-card", "branchId": "main", "upToSeq": 10, "includeHistory": false }),
    );
    payloads.insert(
        "ui_ask",
        json!({
            "title": "Approve snapshot?",
            "sourceAgent": "claude-code",
            "urgency": "normal",
            "timeoutSec": 5,
            "body": { "blocks": [{ "type": "markdown", "content": "Confirm" }] },
            "response": { "kind": "confirm" }
        }),
    );
    payloads.insert(
        "ui_present",
        json!({
            "cardId": "snap-present-1",
            "title": "Snapshot status",
            "sourceAgent": "claude-code",
            "status": "running",
            "urgency": "normal",
            "dismissible": true,
            "body": { "blocks": [{ "type": "kpi", "label": "Progress", "value": "100%" }] }
        }),
    );
    payloads.insert(
        "acp_list",
        json!({ "canvasId": DEFAULT_CANVAS_ID, "includeArchived": false }),
    );
    payloads.insert(
        "acp_read",
        json!({ "sessionId": "acp-snap-1", "limit": 20, "includeToolCalls": false }),
    );
    payloads.insert(
        "acp_spawn",
        json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "title": "Snapshot Spawned",
            "engine": "claude",
            "cwd": cwd,
            "permissionMode": "ask"
        }),
    );
    payloads.insert(
        "acp_send",
        json!({ "sessionId": "acp-snap-1", "prompt": "Hello", "source": "acp-snap-1" }),
    );
    payloads.insert("acp_cancel", json!({ "sessionId": "acp-snap-1" }));
    payloads.insert(
        "acp_archive",
        json!({ "sessionId": "acp-snap-1", "force": false, "cascadeArtifacts": "keep" }),
    );
    payloads.insert(
        "acp_delete",
        json!({ "sessionId": "acp-snap-1", "confirmed": true, "force": false, "cascadeArtifacts": "keep" }),
    );
    payloads.insert("rule_list", json!({ "topic": "system.pulse" }));
    payloads.insert(
        "rule_upsert",
        json!({
            "id": "snap-rule-1",
            "name": "Snapshot Rule",
            "enabled": true,
            "topic": "system.pulse",
            "matchMode": "all",
            "conditions": [{ "path": "ok", "op": "eq", "value": true }],
            "forSec": 0,
            "cooldownSec": 60
        }),
    );
    payloads.insert(
        "rule_delete",
        json!({ "id": "snap-rule-1", "confirmed": true }),
    );
    payloads.insert("schedule_list", json!({ "enabledOnly": false }));
    payloads.insert(
        "schedule_upsert",
        json!({
            "id": "snap-sched-1",
            "name": "Snapshot Schedule",
            "enabled": true,
            "scheduleKind": "daily_time",
            "scheduleExpr": "09:00",
            "timezone": "UTC",
            "missedPolicy": "skip"
        }),
    );
    payloads.insert(
        "schedule_delete",
        json!({ "id": "snap-sched-1", "confirmed": true }),
    );

    assert_eq!(payloads.len(), 32, "must cover all 32 MCP tools");

    // 1. Direct deserialization check for all 29 typed Args structs
    serde_json::from_value::<TopicListArgs>(payloads["topic_list"].clone()).unwrap();
    serde_json::from_value::<TopicInspectArgs>(payloads["topic_inspect"].clone()).unwrap();
    serde_json::from_value::<WidgetListArgs>(payloads["widget_list"].clone()).unwrap();
    serde_json::from_value::<WidgetReadArgs>(payloads["widget_read"].clone()).unwrap();
    serde_json::from_value::<WidgetWriteArgs>(payloads["widget_write"].clone()).unwrap();
    serde_json::from_value::<WidgetVerifyArgs>(payloads["widget_verify"].clone()).unwrap();
    serde_json::from_value::<WidgetExportArgs>(payloads["widget_export"].clone()).unwrap();
    serde_json::from_value::<WidgetDeleteArgs>(payloads["widget_delete"].clone()).unwrap();
    serde_json::from_value::<CanvasListArgs>(payloads["canvas_list"].clone()).unwrap();
    serde_json::from_value::<CanvasCreateArgs>(payloads["canvas_create"].clone()).unwrap();
    serde_json::from_value::<CanvasLayoutArgs>(payloads["canvas_layout"].clone()).unwrap();
    serde_json::from_value::<CanvasAutoLayoutArgs>(payloads["canvas_auto_layout"].clone()).unwrap();
    serde_json::from_value::<CanvasContextArgs>(payloads["canvas_context"].clone()).unwrap();
    serde_json::from_value::<CanvasDeliverArgs>(payloads["canvas_deliver"].clone()).unwrap();
    serde_json::from_value::<CanvasRichPatchArgs>(payloads["canvas_rich_patch"].clone()).unwrap();
    serde_json::from_value::<CanvasGraphPatchArgs>(payloads["canvas_graph_patch"].clone()).unwrap();
    serde_json::from_value::<CanvasGraphReadArgs>(payloads["canvas_graph_read"].clone()).unwrap();
    serde_json::from_value::<UiAskArgs>(payloads["ui_ask"].clone()).unwrap();
    serde_json::from_value::<UiPresentArgs>(payloads["ui_present"].clone()).unwrap();
    serde_json::from_value::<AcpListArgs>(payloads["acp_list"].clone()).unwrap();
    serde_json::from_value::<AcpReadArgs>(payloads["acp_read"].clone()).unwrap();
    serde_json::from_value::<AcpSpawnArgs>(payloads["acp_spawn"].clone()).unwrap();
    serde_json::from_value::<AcpSendArgs>(payloads["acp_send"].clone()).unwrap();
    serde_json::from_value::<AcpCancelArgs>(payloads["acp_cancel"].clone()).unwrap();
    serde_json::from_value::<AcpArchiveArgs>(payloads["acp_archive"].clone()).unwrap();
    serde_json::from_value::<AcpDeleteArgs>(payloads["acp_delete"].clone()).unwrap();
    serde_json::from_value::<RuleListArgs>(payloads["rule_list"].clone()).unwrap();
    serde_json::from_value::<RuleUpsertArgs>(payloads["rule_upsert"].clone()).unwrap();
    serde_json::from_value::<RuleDeleteArgs>(payloads["rule_delete"].clone()).unwrap();
    serde_json::from_value::<ScheduleListArgs>(payloads["schedule_list"].clone()).unwrap();
    serde_json::from_value::<ScheduleUpsertArgs>(payloads["schedule_upsert"].clone()).unwrap();
    serde_json::from_value::<ScheduleDeleteArgs>(payloads["schedule_delete"].clone()).unwrap();

    // 2. End-to-end JSON-RPC dispatch for tools (ordered by dependency lifecycle)
    // Seed graph artifact before canvas_graph_patch
    let seed_graph = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "canvas_deliver",
                "arguments": {
                    "artifactId": "snap-graph-card",
                    "kind": "graph",
                    "title": "Snap Graph",
                    "content": {}
                }
            }),
        })
        .await;
    assert!(
        seed_graph.error.is_none(),
        "seed graph: {:?}",
        seed_graph.error
    );

    let ordered_tools = [
        "topic_list",
        "topic_inspect",
        "widget_verify",
        "widget_write",
        "widget_read",
        "widget_list",
        "widget_export",
        "canvas_list",
        "canvas_create",
        "canvas_layout",
        "canvas_auto_layout",
        "canvas_context",
        "canvas_deliver",
        "canvas_rich_patch",
        "canvas_graph_patch",
        "canvas_graph_read",
        "ui_present",
        "acp_list",
        "acp_read",
        "acp_spawn",
        "acp_cancel",
        "acp_archive",
        "acp_delete",
        "rule_upsert",
        "rule_list",
        "rule_delete",
        "schedule_upsert",
        "schedule_list",
        "schedule_delete",
        "widget_delete",
    ];
    for (idx, name) in ordered_tools.iter().enumerate() {
        let resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(100 + idx)),
                method: "tools/call".into(),
                params: json!({ "name": name, "arguments": payloads[*name] }),
            })
            .await;
        assert!(
            resp.error.is_none(),
            "tool '{name}' failed with valid payload: {:?}",
            resp.error
        );
    }

    // ui_ask blocks until answered; answer it asynchronously from HITL coordinator
    let hitl = mcp.hitl().clone();
    let mcp_clone = mcp.clone();
    let ask_args = payloads["ui_ask"].clone();
    let ask_task = tokio::spawn(async move {
        mcp_clone
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(200)),
                method: "tools/call".into(),
                params: json!({ "name": "ui_ask", "arguments": ask_args }),
            })
            .await
    });
    let mut answered = false;
    for _ in 0..40 {
        let snap = hitl.snapshot();
        if let Some(card) = snap.pending_asks.first() {
            hitl.submit_ask_response(HitlAskSubmission {
                request_id: card.request_id.clone(),
                status: HitlAskStatus::Answered,
                choice: Some("confirm".into()),
                values: Default::default(),
                comment: None,
            })
            .expect("submit ask");
            answered = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(answered, "ui_ask card never appeared in HITL inbox");
    let ask_resp = ask_task.await.expect("ask join");
    assert!(
        ask_resp.error.is_none(),
        "ui_ask failed: {:?}",
        ask_resp.error
    );

    // acp_send: verify schema parsing & error/dispatch path cleanly (cannot spawn external claude binary in unit sandbox)
    let send_err = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(201)),
            method: "tools/call".into(),
            params: json!({ "name": "acp_send", "arguments": payloads["acp_send"] }),
        })
        .await;
    // Since acp-snap-1 was already deleted above, service returns InvalidParams("unknown sessionId 'acp-snap-1'") — proving AcpSendArgs parsed & reached service!
    assert!(
        send_err
            .error
            .as_ref()
            .is_some_and(|e| e.message.contains("unknown sessionId")),
        "expected acp_send to parse AcpSendArgs and reach service, got: {:?}",
        send_err
    );

    let _ = std::fs::remove_dir_all(&dir);
}
