mod common;

use agent_workspace::{ArtifactService, JsonRpcRequest, JsonRpcResponse, McpServer};
use common::test_mcp_server_with_store;
use hub_app::AppPaths;
use hub_contracts::artifact::ArtifactLiveStatus;
use serde_json::{json, Value};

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

#[tokio::test]
async fn canvas_deliver_supports_live_proposal_resolvers_and_enforces_reapproval_on_change() {
    let (store, mcp, bus) = test_mcp_server_with_store();

    // 1. Unsafe resolver (undeclared host) rejected before touching SQLite
    let unsafe_resp = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "unsafe-resolver",
            "kind": "rich",
            "title": "Unsafe Resolver",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "Init" }] },
            "liveProposal": {
                "permissions": { "network": ["api.internal.local"], "commands": [] },
                "resolvers": [{
                    "id": "auth",
                    "steps": [{
                        "id": "login",
                        "type": "http",
                        "url": "https://undeclared.example.com/token",
                        "method": "POST",
                        "extract": [{ "name": "tok", "from": "json", "path": "token" }]
                    }]
                }],
                "sources": [{
                    "id": "poll",
                    "type": "http_poll",
                    "url": "https://api.internal.local/query",
                    "method": "POST",
                    "headers": { "Authorization": "Bearer {{resolver:auth.tok}}" },
                    "body": { "limit": 20 },
                    "intervalSec": 30,
                    "topic": "ops.metrics"
                }]
            }
        }),
    )
    .await;
    assert!(
        unsafe_resp.error.is_some(),
        "undeclared resolver host must be rejected by canvas_deliver"
    );

    // 2. Valid liveProposal with POST http_poll body + resolvers lands as pending_approval with ZERO active resolvers
    let valid_proposal = json!({
        "summary": "Exchange session token and query metrics every 30s.",
        "permissions": {
            "network": ["auth.internal.local", "api.internal.local"],
            "commands": []
        },
        "resolvers": [{
            "id": "auth",
            "label": "Session Token",
            "steps": [{
                "id": "exchange",
                "type": "http",
                "url": "https://auth.internal.local/token",
                "method": "POST",
                "body": { "grant": "client_credentials" },
                "extract": [{ "name": "tok", "from": "json", "path": "access_token", "sensitive": true }]
            }],
            "cacheTtlSec": 300
        }],
        "sources": [{
            "id": "metrics-post",
            "type": "http_poll",
            "url": "https://api.internal.local/v1/query",
            "method": "POST",
            "contentType": "json",
            "headers": { "Authorization": "Bearer {{resolver:auth.tok}}" },
            "body": { "window": "15m" },
            "invalidateOn": [{ "resolverId": "auth", "statuses": [401] }],
            "intervalSec": 30,
            "topic": "ops.metrics"
        }]
    });

    let deliver_resp = call_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "ops-resolver-card",
            "kind": "rich",
            "title": "Ops Metrics",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "Pending" }] },
            "liveProposal": valid_proposal
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "valid liveProposal with resolvers failed: {deliver_resp:?}"
    );

    let widget_id = "com.pulsehub.artifact.ops-resolver-card";
    let pending = store
        .get_widget(widget_id)
        .expect("get widget")
        .expect("widget exists");
    assert_eq!(
        pending.manifest.artifact.as_ref().expect("art").live_status,
        ArtifactLiveStatus::PendingApproval
    );
    assert!(pending.manifest.resolvers.is_empty());
    assert!(pending.manifest.sources.is_empty());
    assert_eq!(
        pending
            .manifest
            .artifact
            .as_ref()
            .expect("art")
            .live_proposal
            .as_ref()
            .expect("proposal")
            .resolvers
            .len(),
        1
    );

    // 3. Explicit user activation copies resolvers & POST source into active manifest
    let artifact_service = ArtifactService::new(
        store.clone(),
        bus.clone(),
        AppPaths::from_data_dir(std::env::temp_dir()),
    );
    let active = artifact_service
        .activate_live(widget_id, true)
        .expect("activate live artifact");
    assert_eq!(
        active.manifest.artifact.as_ref().expect("art").live_status,
        ArtifactLiveStatus::Active
    );
    assert_eq!(active.manifest.resolvers.len(), 1);
    assert_eq!(active.manifest.sources.len(), 1);
    assert_eq!(active.manifest.sources[0].method, "POST");
    assert!(active.manifest.sources[0].body.is_some());

    // 4. Updating liveProposal with a modified resolver step drops card back to pending_approval
    let modified_proposal = json!({
        "permissions": {
            "network": ["auth.internal.local", "api.internal.local"],
            "commands": []
        },
        "resolvers": [{
            "id": "auth",
            "steps": [{
                "id": "exchange",
                "type": "http",
                "url": "https://auth.internal.local/v2/token",
                "method": "POST",
                "extract": [{ "name": "tok", "from": "json", "path": "access_token", "sensitive": true }]
            }]
        }],
        "sources": [{
            "id": "metrics-post",
            "type": "http_poll",
            "url": "https://api.internal.local/v1/query",
            "method": "POST",
            "headers": { "Authorization": "Bearer {{resolver:auth.tok}}" },
            "body": { "window": "15m" },
            "intervalSec": 30,
            "topic": "ops.metrics"
        }]
    });
    let update_resp = call_tool(
        &mcp,
        3,
        "canvas_deliver",
        json!({
            "artifactId": "ops-resolver-card",
            "kind": "rich",
            "title": "Ops Metrics",
            "content": { "blocks": [{ "type": "kpi", "label": "Status", "value": "Updated" }] },
            "liveProposal": modified_proposal
        }),
    )
    .await;
    assert!(update_resp.error.is_none());

    let after_update = store
        .get_widget(widget_id)
        .expect("get widget")
        .expect("widget exists");
    assert_eq!(
        after_update
            .manifest
            .artifact
            .as_ref()
            .expect("art")
            .live_status,
        ArtifactLiveStatus::PendingApproval,
        "changing resolver steps must require re-approval"
    );
    assert!(after_update.manifest.resolvers.is_empty());

    bus.stop_widget_sources(widget_id);
}
