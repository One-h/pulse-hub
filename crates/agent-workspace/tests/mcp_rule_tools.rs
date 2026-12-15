mod common;

use agent_workspace::*;
use async_trait::async_trait;
use common::{test_mcp_server, test_mcp_server_from_bus};
use core_bus::{
    bind_local_listener, build_bus_router, AcpRouteDeliverer, AcpRouteDeliveryOutcome, BusError,
    BusServerState, EventBus,
};
use futures_util::StreamExt;
use hub_contracts::desktop::EdgeDirection;
use hub_contracts::events::{HUB_NOTIFICATION_ROUTED_TOPIC, HUB_NOTIFICATION_RULES_UPDATED_TOPIC};
use hub_contracts::notifications::{AcpRouteDispatchEvent, AcpRouteStatus, NotificationSettings};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex as AsyncMutex;
use tokio::time::{timeout, Duration};
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};

struct RecordingAcpDeliverer {
    calls: AtomicUsize,
    delivered: AsyncMutex<Vec<(String, String)>>,
}

impl RecordingAcpDeliverer {
    fn new() -> Self {
        Self {
            calls: AtomicUsize::new(0),
            delivered: AsyncMutex::new(Vec::new()),
        }
    }
}

#[async_trait]
impl AcpRouteDeliverer for RecordingAcpDeliverer {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.delivered.lock().await.push((
            dispatch.target_session_id.clone(),
            dispatch.rendered_prompt.clone(),
        ));
        Ok(AcpRouteDeliveryOutcome {
            target_session_label: Some("Ops Triage".into()),
        })
    }
}

#[tokio::test]
async fn mcp_registers_rule_tools_with_underscore_names_and_supports_dot_aliases() {
    let (mcp, _bus) = test_mcp_server();

    let tools_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(tools_resp.error.is_none());
    let tools = tools_resp.result.expect("tools/list")["tools"]
        .as_array()
        .cloned()
        .expect("tools array");
    let by_name: std::collections::HashMap<&str, &Value> = tools
        .iter()
        .filter_map(|t| Some((t.get("name")?.as_str()?, t)))
        .collect();

    assert!(by_name.contains_key("rule_list"));
    assert!(by_name.contains_key("rule_upsert"));
    assert!(by_name.contains_key("rule_delete"));
    assert!(!by_name.contains_key("rule.list"));
    assert!(!by_name.contains_key("rule.upsert"));
    assert!(!by_name.contains_key("rule.delete"));

    let upsert_req = by_name["rule_upsert"]["inputSchema"]["required"]
        .as_array()
        .expect("rule_upsert required");
    assert!(upsert_req.contains(&json!("name")));
    assert!(upsert_req.contains(&json!("topic")));

    let del_req = by_name["rule_delete"]["inputSchema"]["required"]
        .as_array()
        .expect("rule_delete required");
    assert!(del_req.contains(&json!("id")));
    assert!(del_req.contains(&json!("confirmed")));

    // Backward-compatible dot aliases in dispatch_tool work seamlessly
    let alias_upsert = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule.upsert",
                "arguments": {
                    "id": "rule-alias-1",
                    "name": "Alias Rule",
                    "topic": "alerts.alias"
                }
            }),
        })
        .await;
    assert!(
        alias_upsert.error.is_none(),
        "alias upsert failed: {:?}",
        alias_upsert.error
    );

    let alias_list = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(3)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule.list",
                "arguments": { "topic": "alerts.alias" }
            }),
        })
        .await;
    assert!(alias_list.error.is_none());
    assert_eq!(
        alias_list.result.expect("list")["structuredContent"]["count"],
        1
    );

    let alias_delete = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(4)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule.delete",
                "arguments": { "id": "rule-alias-1", "confirmed": true }
            }),
        })
        .await;
    assert!(alias_delete.error.is_none());
    assert_eq!(
        alias_delete.result.expect("del")["structuredContent"]["deleted"],
        true
    );
}

