mod common;

use agent_workspace::{
    load_graph_snapshot_via_ops, ArtifactService, JsonRpcRequest, JsonRpcResponse, McpServer,
};
use axum::{routing::get, Json, Router};
use common::test_mcp_server_with_store;
use hub_app::canvas_geometry::compute_restore_artifact_layout;
use hub_app::AppPaths;
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::artifact::ArtifactLiveStatus;
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::time::{sleep, Duration};

fn make_session_record(
    session_id: &str,
    canvas_id: &str,
    title: &str,
    status: AcpSessionStatus,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: title.to_string(),
        engine: "claude".to_string(),
        command: None,
        args: vec![],
        cwd: "/tmp".to_string(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 60.0,
        y: 80.0,
        w: 380,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
        status,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: true,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1_000,
        updated_at: 1_000,
    }
}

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

fn parse_tool_json(resp: JsonRpcResponse) -> Value {
    assert!(
        resp.error.is_none(),
        "unexpected RPC error: {:?}",
        resp.error
    );
    let result = resp.result.expect("missing RPC result");
    let text = result["content"][0]["text"]
        .as_str()
        .expect("missing content[0].text");
    serde_json::from_str(text).expect("tool text must be JSON")
}

fn drain_topics(
    rx: &mut tokio::sync::broadcast::Receiver<hub_contracts::bus::BusEvent>,
) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    while let Ok(evt) = rx.try_recv() {
        out.push((evt.topic, evt.payload));
    }
    out
}

#[tokio::test]
async fn mcp_tools_list_exposes_cascade_artifacts_schemas_and_rejects_archive_delete() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    let list_resp = mcp
        .handle_rpc(JsonRpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "tools/list".into(),
            params: json!({}),
        })
        .await;
    assert!(list_resp.error.is_none());
    let tools = list_resp.result.expect("tools/list")["tools"]
        .as_array()
        .expect("tools array")
        .clone();
    let by_name: std::collections::HashMap<&str, &Value> = tools
        .iter()
        .filter_map(|t| Some((t.get("name")?.as_str()?, t)))
        .collect();

    let archive_enum = by_name["acp_archive"]["inputSchema"]["properties"]["cascadeArtifacts"]
        ["enum"]
        .as_array()
        .expect("acp_archive cascadeArtifacts enum");
    assert_eq!(archive_enum, &vec![json!("keep"), json!("archive")]);

    let delete_enum = by_name["acp_delete"]["inputSchema"]["properties"]["cascadeArtifacts"]
        ["enum"]
        .as_array()
        .expect("acp_delete cascadeArtifacts enum");
    assert_eq!(
        delete_enum,
        &vec![json!("keep"), json!("archive"), json!("delete")]
    );

    store
        .upsert_acp_session(&make_session_record(
            "acp-bad-cascade",
            DEFAULT_CANVAS_ID,
            "Bad Cascade Session",
            AcpSessionStatus::Idle,
        ))
        .expect("seed session");

    let bad_resp = call_tool(
        &mcp,
        2,
        "acp_archive",
        json!({
            "sessionId": "acp-bad-cascade",
            "cascadeArtifacts": "delete"
        }),
    )
    .await;
    assert!(
        bad_resp.error.is_some(),
        "acp_archive must reject cascadeArtifacts='delete'"
    );
}

#[tokio::test]
async fn acp_archive_and_delete_default_to_keep_for_backward_compat() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    store
        .upsert_acp_session(&make_session_record(
            "acp-keep-session",
            DEFAULT_CANVAS_ID,
            "Keep Session",
            AcpSessionStatus::Done,
        ))
        .expect("seed session");

    let deliver = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "keep-doc",
            "kind": "markdown",
            "title": "Keep Design Doc",
            "sourceSessionId": "acp-keep-session",
            "content": "# Design\nPreserved after session removal."
        }),
    )
    .await;
    let deliver_json = parse_tool_json(deliver);
    let widget_id = deliver_json["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();

    let archive = call_tool(
        &mcp,
        2,
        "acp_archive",
        json!({ "sessionId": "acp-keep-session" }),
    )
    .await;
    let archive_res = parse_tool_json(archive);
    assert_eq!(archive_res["affectedArtifacts"]["action"], json!("keep"));
    assert_eq!(archive_res["affectedArtifacts"]["count"], json!(0));
    assert_eq!(archive_res["affectedArtifacts"]["widgetIds"], json!([]));

    let pkg = store
        .get_widget(&widget_id)
        .expect("get widget")
        .expect("widget still exists");
    assert!(pkg
        .manifest
        .artifact
        .as_ref()
        .unwrap()
        .archived_at
        .is_none());

    let delete = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({ "sessionId": "acp-keep-session", "confirmed": true }),
    )
    .await;
    let delete_res = parse_tool_json(delete);
    assert_eq!(delete_res["affectedArtifacts"]["action"], json!("keep"));
    assert_eq!(delete_res["affectedArtifacts"]["count"], json!(0));

    let still_there = store
        .get_widget(&widget_id)
        .expect("get widget")
        .expect("artifact still preserved");
    assert!(still_there
        .manifest
        .artifact
        .as_ref()
        .unwrap()
        .archived_at
        .is_none());
}

