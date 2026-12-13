mod common;

use agent_workspace::{ArtifactService, JsonRpcRequest, JsonRpcResponse, McpServer};
use axum::{routing::get, Json, Router};
use common::{test_mcp_server, test_mcp_server_with_store};
use hub_app::AppPaths;
use hub_contracts::artifact::ArtifactLiveStatus;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::time::{sleep, timeout, Duration};
use widget_pkg::WidgetPackage;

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
async fn mcp_does_not_expose_unapproved_artifact_activation_or_promotion_tools() {
    let (mcp, _bus) = test_mcp_server();

    let resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(resp.error.is_none());
    let tools = resp.result.expect("tools/list")["tools"]
        .as_array()
        .expect("tools array")
        .clone();

    let names: Vec<&str> = tools
        .iter()
        .filter_map(|t| t.get("name").and_then(Value::as_str))
        .collect();

    assert!(names.contains(&"canvas_deliver"));
    for forbidden in [
        "widget_activate_artifact_live",
        "widget_pause_artifact_live",
        "widget_promote_artifact",
        "widget_refresh_artifact_live",
    ] {
        assert!(
            !names.contains(&forbidden),
            "MCP must never expose desktop-only privilege command '{forbidden}'"
        );
    }
}

#[tokio::test]
async fn rejects_unsafe_live_proposals_during_canvas_deliver() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    let cases: Vec<(&str, Value)> = vec![
        (
            "raw_shell_sh",
            json!({
                "permissions": { "commands": ["sh"], "network": [] },
                "sources": [{
                    "id": "bad-shell",
                    "type": "local_command",
                    "command": "sh",
                    "args": ["-c", "echo hi"],
                    "intervalSec": 30,
                    "topic": "artifact.bad.shell"
                }]
            }),
        ),
        (
            "raw_shell_bash",
            json!({
                "permissions": { "commands": ["bash"], "network": [] },
                "sources": [{
                    "id": "bad-bash",
                    "type": "local_command",
                    "command": "bash",
                    "args": ["-c", "uname"],
                    "intervalSec": 30,
                    "topic": "artifact.bad.bash"
                }]
            }),
        ),
        (
            "templated_command_name",
            json!({
                "permissions": { "commands": ["{{config:cmd}}"], "network": [] },
                "sources": [{
                    "id": "bad-tpl",
                    "type": "local_command",
                    "command": "{{config:cmd}}",
                    "args": [],
                    "intervalSec": 30,
                    "topic": "artifact.bad.tpl"
                }]
            }),
        ),
        (
            "piped_command_name",
            json!({
                "permissions": { "commands": ["echo|cat"], "network": [] },
                "sources": [{
                    "id": "bad-pipe",
                    "type": "local_command",
                    "command": "echo|cat",
                    "args": [],
                    "intervalSec": 30,
                    "topic": "artifact.bad.pipe"
                }]
            }),
        ),
        (
            "secret_in_command_args",
            json!({
                "permissions": { "commands": ["echo"], "network": [] },
                "sources": [{
                    "id": "bad-secret",
                    "type": "local_command",
                    "command": "echo",
                    "args": ["{{secret:github_token}}"],
                    "intervalSec": 30,
                    "topic": "artifact.bad.secret"
                }]
            }),
        ),
        (
            "wildcard_network_host",
            json!({
                "permissions": { "commands": [], "network": ["*.github.com"] },
                "sources": [{
                    "id": "bad-wildcard",
                    "type": "http_poll",
                    "url": "https://api.github.com/zen",
                    "intervalSec": 30,
                    "topic": "artifact.bad.wildcard"
                }]
            }),
        ),
        (
            "cloud_metadata_host",
            json!({
                "permissions": { "commands": [], "network": ["169.254.169.254"] },
                "sources": [{
                    "id": "bad-meta",
                    "type": "http_poll",
                    "url": "http://169.254.169.254/latest/meta-data/",
                    "intervalSec": 30,
                    "topic": "artifact.bad.meta"
                }]
            }),
        ),
        (
            "unsafe_logic_js",
            json!({
                "topics": ["artifact.bad.logic"],
                "logicJs": "export function onEvent() { return eval('1+1'); }"
            }),
        ),
        (
            "reserved_hub_topic",
            json!({
                "topics": ["hub.widget.updated"]
            }),
        ),
        (
            "push_source_smuggling_command",
            json!({
                "sources": [{
                    "id": "bad-push",
                    "type": "push",
                    "command": "echo",
                    "topic": "artifact.bad.push"
                }]
            }),
        ),
    ];

    for (idx, (label, proposal)) in cases.into_iter().enumerate() {
        let artifact_id = format!("reject-{label}");
        let resp = call_tool(
            &mcp,
            100 + idx as i64,
            "canvas_deliver",
            json!({
                "artifactId": artifact_id,
                "kind": "markdown",
                "title": format!("Unsafe {label}"),
                "content": "# Snapshot",
                "liveProposal": proposal
            }),
        )
        .await;
        assert!(
            resp.error.is_some(),
            "expected unsafe liveProposal '{label}' to be rejected"
        );
        let widget_id = format!("com.pulsehub.artifact.reject-{}", label.replace('_', "-"));
        assert!(
            store.get_widget(&widget_id).expect("query store").is_none(),
            "rejected artifact '{label}' must not be persisted"
        );
    }
}