#[tokio::test]
async fn mcp_rule_upsert_update_hot_reload_dedup_list_and_delete_lifecycle() {
    let (mcp, bus) = test_mcp_server();
    let deliverer = Arc::new(RecordingAcpDeliverer::new());
    bus.set_acp_route_deliverer(deliverer.clone());

    let mut bus_rx = bus.subscribe();
    let mut trigger_rx = bus.notifications().subscribe_triggers();

    // 1. Create a complex rule with conditions, dedupKeyTemplate, OS notification, highlight, edge summon, and ACP routing
    let create_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(10)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_upsert",
                "arguments": {
                    "name": "CI Failure Router",
                    "topic": "ci.*",
                    "matchMode": "all",
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "failed" },
                        { "path": "attempts", "op": "gte", "value": 2 }
                    ],
                    "forSec": 0,
                    "cooldownSec": 0,
                    "dedupKeyTemplate": "{{repo}}-{{runId}}",
                    "dedupTtlSec": 300,
                    "actions": {
                        "osNotification": {
                            "enabled": true,
                            "title": "CI Failed: {{repo}}",
                            "body": "Run #{{runId}} failed"
                        },
                        "highlightWidgetId": "com.pulsehub.ci-card",
                        "summonEdge": "right",
                        "routeToAcpSession": {
                            "enabled": true,
                            "targetSessionId": "sess-ops-main",
                            "promptTemplate": "Investigate {{repo}} run {{runId}}"
                        }
                    },
                    "sourceWidgetId": "com.pulsehub.ci-card"
                }
            }),
        })
        .await;
    assert!(
        create_resp.error.is_none(),
        "rule_upsert failed: {:?}",
        create_resp.error
    );
    let create_sc = &create_resp.result.expect("create")["structuredContent"];
    assert_eq!(create_sc["ok"], true);
    assert_eq!(create_sc["created"], true);
    let rule_id = create_sc["id"].as_str().expect("generated id").to_string();
    assert!(rule_id.starts_with("rule-"));
    assert_eq!(create_sc["rule"]["topic"], "ci.*");
    assert_eq!(create_sc["rule"]["dedupKeyTemplate"], "{{repo}}-{{runId}}");
    assert_eq!(create_sc["rule"]["actions"]["summonEdge"], "right");
    let created_at = create_sc["rule"]["createdAt"].as_i64().expect("createdAt");

    // Verify bus broadcast for real-time Settings UI sync
    let upsert_evt = timeout(Duration::from_secs(1), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_RULES_UPDATED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("rules updated event on create");
    assert_eq!(upsert_evt.payload["action"], "upsert");
    assert_eq!(upsert_evt.payload["ruleId"], rule_id);

    // 2. Hot-effective check (no restart!): publish matching event -> OS trigger + ACP delivery fire immediately
    bus.publish(
        "ci.build",
        json!({ "status": "failed", "attempts": 2, "repo": "pulse-hub", "runId": "42" }),
        "push:http",
    );

    let fired = timeout(Duration::from_secs(2), trigger_rx.recv())
        .await
        .expect("trigger timeout")
        .expect("trigger");
    assert_eq!(fired.rule_id, rule_id);
    assert_eq!(fired.title, "CI Failed: pulse-hub");
    assert_eq!(fired.summon_edge, Some(EdgeDirection::Right));
    assert_eq!(
        fired.highlight_widget_id.as_deref(),
        Some("com.pulsehub.ci-card")
    );

    let routed = timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("routed event timeout");
    assert_eq!(routed.payload["targetSessionId"], "sess-ops-main");
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 1);

    // 3. Dedup check: same {{repo}}-{{runId}} within 300s TTL is skipped; different runId delivers!
    bus.publish(
        "ci.build",
        json!({ "status": "failed", "attempts": 3, "repo": "pulse-hub", "runId": "42" }),
        "push:http",
    );
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 1);
    let routing_hist = bus
        .notifications()
        .list_acp_routing_history(10)
        .expect("routing history");
    assert_eq!(routing_hist[0].status, AcpRouteStatus::DedupSkipped);
    assert_eq!(routing_hist[0].dedup_key.as_deref(), Some("pulse-hub-42"));

    bus.publish(
        "ci.build",
        json!({ "status": "failed", "attempts": 2, "repo": "pulse-hub", "runId": "43" }),
        "push:http",
    );
    timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("second unique dedup key routed");
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 2);

    // 4. Update existing rule in place: tighten condition to attempts >= 5 and test hot reload
    let update_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(11)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_upsert",
                "arguments": {
                    "id": rule_id,
                    "name": "CI Failure Router v2",
                    "topic": "ci.*",
                    "matchMode": "all",
                    "conditions": [
                        { "path": "status", "op": "eq", "value": "failed" },
                        { "path": "attempts", "op": "gte", "value": 5 }
                    ],
                    "forSec": 0,
                    "cooldownSec": 0,
                    "dedupKeyTemplate": "{{repo}}-{{runId}}",
                    "dedupTtlSec": 300,
                    "actions": {
                        "routeToAcpSession": {
                            "enabled": true,
                            "targetSessionId": "sess-ops-secondary",
                            "promptTemplate": "Urgent {{repo}} run {{runId}}"
                        }
                    }
                }
            }),
        })
        .await;
    assert!(update_resp.error.is_none());
    let update_sc = &update_resp.result.expect("update")["structuredContent"];
    assert_eq!(update_sc["created"], false);
    assert_eq!(update_sc["id"], rule_id);
    assert_eq!(update_sc["rule"]["createdAt"], created_at);
    assert_eq!(update_sc["rule"]["name"], "CI Failure Router v2");

    // attempts=3 no longer matches updated threshold >=5; attempts=6 fires and routes to sess-ops-secondary
    bus.publish(
        "ci.build",
        json!({ "status": "failed", "attempts": 3, "repo": "pulse-hub", "runId": "44" }),
        "push:http",
    );
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 2);

    bus.publish(
        "ci.build",
        json!({ "status": "failed", "attempts": 6, "repo": "pulse-hub", "runId": "44" }),
        "push:http",
    );
    timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_ROUTED_TOPIC
                    && evt.payload["targetSessionId"] == "sess-ops-secondary"
                {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("updated target session routed");
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 3);

    // 5. rule_list filters by topic (including wildcard overlap) and targetSessionId
    let _other_rule = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(12)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_upsert",
                "arguments": {
                    "id": "rule-cpu",
                    "name": "CPU Alert",
                    "topic": "system.pulse",
                    "conditions": [{ "path": "cpuPercent", "op": "gt", "value": 90 }]
                }
            }),
        })
        .await;

    let all_list = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(13)),
            method: "tools/call".into(),
            params: json!({ "name": "rule_list", "arguments": {} }),
        })
        .await;
    let all_sc = &all_list.result.expect("all")["structuredContent"];
    assert_eq!(all_sc["count"], 2);
    assert_eq!(all_sc["notificationsMuted"], false);
    assert_eq!(all_sc["autoRoutingPaused"], false);

    let topic_filtered = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(14)),
            method: "tools/call".into(),
            params: json!({ "name": "rule_list", "arguments": { "topic": "ci.build" } }),
        })
        .await;
    let tf_sc = &topic_filtered.result.expect("tf")["structuredContent"];
    assert_eq!(tf_sc["count"], 1);
    assert_eq!(tf_sc["rules"][0]["id"], rule_id);

    let session_filtered = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(15)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_list",
                "arguments": { "targetSessionId": "sess-ops-secondary" }
            }),
        })
        .await;
    let sf_sc = &session_filtered.result.expect("sf")["structuredContent"];
    assert_eq!(sf_sc["count"], 1);
    assert_eq!(sf_sc["rules"][0]["id"], rule_id);

    // 6. rule_delete enforces confirmed: true; deleting hot-reloads engine and broadcasts change
    let delete_missing_confirm = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(16)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_delete",
                "arguments": { "id": rule_id }
            }),
        })
        .await;
    assert!(delete_missing_confirm.error.is_some());
    assert!(delete_missing_confirm
        .error
        .expect("err")
        .message
        .contains("confirmed: true"));

    let delete_false_confirm = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(17)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_delete",
                "arguments": { "id": rule_id, "confirmed": false }
            }),
        })
        .await;
    assert!(delete_false_confirm.error.is_some());
    assert!(bus
        .notifications()
        .get_rule(&rule_id)
        .expect("get")
        .is_some());

    let delete_ok = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(18)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_delete",
                "arguments": { "id": rule_id, "confirmed": true }
            }),
        })
        .await;
    assert!(delete_ok.error.is_none());
    assert_eq!(
        delete_ok.result.expect("del")["structuredContent"]["deleted"],
        true
    );
    assert!(bus
        .notifications()
        .get_rule(&rule_id)
        .expect("get after del")
        .is_none());

    let del_evt = timeout(Duration::from_secs(1), async {
        loop {
            if let Ok(evt) = bus_rx.recv().await {
                if evt.topic == HUB_NOTIFICATION_RULES_UPDATED_TOPIC
                    && evt.payload["action"] == "delete"
                {
                    return evt;
                }
            }
        }
    })
    .await
    .expect("delete broadcast timeout");
    assert_eq!(del_evt.payload["ruleId"], rule_id);

    // After deletion, matching event no longer triggers ACP route
    bus.publish(
        "ci.build",
        json!({ "status": "failed", "attempts": 8, "repo": "pulse-hub", "runId": "99" }),
        "push:http",
    );
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn mcp_rule_upsert_respects_global_auto_routing_paused_and_rejects_invalid_inputs() {
    let (mcp, bus) = test_mcp_server();
    let deliverer = Arc::new(RecordingAcpDeliverer::new());
    bus.set_acp_route_deliverer(deliverer.clone());

    // Human pauses global auto-routing
    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: true,
            ..NotificationSettings::default()
        })
        .expect("pause global auto routing");

    // Agent cannot bypass global pause flag via rule_upsert
    let bypass_attempt = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_upsert",
                "arguments": {
                    "name": "Try Bypass",
                    "topic": "alerts.prod",
                    "autoRoutingPaused": false
                }
            }),
        })
        .await;
    assert!(bypass_attempt.error.is_some());

    // Rule created by agent while paused reflects autoRoutingPaused=true and DOES NOT dispatch to ACP
    let created = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(2)),
            method: "tools/call".into(),
            params: json!({
                "name": "rule_upsert",
                "arguments": {
                    "name": "Prod Alert Route",
                    "topic": "alerts.prod",
                    "cooldownSec": 0,
                    "actions": {
                        "routeToAcpSession": {
                            "enabled": true,
                            "targetSessionId": "sess-prod",
                            "promptTemplate": "Inspect {{message}}"
                        }
                    }
                }
            }),
        })
        .await;
    assert!(created.error.is_none());
    let created_sc = &created.result.expect("created")["structuredContent"];
    assert_eq!(created_sc["autoRoutingPaused"], true);

    bus.publish(
        "alerts.prod",
        json!({ "message": "502 spike" }),
        "push:http",
    );
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 0);

    // Once human unpauses, subsequent event routes immediately
    bus.notifications()
        .update_settings(&NotificationSettings {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: false,
            ..NotificationSettings::default()
        })
        .expect("resume global auto routing");

    bus.publish(
        "alerts.prod",
        json!({ "message": "502 again" }),
        "push:http",
    );
    for _ in 0..40 {
        if deliverer.calls.load(Ordering::SeqCst) == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    assert_eq!(deliverer.calls.load(Ordering::SeqCst), 1);

    // Invalid inputs MUST be rejected with clear errors
    let invalid_cases = vec![
        json!({ "name": "Bad op", "topic": "a.b", "conditions": [{ "path": "x", "op": "regex", "value": ".*" }] }),
        json!({ "name": "Bad num", "topic": "a.b", "conditions": [{ "path": "x", "op": "gt", "value": "nan" }] }),
        json!({ "name": "Missing val", "topic": "a.b", "conditions": [{ "path": "x", "op": "eq" }] }),
        json!({ "name": "Bad exists", "topic": "a.b", "conditions": [{ "path": "x", "op": "exists", "value": "yes" }] }),
        json!({ "name": "Bad path", "topic": "a.b", "conditions": [{ "path": "a..b", "op": "eq", "value": 1 }] }),
        json!({ "name": "Template path", "topic": "a.b", "conditions": [{ "path": "{{cpu}}", "op": "gt", "value": 80 }] }),
        json!({ "name": "Bad dedup", "topic": "a.b", "dedupKeyTemplate": "{{unclosed" }),
        json!({ "name": "Empty dedup", "topic": "a.b", "dedupKeyTemplate": "{{}}" }),
        json!({ "name": "Bad dedup path", "topic": "a.b", "dedupKeyTemplate": "{{items[bad]}}" }),
        json!({ "name": "Unknown field", "topic": "a.b", "unexpectedField": true }),
        json!({ "name": "Unknown cond field", "topic": "a.b", "conditions": [{ "path": "x", "op": "eq", "value": 1, "extra": 2 }] }),
        json!({ "name": "Unknown action", "topic": "a.b", "actions": { "sendEmail": true } }),
        json!({ "name": "Empty acp target", "topic": "a.b", "actions": { "routeToAcpSession": { "enabled": true, "targetSessionId": "  " } } }),
        json!({ "name": "Bad matchMode", "topic": "a.b", "matchMode": "xor" }),
        json!({ "name": "Bad edge", "topic": "a.b", "actions": { "summonEdge": "center" } }),
    ];

    for (idx, args) in invalid_cases.into_iter().enumerate() {
        let resp = mcp
            .handle_rpc(JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(100 + idx)),
                method: "tools/call".into(),
                params: json!({
                    "name": "rule_upsert",
                    "arguments": args
                }),
            })
            .await;
        assert!(
            resp.error.is_some(),
            "expected validation error for case #{idx}: {args}"
        );
    }
}

