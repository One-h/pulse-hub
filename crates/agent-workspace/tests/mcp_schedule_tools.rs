mod common;

use agent_workspace::mcp::{
    JsonRpcRequest, McpRequestContext, McpServer, OBSERVER_ALLOWED_MCP_TOOLS,
};
use common::test_mcp_server_with_store;
use hub_contracts::events::HubTopic;
use serde_json::json;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn mcp_schedule_tools_enforce_confirmation_observer_role_and_emit_hub_event() {
    let (_store, mcp, bus) = test_mcp_server_with_store();
    let mut rx = bus.subscribe();

    assert!(OBSERVER_ALLOWED_MCP_TOOLS.contains(&"schedule_list"));
    assert!(!OBSERVER_ALLOWED_MCP_TOOLS.contains(&"schedule_upsert"));
    assert!(!OBSERVER_ALLOWED_MCP_TOOLS.contains(&"schedule_delete"));

    // 1. Upsert valid schedule emits hub.scheduled_triggers.updated
    let upsert_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "schedule_upsert",
                "arguments": {
                    "id": "weekly-report",
                    "name": "Weekly Report",
                    "enabled": true,
                    "scheduleKind": "cron",
                    "scheduleExpr": "0 17 * * 5",
                    "timezone": "+08:00",
                    "missedPolicy": "skip",
                    "payloadJson": { "kind": "weekly" }
                }
            }),
        })
        .await;
    assert!(
        upsert_resp.error.is_none(),
        "upsert failed: {:?}",
        upsert_resp.error
    );
    let structured = &upsert_resp.result.unwrap()["structuredContent"];
    assert_eq!(structured["created"], true);
    assert_eq!(structured["schedule"]["topic"], "schedule.weekly-report");
    assert!(structured["schedule"]["nextFireAt"].is_i64());

    let hub_evt = timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("hub event timeout")
        .expect("hub event recv");
    assert_eq!(hub_evt.topic, HubTopic::ScheduledTriggersUpdated.as_str());
    assert_eq!(hub_evt.payload["action"], "upsert");
    assert_eq!(hub_evt.payload["triggerId"], "weekly-report");

    // 2. Reject 6-field sub-minute cron
    let bad_cron = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "schedule_upsert",
                "arguments": {
                    "name": "Too Fast",
                    "scheduleKind": "cron",
                    "scheduleExpr": "*/10 * * * * *"
                }
            }),
        })
        .await;
    assert!(bad_cron.error.is_some(), "6-field cron must be rejected");

    // 3. Observer can list but cannot mutate
    let observer_ctx = McpRequestContext::with_observer_target(Some("obs-1"), "acp-parent");
    let obs_list = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(3)),
                method: "tools/call".into(),
                params: json!({ "name": "schedule_list", "arguments": {} }),
            },
            observer_ctx.clone(),
        )
        .await;
    assert!(obs_list.error.is_none());
    assert_eq!(obs_list.result.unwrap()["structuredContent"]["count"], 1);

    let obs_upsert = mcp
        .handle_request(
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(4)),
                method: "tools/call".into(),
                params: json!({
                    "name": "schedule_upsert",
                    "arguments": { "name": "Blocked", "scheduleKind": "daily_time", "scheduleExpr": "09:00" }
                }),
            },
            observer_ctx,
        )
        .await;
    assert!(obs_upsert
        .error
        .as_ref()
        .is_some_and(|e| e.message.contains("forbidden for observer")));

    // 4. schedule_delete requires confirmed=true
    let unconfirmed = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(5)),
            method: "tools/call".into(),
            params: json!({
                "name": "schedule_delete",
                "arguments": { "id": "weekly-report", "confirmed": false }
            }),
        })
        .await;
    assert!(unconfirmed
        .error
        .as_ref()
        .is_some_and(|e| e.message.contains("confirmed: true")));

    let deleted = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(6)),
            method: "tools/call".into(),
            params: json!({
                "name": "schedule_delete",
                "arguments": { "id": "weekly-report", "confirmed": true }
            }),
        })
        .await;
    assert!(deleted.error.is_none());
    assert_eq!(
        deleted.result.unwrap()["structuredContent"]["deleted"],
        true
    );

    let list_after = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(7)),
            method: "tools/call".into(),
            params: json!({ "name": "schedule_list", "arguments": {} }),
        })
        .await;
    assert_eq!(list_after.result.unwrap()["structuredContent"]["count"], 0);

    let _ = McpServer::tool_definitions();
}