#[tokio::test]
async fn delivers_zero_permission_http_poll_activates_pauses_and_promotes_with_zip_roundtrip() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let artifact_svc = ArtifactService::new(
        store.clone(),
        bus.clone(),
        AppPaths::from_data_dir(std::env::temp_dir()),
    );

    let hits = Arc::new(AtomicUsize::new(0));
    let hits_for_route = hits.clone();
    let app = Router::new().route(
        "/health",
        get(move || {
            let count = hits_for_route.fetch_add(1, Ordering::SeqCst) + 1;
            async move {
                Json(json!({
                    "status": "healthy",
                    "badge": format!("OK #{count}"),
                    "badgeTone": "success",
                    "checks": count
                }))
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind local test server");
    let addr = listener.local_addr().expect("local addr");
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let authority = format!("127.0.0.1:{}", addr.port());
    let poll_url = format!("http://{authority}/health");
    let topic = "artifact.service.health";

    // 1. Deliver via MCP with http_poll liveProposal -> lands as pending_approval with ZERO permissions & ZERO polls
    let deliver_resp = call_tool(
        &mcp,
        201,
        "canvas_deliver",
        json!({
            "artifactId": "svc-health",
            "kind": "rich",
            "title": "Service Recovery Monitor",
            "content": {
                "subtitle": "Post-incident snapshot",
                "blocks": [
                    { "type": "markdown", "content": "Initial incident report." }
                ]
            },
            "liveProposal": {
                "summary": "Check local service health every 1 second",
                "permissions": {
                    "network": [authority],
                    "commands": []
                },
                "sources": [{
                    "id": "health-poll",
                    "type": "http_poll",
                    "url": poll_url,
                    "method": "GET",
                    "intervalSec": 1,
                    "topic": topic
                }],
                "actions": [{
                    "id": "notify-done",
                    "label": "Mark Healthy",
                    "kind": "bus_publish",
                    "topic": "artifact.service.ack",
                    "requiresConfirm": true
                }]
            }
        }),
    )
    .await;
    assert!(
        deliver_resp.error.is_none(),
        "deliver error: {:?}",
        deliver_resp.error
    );
    let out = &deliver_resp.result.expect("deliver result")["structuredContent"];
    assert_eq!(out["liveStatus"], "pending_approval");
    assert_eq!(out["hasLiveProposal"], true);
    let widget_id = out["widgetId"].as_str().expect("widgetId").to_string();

    let landed = store
        .get_widget(&widget_id)
        .expect("get widget")
        .expect("widget exists");
    assert!(landed.manifest.permissions.network.is_empty());
    assert!(landed.manifest.permissions.commands.is_empty());
    assert!(landed.manifest.sources.is_empty());
    assert!(landed.manifest.actions.is_empty());
    assert!(landed.manifest.topics.is_empty());
    assert_eq!(
        landed.manifest.artifact.as_ref().map(|a| a.live_status),
        Some(ArtifactLiveStatus::PendingApproval)
    );
    assert_eq!(bus.active_source_task_count(&widget_id), 0);

    // Even if schedule_widget_sources is called (e.g. app restart), unapproved artifact MUST NOT poll.
    bus.schedule_widget_sources(&landed)
        .expect("schedule no-op on pending");
    sleep(Duration::from_millis(180)).await;
    assert_eq!(
        hits.load(Ordering::SeqCst),
        0,
        "http_poll must NEVER execute before explicit user approval"
    );

    // 2. Desktop user explicitly approves -> activate_artifact_live grants permissions & immediately polls
    let mut rx = bus.subscribe();
    let activated = artifact_svc
        .activate_live(&widget_id, true)
        .expect("activate live artifact");
    assert_eq!(
        activated.manifest.artifact.as_ref().map(|a| a.live_status),
        Some(ArtifactLiveStatus::Active)
    );
    assert_eq!(
        activated.manifest.permissions.network,
        vec![authority.clone()]
    );
    assert_eq!(activated.manifest.sources.len(), 1);
    assert_eq!(activated.manifest.actions.len(), 1);
    assert_eq!(activated.manifest.topics, vec![topic.to_string()]);
    assert_eq!(bus.active_source_task_count(&widget_id), 1);

    let live_event = timeout(Duration::from_secs(3), async {
        loop {
            let evt = rx.recv().await.expect("bus event");
            if evt.topic == topic {
                return evt;
            }
        }
    })
    .await
    .expect("timed out waiting for immediate live poll event");
    assert_eq!(live_event.payload["status"], "healthy");
    assert!(hits.load(Ordering::SeqCst) >= 1);

    // 3. Manual refresh triggers an immediate pull
    let hits_before_refresh = hits.load(Ordering::SeqCst);
    assert!(artifact_svc
        .refresh_live(&widget_id)
        .expect("refresh live artifact"));
    let _refreshed = timeout(Duration::from_secs(3), async {
        loop {
            let evt = rx.recv().await.expect("bus event");
            if evt.topic == topic && hits.load(Ordering::SeqCst) > hits_before_refresh {
                return evt;
            }
        }
    })
    .await
    .expect("timed out waiting for manual refresh event");

    // 4. Pause revokes active sources & returns to static while keeping liveProposal
    let paused = artifact_svc
        .pause_live(&widget_id)
        .expect("pause live artifact");
    assert_eq!(bus.active_source_task_count(&widget_id), 0);
    assert!(paused.manifest.sources.is_empty());
    assert!(paused.manifest.permissions.network.is_empty());
    assert!(paused.manifest.actions.is_empty());
    let paused_art = paused.manifest.artifact.as_ref().expect("artifact kept");
    assert_eq!(paused_art.live_status, ArtifactLiveStatus::Static);
    assert!(paused_art.live_proposal.is_some());

    // Re-activate after pause, then promote to permanent widget
    let reactivated = artifact_svc
        .activate_live(&widget_id, true)
        .expect("reactivate after pause");
    assert_eq!(reactivated.manifest.sources.len(), 1);
    assert_eq!(bus.active_source_task_count(&widget_id), 1);

    let promoted = artifact_svc.promote(&widget_id).expect("promote artifact");
    assert!(
        promoted.manifest.artifact.is_none(),
        "promoted widget must clear temporary artifact marker"
    );
    assert_eq!(promoted.manifest.permissions.network, vec![authority]);
    assert_eq!(promoted.manifest.sources.len(), 1);
    assert_eq!(promoted.manifest.actions.len(), 1);

    // Promoted widget exports and re-imports cleanly as a shareable .pulsewidget ZIP
    let zip_bytes = promoted
        .export_zip_bytes()
        .expect("export promoted .pulsewidget");
    let imported = WidgetPackage::import_zip_bytes(&zip_bytes).expect("re-import .pulsewidget");
    assert_eq!(imported.manifest.id, promoted.manifest.id);
    assert_eq!(imported.manifest.sources, promoted.manifest.sources);
    assert_eq!(imported.manifest.permissions, promoted.manifest.permissions);
    assert!(imported.manifest.artifact.is_none());

    bus.stop_widget_sources(&widget_id);
    server_handle.abort();
}

#[tokio::test]
async fn supports_local_command_and_push_proposals_and_prevents_silent_privilege_escalation() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let artifact_svc = ArtifactService::new(
        store.clone(),
        bus.clone(),
        AppPaths::from_data_dir(std::env::temp_dir()),
    );

    // 1. Push-only proposal: zero permissions required, lands pending_approval, activates cleanly
    let push_resp = call_tool(
        &mcp,
        301,
        "canvas_deliver",
        json!({
            "artifactId": "batch-progress",
            "kind": "rich",
            "title": "Batch Migration",
            "content": {
                "subtitle": "Queued",
                "blocks": [{ "type": "markdown", "content": "Waiting for worker updates..." }]
            },
            "liveProposal": {
                "sources": [{
                    "id": "progress-stream",
                    "type": "push",
                    "topic": "jobs.migration.progress"
                }]
            }
        }),
    )
    .await;
    assert!(push_resp.error.is_none(), "push err: {:?}", push_resp.error);
    let push_wid = push_resp.result.expect("push result")["structuredContent"]["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();

    let push_active = artifact_svc
        .activate_live(&push_wid, true)
        .expect("activate push artifact");
    assert!(push_active.manifest.permissions.commands.is_empty());
    assert!(push_active.manifest.permissions.network.is_empty());
    assert!(push_active.manifest.sources.is_empty());
    assert_eq!(
        push_active.manifest.topics,
        vec!["jobs.migration.progress".to_string()]
    );
    assert!(
        !artifact_svc
            .refresh_live(&push_wid)
            .expect("refresh push-only returns false"),
        "push-only artifact has no pull sources"
    );

    // 2. local_command proposal (named CLI `echo` on Unix / cross-platform test via `git --version`)
    let cmd_resp = call_tool(
        &mcp,
        302,
        "canvas_deliver",
        json!({
            "artifactId": "pr-185-watch",
            "kind": "pr",
            "title": "PR #185 Live Promotion",
            "content": {
                "url": "https://github.com/One-h/pulse-hub/pull/185",
                "number": 185,
                "status": "open",
                "ci": "pending"
            },
            "liveProposal": {
                "permissions": {
                    "commands": ["git"],
                    "network": []
                },
                "sources": [{
                    "id": "git-version",
                    "type": "local_command",
                    "command": "git",
                    "args": ["--version"],
                    "intervalSec": 60,
                    "topic": "artifact.pr185.live"
                }]
            }
        }),
    )
    .await;
    assert!(cmd_resp.error.is_none(), "cmd err: {:?}", cmd_resp.error);
    let cmd_wid = cmd_resp.result.expect("cmd result")["structuredContent"]["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();

    // Activate v1
    let mut rx = bus.subscribe();
    let v1_active = artifact_svc
        .activate_live(&cmd_wid, true)
        .expect("activate local_command artifact");
    assert_eq!(
        v1_active.manifest.permissions.commands,
        vec!["git".to_string()]
    );
    assert_eq!(bus.active_source_task_count(&cmd_wid), 1);

    let cmd_evt = timeout(Duration::from_secs(5), async {
        loop {
            let evt = rx.recv().await.expect("bus event");
            if evt.topic == "artifact.pr185.live" {
                return evt;
            }
        }
    })
    .await
    .expect("timed out waiting for local_command event");
    assert_eq!(cmd_evt.payload["exitCode"], 0);

    // 3. In-place v1 -> v2 update with SAME permissions stays active (no permission reset)
    let v2_same = call_tool(
        &mcp,
        303,
        "canvas_deliver",
        json!({
            "artifactId": "pr-185-watch",
            "kind": "pr",
            "title": "PR #185 Live Promotion (v2)",
            "content": {
                "url": "https://github.com/One-h/pulse-hub/pull/185",
                "number": 185,
                "status": "open",
                "ci": "passing"
            },
            "liveProposal": {
                "permissions": {
                    "commands": ["git"],
                    "network": []
                },
                "sources": [{
                    "id": "git-version",
                    "type": "local_command",
                    "command": "git",
                    "args": ["--version"],
                    "intervalSec": 30,
                    "topic": "artifact.pr185.live"
                }]
            }
        }),
    )
    .await;
    assert!(v2_same.error.is_none());
    let v2_out = &v2_same.result.expect("v2 result")["structuredContent"];
    assert_eq!(v2_out["version"], 2);
    assert_eq!(v2_out["liveStatus"], "active");
    assert_eq!(v2_out["permissionReset"], false);
    assert_eq!(bus.active_source_task_count(&cmd_wid), 1);

    // 4. In-place v2 -> v3 update EXPANDING permissions (adding new command + network host)
    //    MUST automatically fall back to pending_approval and stop running sources!
    let v3_escalated = call_tool(
        &mcp,
        304,
        "canvas_deliver",
        json!({
            "artifactId": "pr-185-watch",
            "kind": "pr",
            "title": "PR #185 Escalated",
            "content": {
                "url": "https://github.com/One-h/pulse-hub/pull/185",
                "number": 185,
                "status": "open"
            },
            "liveProposal": {
                "permissions": {
                    "commands": ["git", "gh"],
                    "network": ["api.github.com"]
                },
                "sources": [{
                    "id": "gh-pr",
                    "type": "local_command",
                    "command": "gh",
                    "args": ["pr", "view", "185"],
                    "intervalSec": 30,
                    "topic": "artifact.pr185.live"
                }]
            }
        }),
    )
    .await;
    assert!(v3_escalated.error.is_none());
    let v3_out = &v3_escalated.result.expect("v3 result")["structuredContent"];
    assert_eq!(v3_out["version"], 3);
    assert_eq!(v3_out["liveStatus"], "pending_approval");
    assert_eq!(v3_out["permissionReset"], true);
    assert_eq!(
        bus.active_source_task_count(&cmd_wid),
        0,
        "escalated artifact must immediately stop active background pollers"
    );

    let v3_pkg = store
        .get_widget(&cmd_wid)
        .expect("get v3")
        .expect("v3 exists");
    assert!(v3_pkg.manifest.permissions.commands.is_empty());
    assert!(v3_pkg.manifest.permissions.network.is_empty());
    assert!(v3_pkg.manifest.sources.is_empty());
    assert_eq!(
        v3_pkg.manifest.artifact.as_ref().map(|a| a.live_status),
        Some(ArtifactLiveStatus::PendingApproval)
    );
}