async fn post_http_json(
    addr: std::net::SocketAddr,
    path: &str,
    token: &str,
    body: &Value,
) -> Value {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let payload = serde_json::to_string(body).expect("serialize body");
    let mut stream = tokio::net::TcpStream::connect(addr)
        .await
        .expect("connect tcp");
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).await.expect("write req");
    stream.flush().await.expect("flush req");

    let mut raw = String::new();
    stream.read_to_string(&mut raw).await.expect("read resp");
    let (_headers, json_body) = raw.split_once("\r\n\r\n").expect("http separator");
    serde_json::from_str(json_body.trim()).expect("parse response json")
}

#[tokio::test]
async fn mcp_http_and_ws_broadcast_syncs_rules_across_reopen_and_realtime_settings() {
    let dir = std::env::temp_dir().join(format!("pulse-hub-mcp-rule-e2e-{}", EventBus::now_ms()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("mkdir");
    let db_path = dir.join("rules.sqlite");

    let saved_id: String;
    {
        let store = hub_store::StateStore::open_file(&db_path).expect("open db");
        let proxy =
            core_bus::NetworkProxy::new(Arc::new(core_bus::MemorySecretResolver::default()))
                .expect("proxy");
        let bus = EventBus::new(store.clone(), proxy);
        let mcp = test_mcp_server_from_bus(&store, &bus, dir.join("exports"), "rule-tok");

        let app = build_bus_router(BusServerState {
            bus: bus.clone(),
            bearer_token: "rule-tok".into(),
        })
        .merge(build_mcp_router(mcp));

        let (listener, addr) = bind_local_listener(0).await.expect("bind");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let (mut ws_stream, _) = connect_async(format!("ws://{addr}/api/v1/ws?token=rule-tok"))
            .await
            .expect("connect ws");

        let rpc_resp = post_http_json(
            addr,
            "/mcp",
            "rule-tok",
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "rule_upsert",
                    "arguments": {
                        "name": "HTTP Persisted Rule",
                        "topic": "sys.disk",
                        "cooldownSec": 0,
                        "conditions": [{ "path": "usedPct", "op": "gte", "value": 90 }],
                        "actions": {
                            "osNotification": {
                                "enabled": true,
                                "title": "Disk Full {{usedPct}}%",
                                "body": "Mount {{mount}}"
                            }
                        }
                    }
                }
            }),
        )
        .await;
        assert!(rpc_resp.get("error").is_none(), "rpc error: {rpc_resp}");
        saved_id = rpc_resp["result"]["structuredContent"]["id"]
            .as_str()
            .expect("id")
            .to_string();

        // WS client immediately receives hub.notification.rules.updated for real-time Settings UI sync
        let ws_sync = timeout(Duration::from_secs(2), async {
            while let Some(Ok(frame)) = ws_stream.next().await {
                if let WsMsg::Text(txt) = frame {
                    if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                        if v.get("topic").and_then(Value::as_str)
                            == Some(HUB_NOTIFICATION_RULES_UPDATED_TOPIC)
                        {
                            return v;
                        }
                    }
                }
            }
            panic!("ws closed before rules updated event");
        })
        .await
        .expect("ws rules sync timeout");
        assert_eq!(ws_sync["payload"]["ruleId"], saved_id);

        // Push matching event over HTTP -> WS receives notification.fired immediately without restart
        let push_resp = post_http_json(
            addr,
            "/api/v1/push/sys.disk",
            "rule-tok",
            &json!({ "usedPct": 95, "mount": "/data" }),
        )
        .await;
        assert_eq!(push_resp["ok"], true);

        let ws_fired = timeout(Duration::from_secs(2), async {
            while let Some(Ok(frame)) = ws_stream.next().await {
                if let WsMsg::Text(txt) = frame {
                    if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                        if v.get("type").and_then(Value::as_str) == Some("notification.fired") {
                            return v;
                        }
                    }
                }
            }
            panic!("ws closed before notification.fired");
        })
        .await
        .expect("ws notification.fired timeout");
        assert_eq!(ws_fired["notification"]["title"], "Disk Full 95%");
    }

    // Reopen SQLite store cleanly -> rule persisted across restart
    let reopened = hub_store::StateStore::open_file(&db_path).expect("reopen");
    let rules = reopened.list_notification_rules().expect("list");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].id, saved_id);
    assert_eq!(rules[0].name, "HTTP Persisted Rule");

    let _ = std::fs::remove_dir_all(&dir);
}
