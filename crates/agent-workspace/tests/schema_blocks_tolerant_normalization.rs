mod common;

use common::test_mcp_server_with_store;
use serde_json::{json, Value};

async fn call_tool(
    mcp: &agent_workspace::McpServer,
    id: i64,
    name: &str,
    arguments: Value,
) -> agent_workspace::JsonRpcResponse {
    mcp.handle_rpc(agent_workspace::JsonRpcRequest {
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

#[tokio::test]
async fn normalizes_tolerant_rich_blocks_across_deliver_and_patch() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    let deliver_resp = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "observer-acp-32a462b9",
            "kind": "rich",
            "title": "需求开发状态核查",
            "content": {
                "blocks": [
                    {
                        "type": "kpi",
                        "id": "kpi-summary",
                        "columns": 2,
                        "items": [
                            { "label": "REQ-000036", "value": "未开发", "tone": "warning" },
                            { "label": "REQ-000037", "value": "V1已上main", "tone": "info" }
                        ]
                    },
                    {
                        "type": "table",
                        "id": "status-table",
                        "columns": ["需求", "当前阶段", "版本对齐", "待处理任务"],
                        "rows": [["REQ-000036", "draft_plan: pending", "未进入开发", "待生成技术方案"]]
                    },
                    {
                        "type": "checklist",
                        "id": "check-list",
                        "items": [
                            { "checked": true, "text": "REQ-000036 已确认处于 draft_plan: pending" },
                            { "done": true, "title": "REQ-000037 已对齐 V1 已上 main" }
                        ]
                    }
                ]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "deliver failed: {:?}",
        deliver_resp.error
    );

    let state = store
        .get_widget_state("com.pulsehub.artifact.observer-acp-32a462b9")
        .expect("get widget state")
        .expect("widget state exists");
    let blocks = state.state["blocks"].as_array().expect("blocks array");
    assert_eq!(blocks[0]["items"][1]["tone"], json!("accent"));
    assert_eq!(
        blocks[1]["columns"][0],
        json!({ "key": "需求", "label": "需求" })
    );
    assert_eq!(
        blocks[2]["items"][0]["label"],
        json!("REQ-000036 已确认处于 draft_plan: pending")
    );
    assert_eq!(blocks[2]["items"][1]["checked"], json!(true));

    // Also verify canvas_rich_patch (append_block + append_items + update_block) normalizes aliases
    let patch_resp = call_tool(
        &mcp,
        2,
        "canvas_rich_patch",
        json!({
            "artifactId": "observer-acp-32a462b9",
            "ops": [
                {
                    "op": "append_items",
                    "blockId": "check-list",
                    "items": [{ "done": false, "text": "待补充增量回归" }]
                },
                {
                    "op": "append_block",
                    "block": {
                        "type": "table",
                        "id": "patched-table",
                        "columns": [{ "title": "服务" }, "状态"],
                        "rows": [["hub-app", "ok"]]
                    }
                },
                {
                    "op": "update_block",
                    "blockId": "kpi-summary",
                    "patch": {
                        "items": [
                            { "label": "REQ-000038", "value": "进行中", "tone": "ok" }
                        ]
                    }
                }
            ]
        }),
    )
    .await;
    assert!(
        patch_resp.error.is_none(),
        "patch failed: {:?}",
        patch_resp.error
    );

    let updated = store
        .get_widget_state("com.pulsehub.artifact.observer-acp-32a462b9")
        .expect("get updated state")
        .expect("updated state exists");
    let updated_blocks = updated.state["blocks"].as_array().expect("blocks array");
    assert_eq!(updated_blocks[0]["items"][0]["tone"], json!("success"));
    assert_eq!(
        updated_blocks[2]["items"][2]["label"],
        json!("待补充增量回归")
    );
    assert_eq!(updated_blocks[2]["items"][2]["checked"], json!(false));
    assert_eq!(updated_blocks[3]["columns"][0]["key"], json!("服务"));
    assert_eq!(updated_blocks[3]["columns"][0]["label"], json!("服务"));
}