#[tokio::test]
async fn acp_archive_cascade_archive_preserves_living_graph_history_and_restores_cleanly() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let mut rx = bus.subscribe();

    store
        .upsert_acp_session(&make_session_record(
            "acp-graph-owner",
            DEFAULT_CANVAS_ID,
            "Graph Owner",
            AcpSessionStatus::Done,
        ))
        .expect("seed session");

    let deliver_graph = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "cascade-living-graph",
            "kind": "graph",
            "title": "Cascade Investigation Graph",
            "sourceSessionId": "acp-graph-owner",
            "content": {}
        }),
    )
    .await;
    let graph_widget_id = parse_tool_json(deliver_graph)["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();

    let patch_resp = call_tool(
        &mcp,
        2,
        "canvas_graph_patch",
        json!({
            "artifactId": "cascade-living-graph",
            "sessionId": "acp-graph-owner",
            "note": "Initial research step",
            "ops": [
                { "op": "upsert_group", "id": "g1", "title": "Research" },
                { "op": "add_node", "id": "n1", "title": "Inspect schema", "status": "verified", "groupId": "g1" },
                { "op": "mark_milestone", "title": "Schema verified" }
            ]
        }),
    )
    .await;
    assert!(
        patch_resp.error.is_none(),
        "graph patch error: {:?}",
        patch_resp.error
    );

    let deliver_md = call_tool(
        &mcp,
        3,
        "canvas_deliver",
        json!({
            "artifactId": "cascade-summary-doc",
            "kind": "markdown",
            "title": "Cascade Summary",
            "sourceSessionId": "acp-graph-owner",
            "content": "## Summary\nAll checks done."
        }),
    )
    .await;
    let md_widget_id = parse_tool_json(deliver_md)["widgetId"]
        .as_str()
        .expect("md widgetId")
        .to_string();

    let _ = drain_topics(&mut rx);

    let archive = call_tool(
        &mcp,
        4,
        "acp_archive",
        json!({
            "sessionId": "acp-graph-owner",
            "cascadeArtifacts": "archive"
        }),
    )
    .await;
    let res = parse_tool_json(archive);
    assert_eq!(res["affectedArtifacts"]["action"], json!("archive"));
    assert_eq!(res["affectedArtifacts"]["count"], json!(2));

    let events = drain_topics(&mut rx);
    assert!(
        events.iter().any(|(t, _)| t == "hub.widget.updated"),
        "expected hub.widget.updated broadcast"
    );
    assert!(
        events.iter().any(|(t, _)| t == "hub.layout.updated"),
        "expected hub.layout.updated broadcast"
    );

    // Archived artifacts are excluded from canvas_context summary
    let ctx = call_tool(&mcp, 5, "canvas_context", json!({})).await;
    let ctx_widgets = parse_tool_json(ctx)["widgets"]
        .as_array()
        .expect("widgets array")
        .clone();
    assert!(
        !ctx_widgets.iter().any(
            |w| w["widgetId"] == json!(graph_widget_id) || w["widgetId"] == json!(md_widget_id)
        ),
        "archived artifacts must not appear in canvas_context summary"
    );

    // Archived list returns both sorted descending
    let archived_list = store.list_archived_artifacts().expect("list archived");
    assert_eq!(archived_list.len(), 2);

    // Graph ops and branches remain 100% intact while archived
    let ops_while_archived = store
        .resolve_branch_lineage_ops("cascade-living-graph", "main", None)
        .expect("list graph ops");
    assert_eq!(ops_while_archived.len(), 3);

    // Restore the living graph artifact into a non-overlapping canvas slot
    let archived_graph_pkg = store
        .get_widget(&graph_widget_id)
        .expect("get archived graph")
        .expect("exists");
    let restore_layout =
        compute_restore_artifact_layout(&store, &archived_graph_pkg, Some(DEFAULT_CANVAS_ID))
            .expect("compute restore layout");
    assert!(restore_layout.visible);
    let artifact_service = ArtifactService::new(
        store.clone(),
        bus.clone(),
        AppPaths::from_data_dir(std::env::temp_dir()),
    );
    let (restored_pkg, _restored_layout) = artifact_service
        .restore_artifact_widget_with_layout(&graph_widget_id, restore_layout)
        .expect("restore graph");
    assert!(restored_pkg
        .manifest
        .artifact
        .as_ref()
        .unwrap()
        .archived_at
        .is_none());

    // Graph read projection after restore still contains all 3 steps and milestone
    let graph_read = call_tool(
        &mcp,
        6,
        "canvas_graph_read",
        json!({ "artifactId": "cascade-living-graph", "includeHistory": true }),
    )
    .await;
    let graph_read_res = parse_tool_json(graph_read);
    assert_eq!(
        graph_read_res["ops"].as_array().expect("ops array").len(),
        3
    );
    assert_eq!(
        graph_read_res["projection"]["nodes"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        graph_read_res["projection"]["milestones"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn acp_delete_cascade_delete_stops_live_sources_and_purges_all_records() {
    let (store, mcp, bus) = test_mcp_server_with_store();

    let hits = Arc::new(AtomicUsize::new(0));
    let hits_clone = hits.clone();
    let app = Router::new().route(
        "/status",
        get(move || {
            let hits_inner = hits_clone.clone();
            async move {
                hits_inner.fetch_add(1, Ordering::SeqCst);
                Json(json!({ "badge": "OK", "badgeTone": "success" }))
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    store
        .upsert_acp_session(&make_session_record(
            "acp-live-owner",
            DEFAULT_CANVAS_ID,
            "Live Owner",
            AcpSessionStatus::Done,
        ))
        .expect("seed session");

    let host = format!("127.0.0.1:{}", addr.port());
    let url = format!("http://{host}/status");
    let deliver_live = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "live-status-card",
            "kind": "rich",
            "title": "Live Status",
            "sourceSessionId": "acp-live-owner",
            "content": { "blocks": [{ "type": "markdown", "content": "Waiting" }] },
            "liveProposal": {
                "permissions": { "network": [host], "commands": [] },
                "topics": ["artifact.live.status"],
                "sources": [{
                    "id": "poll-status",
                    "type": "http_poll",
                    "url": url,
                    "intervalSec": 1,
                    "topic": "artifact.live.status"
                }]
            }
        }),
    )
    .await;
    let live_widget_id = parse_tool_json(deliver_live)["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();

    // Activate live source (simulating user desktop approval)
    let artifact_service = ArtifactService::new(
        store.clone(),
        bus.clone(),
        AppPaths::from_data_dir(std::env::temp_dir()),
    );
    let activated = artifact_service
        .activate_live(&live_widget_id, true)
        .expect("activate live");
    assert_eq!(
        activated.manifest.artifact.as_ref().unwrap().live_status,
        ArtifactLiveStatus::Active
    );
    assert_eq!(bus.active_source_task_count(&live_widget_id), 1);

    // Also attach a Living Graph artifact to the same session
    let deliver_graph = call_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "delete-me-graph",
            "kind": "graph",
            "title": "Delete Me Graph",
            "sourceSessionId": "acp-live-owner",
            "content": {}
        }),
    )
    .await;
    let graph_widget_id = parse_tool_json(deliver_graph)["widgetId"]
        .as_str()
        .expect("widgetId")
        .to_string();
    let _ = call_tool(
        &mcp,
        3,
        "canvas_graph_patch",
        json!({
            "artifactId": "delete-me-graph",
            "ops": [{ "op": "add_node", "id": "n1", "title": "Temp", "status": "active" }]
        }),
    )
    .await;

    let mut rx = bus.subscribe();

    let delete_resp = call_tool(
        &mcp,
        4,
        "acp_delete",
        json!({
            "sessionId": "acp-live-owner",
            "confirmed": true,
            "cascadeArtifacts": "delete"
        }),
    )
    .await;
    let del_res = parse_tool_json(delete_resp);
    assert_eq!(del_res["affectedArtifacts"]["action"], json!("delete"));
    assert_eq!(del_res["affectedArtifacts"]["count"], json!(2));

    let events = drain_topics(&mut rx);
    assert!(events.iter().any(|(t, _)| t == "hub.widget.deleted"));
    assert!(events.iter().any(|(t, _)| t == "hub.layout.updated"));

    // Verify both widgets, layouts, states, and graph ops/branches are purged
    assert!(store.get_widget(&live_widget_id).unwrap().is_none());
    assert!(store.get_widget(&graph_widget_id).unwrap().is_none());
    assert!(store.get_widget_state(&live_widget_id).unwrap().is_none());
    assert!(store
        .list_layouts_for_widget(&live_widget_id)
        .unwrap()
        .is_empty());
    let snapshot = load_graph_snapshot_via_ops(&store, "delete-me-graph", Some("main")).unwrap();
    assert!(snapshot.branches.is_empty());
    assert!(snapshot.projection.nodes.is_empty());
    assert!(store
        .list_graph_branches("delete-me-graph")
        .unwrap()
        .is_empty());

    // Verify live source scheduler task was stopped immediately on cascade delete
    assert_eq!(
        bus.active_source_task_count(&live_widget_id),
        0,
        "live source task must be cancelled immediately after cascade delete"
    );
    sleep(Duration::from_millis(120)).await;
    let hits_after_delete = hits.load(Ordering::SeqCst);
    sleep(Duration::from_millis(1200)).await;
    assert_eq!(
        hits.load(Ordering::SeqCst),
        hits_after_delete,
        "live http_poll source must stop immediately after cascade delete"
    );

    server_handle.abort();
}

#[tokio::test]
async fn acp_delete_cascade_archive_and_clear_archived_preserves_unrelated_active_cards() {
    let (store, mcp, bus) = test_mcp_server_with_store();

    store
        .upsert_acp_session(&make_session_record(
            "acp-del-archive-owner",
            DEFAULT_CANVAS_ID,
            "Archive On Delete",
            AcpSessionStatus::Done,
        ))
        .expect("seed session");

    let owned = call_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "owned-pr",
            "kind": "pr",
            "title": "Owned PR",
            "sourceSessionId": "acp-del-archive-owner",
            "content": { "url": "https://github.com/One-h/pulse-hub/pull/239", "number": 239 }
        }),
    )
    .await;
    let owned_id = parse_tool_json(owned)["widgetId"]
        .as_str()
        .unwrap()
        .to_string();

    let unrelated = call_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "unrelated-doc",
            "kind": "markdown",
            "title": "Unrelated Doc",
            "content": "Keep me active"
        }),
    )
    .await;
    let unrelated_id = parse_tool_json(unrelated)["widgetId"]
        .as_str()
        .unwrap()
        .to_string();

    let del = call_tool(
        &mcp,
        3,
        "acp_delete",
        json!({
            "sessionId": "acp-del-archive-owner",
            "confirmed": true,
            "cascadeArtifacts": "archive"
        }),
    )
    .await;
    let del_res = parse_tool_json(del);
    assert_eq!(del_res["affectedArtifacts"]["action"], json!("archive"));
    assert_eq!(del_res["affectedArtifacts"]["count"], json!(1));
    assert_eq!(del_res["affectedArtifacts"]["widgetIds"], json!([owned_id]));

    // Clear archived removes only the archived card, leaving unrelated active card untouched
    let artifact_service = ArtifactService::new(
        store.clone(),
        bus,
        AppPaths::from_data_dir(std::env::temp_dir()),
    );
    let cleared = artifact_service
        .clear_archived(true)
        .expect("clear archived");
    assert_eq!(cleared.count, 1);
    assert_eq!(cleared.widget_ids, vec![owned_id.clone()]);
    assert!(store.get_widget(&owned_id).unwrap().is_none());
    assert!(store.get_widget(&unrelated_id).unwrap().is_some());
}
