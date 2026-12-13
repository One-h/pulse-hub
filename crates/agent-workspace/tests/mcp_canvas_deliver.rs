mod common;

use agent_workspace::*;
use common::{test_mcp_server, test_mcp_server_with_store};
use hub_contracts::acp::{AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use serde_json::{json, Value};
use widget_pkg::RendererKind;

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

fn make_acp_card(
    session_id: &str,
    canvas_id: &str,
    title: &str,
    x: f64,
    y: f64,
) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.into(),
        canvas_id: canvas_id.into(),
        title: title.into(),
        engine: "claude".into(),
        command: None,
        args: vec![],
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x,
        y,
        w: 380,
        h: 280,
        visible: true,
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Done,
        last_error: None,
        model_id: None,
        available_models: vec![],
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: vec![],
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: vec![],
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 1000,
        updated_at: 1000,
    }
}

#[tokio::test]
async fn tools_list_exposes_canvas_deliver_and_default_prompt_stays_within_three_lines() {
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
    let tools = resp.result.expect("tools/list result")["tools"]
        .as_array()
        .expect("tools array")
        .clone();

    let deliver = tools
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("canvas_deliver"))
        .expect("canvas_deliver must be listed in tools/list");
    let required = deliver["inputSchema"]["required"]
        .as_array()
        .expect("required fields");
    for field in ["artifactId", "kind", "title"] {
        assert!(required.iter().any(|v| v.as_str() == Some(field)));
    }

    let prompt = build_default_acp_context_prompt("dev-flow", Some("dev-flow"), "acp-123");
    assert!(
        prompt.lines().count() <= 3,
        "prompt exceeded 3 lines:\n{prompt}"
    );
    assert!(prompt.contains("canvas_deliver"));
}

#[tokio::test]
async fn delivers_all_four_kinds_with_strict_validation_context_and_broadcasts() {
    let (store, mcp, bus) = test_mcp_server_with_store();
    let mut rx = bus.subscribe();

    // 1. Markdown artifact
    let md_resp = call_tool(
        &mcp,
        10,
        "canvas_deliver",
        json!({
            "artifactId": "Arch RFC / v1",
            "kind": "markdown",
            "title": "Architecture RFC",
            "summary": "Modular design notes",
            "content": "# Overview\n\n```rust\nfn main() {}\n```\n\nSee [repo](https://github.com/One-h/pulse-hub).",
            "sourceUrl": "https://github.com/One-h/pulse-hub/issues/174",
            "sourcePath": "/tmp/docs/rfc.md"
        }),
    )
    .await;
    assert!(md_resp.error.is_none(), "md err: {:?}", md_resp.error);
    let md_out = &md_resp.result.expect("md result")["structuredContent"];
    assert_eq!(md_out["ok"], true);
    assert_eq!(md_out["widgetId"], "com.pulsehub.artifact.arch-rfc-v1");
    assert_eq!(md_out["version"], 1);
    assert_eq!(md_out["updated"], false);

    let md_pkg = store
        .get_widget("com.pulsehub.artifact.arch-rfc-v1")
        .expect("get md pkg")
        .expect("md pkg exists");
    assert_eq!(md_pkg.manifest.renderer, RendererKind::Schema);
    assert!(md_pkg.manifest.permissions.network.is_empty());
    assert!(md_pkg.manifest.permissions.commands.is_empty());
    assert!(md_pkg
        .logic_js
        .as_deref()
        .is_some_and(|src| src.contains("export function toContext")));
    let md_meta = md_pkg.manifest.artifact.expect("md artifact meta");
    assert_eq!(md_meta.kind, WidgetArtifactKind::Markdown);
    assert_eq!(md_meta.version, 1);

    let md_state = store
        .get_widget_state("com.pulsehub.artifact.arch-rfc-v1")
        .expect("get md state")
        .expect("md state exists");
    assert_eq!(md_state.state["blocks"][0]["type"], "markdown");

    // Verify hub.widget.updated and hub.layout.updated broadcast
    let mut topics = Vec::new();
    while let Ok(evt) = rx.try_recv() {
        topics.push(evt.topic);
    }
    assert!(topics.contains(&"hub.widget.updated".to_string()));
    assert!(topics.contains(&"hub.layout.updated".to_string()));

    // 2. HTML artifact (must run under html-sandbox with zero permissions)
    let html_resp = call_tool(
        &mcp,
        11,
        "canvas_deliver",
        json!({
            "artifactId": "interactive-report",
            "kind": "html",
            "title": "Latency Prototype",
            "summary": "Interactive HTML preview",
            "content": "<!doctype html><html><body><h1>Interactive</h1><button id=\"b\">Click</button><script>document.getElementById('b').onclick = () => document.body.dataset.clicked = '1';</script></body></html>"
        }),
    )
    .await;
    assert!(html_resp.error.is_none(), "html err: {:?}", html_resp.error);
    let html_pkg = store
        .get_widget("com.pulsehub.artifact.interactive-report")
        .expect("get html pkg")
        .expect("html pkg exists");
    assert_eq!(html_pkg.manifest.renderer, RendererKind::HtmlSandbox);
    assert!(html_pkg.manifest.permissions.network.is_empty());
    assert!(html_pkg
        .view_html
        .as_deref()
        .is_some_and(|h| h.contains("Interactive")));

    // 3. PR artifact
    let pr_resp = call_tool(
        &mcp,
        12,
        "canvas_deliver",
        json!({
            "artifactId": "pr-174",
            "kind": "pr",
            "title": "PR #174 Deliverable Cards",
            "content": {
                "number": 174,
                "title": "Support canvas_deliver artifacts",
                "url": "https://github.com/One-h/pulse-hub/pull/174",
                "status": "open",
                "branch": "feat/issue-174-canvas-deliver-artifacts",
                "base": "main",
                "ci": "passed",
                "summary": "Adds `canvas_deliver` MCP primitive and artifact lineage connectors.",
                "filesChanged": 14,
                "additions": 820,
                "deletions": 45,
                "checklist": [
                    { "label": "Schema sync passes", "checked": true },
                    { "label": "Browser E2E passes", "checked": false }
                ]
            }
        }),
    )
    .await;
    assert!(pr_resp.error.is_none(), "pr err: {:?}", pr_resp.error);
    let pr_pkg = store
        .get_widget("com.pulsehub.artifact.pr-174")
        .expect("get pr pkg")
        .expect("pr pkg exists");
    let pr_meta = pr_pkg.manifest.artifact.expect("pr meta");
    assert_eq!(pr_meta.kind, WidgetArtifactKind::Pr);
    assert_eq!(
        pr_meta.source_url.as_deref(),
        Some("https://github.com/One-h/pulse-hub/pull/174")
    );
    let pr_state = store
        .get_widget_state("com.pulsehub.artifact.pr-174")
        .expect("get pr state")
        .expect("pr state exists");
    assert_eq!(pr_state.state["badge"], "OPEN");
    assert_eq!(pr_state.state["badgeTone"], "accent");
    assert!(pr_state.state["blocks"].as_array().unwrap().len() >= 3);

    // 4. Rich SchemaCard artifact
    let rich_resp = call_tool(
        &mcp,
        13,
        "canvas_deliver",
        json!({
            "artifactId": "perf-audit",
            "kind": "rich",
            "title": "Perf Audit",
            "content": {
                "subtitle": "macOS Apple Silicon",
                "badge": "PASS",
                "badgeTone": "success",
                "blocks": [
                    { "type": "kpi", "label": "Idle FPS", "value": 0, "tone": "success" },
                    { "type": "progress", "label": "Memory Budget", "value": 64, "max": 180 }
                ]
            }
        }),
    )
    .await;
    assert!(rich_resp.error.is_none(), "rich err: {:?}", rich_resp.error);
    let rich_pkg = store
        .get_widget("com.pulsehub.artifact.perf-audit")
        .expect("get rich pkg")
        .expect("rich pkg exists");
    assert_eq!(rich_pkg.manifest.renderer, RendererKind::Schema);
    assert_eq!(
        rich_pkg.manifest.artifact.expect("rich meta").kind,
        WidgetArtifactKind::Rich
    );

    // 5. Readable via canvas_context by other agents
    let ctx_resp = call_tool(
        &mcp,
        14,
        "canvas_context",
        json!({ "widgetId": "com.pulsehub.artifact.pr-174" }),
    )
    .await;
    assert!(ctx_resp.error.is_none(), "ctx err: {:?}", ctx_resp.error);
    let ctx_out = &ctx_resp.result.expect("ctx result")["structuredContent"];
    assert_eq!(ctx_out["widgetId"], "com.pulsehub.artifact.pr-174");
    assert_eq!(ctx_out["state"]["pr"]["number"], 174);
}

#[tokio::test]
async fn rejects_unsafe_html_and_forbidden_source_urls() {
    let (mcp, _bus) = test_mcp_server();

    let unsafe_html = call_tool(
        &mcp,
        20,
        "canvas_deliver",
        json!({
            "artifactId": "evil-html",
            "kind": "html",
            "title": "Evil HTML",
            "content": "<div>oops</div><script>window.__TAURI__.invoke('secret')</script>"
        }),
    )
    .await;
    assert!(
        unsafe_html.error.is_some(),
        "unsafe html with __TAURI__ must be rejected"
    );

    let eval_html = call_tool(
        &mcp,
        21,
        "canvas_deliver",
        json!({
            "artifactId": "eval-html",
            "kind": "html",
            "title": "Eval HTML",
            "content": "<script>eval('alert(1)')</script>"
        }),
    )
    .await;
    assert!(eval_html.error.is_some(), "eval() in html must be rejected");

    for bad_url in [
        "javascript:alert(1)",
        "data:text/html,<h1>x</h1>",
        "file:///etc/passwd",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let bad_md = call_tool(
            &mcp,
            22,
            "canvas_deliver",
            json!({
                "artifactId": "bad-url-doc",
                "kind": "markdown",
                "title": "Bad URL",
                "content": "# Hello",
                "sourceUrl": bad_url
            }),
        )
        .await;
        assert!(
            bad_md.error.is_some(),
            "markdown with sourceUrl '{bad_url}' must be rejected"
        );

        let bad_pr = call_tool(
            &mcp,
            23,
            "canvas_deliver",
            json!({
                "artifactId": "bad-url-pr",
                "kind": "pr",
                "title": "Bad PR",
                "content": { "url": bad_url, "number": 1 }
            }),
        )
        .await;
        assert!(
            bad_pr.error.is_some(),
            "pr with url '{bad_url}' must be rejected"
        );
    }
}

#[tokio::test]
async fn places_adjacent_to_source_session_and_preserves_layout_on_versioned_update() {
    let (store, mcp, _bus) = test_mcp_server_with_store();

    // Create a second canvas and an ACP session on it
    store
        .create_canvas("work", "Work Canvas")
        .expect("create canvas");
    let source_card = make_acp_card("acp-worker-1", "work", "Spec Writer", 100.0, 120.0);
    store
        .upsert_acp_session(&source_card)
        .expect("upsert source acp session");

    // First delivery omits canvasId -> inherits source session's canvas "work" and places right of parent
    let first = call_tool(
        &mcp,
        30,
        "canvas_deliver",
        json!({
            "artifactId": "spec-doc",
            "kind": "markdown",
            "title": "Spec Draft",
            "content": "# Draft v1",
            "sourceSessionId": "acp-worker-1",
            "w": 420,
            "h": 300
        }),
    )
    .await;
    assert!(first.error.is_none(), "first err: {:?}", first.error);
    let out1 = &first.result.expect("first result")["structuredContent"];
    assert_eq!(out1["canvasId"], "work");
    assert_eq!(out1["version"], 1);
    assert_eq!(out1["updated"], false);

    let x1 = out1["layout"]["x"].as_f64().expect("x1");
    let y1 = out1["layout"]["y"].as_f64().expect("y1");
    // Parent outer right edge = 100 + 380 + 2 = 482, + 24 gap = 506 -> snapped to >= 520
    assert!(
        x1 >= 482.0 + 24.0,
        "expected artifact to be placed cleanly to the right of source ACP card (x1={x1})"
    );
    assert_eq!(y1, 120.0);

    // Deliver a second sibling artifact from the same source session -> stacks below first without overlap
    let second = call_tool(
        &mcp,
        31,
        "canvas_deliver",
        json!({
            "artifactId": "spec-preview",
            "kind": "html",
            "title": "Spec Preview",
            "content": "<div>Preview</div>",
            "sourceSessionId": "acp-worker-1",
            "w": 420,
            "h": 280
        }),
    )
    .await;
    assert!(second.error.is_none(), "second err: {:?}", second.error);
    let out2 = &second.result.expect("second result")["structuredContent"];
    let x2 = out2["layout"]["x"].as_f64().expect("x2");
    let y2 = out2["layout"]["y"].as_f64().expect("y2");
    assert_eq!(
        x2, x1,
        "sibling artifact should align in parent's right column"
    );
    assert!(
        y2 >= y1 + 300.0 + 30.0 + 26.0 + 2.0 + 24.0,
        "sibling artifact must clear first artifact outer box including source bar (y2={y2})"
    );

    // User drags & resizes the first artifact card on canvas
    let user_layout = hub_contracts::canvas::CanvasLayoutItem {
        canvas_id: "work".into(),
        widget_id: "com.pulsehub.artifact.spec-doc".into(),
        x: 780.0,
        y: 440.0,
        w: 560,
        h: 460,
        visible: true,
        z_index: 9,
        pinned: true,
    };
    store.upsert_layout(&user_layout).expect("save user layout");

    // Re-deliver same artifactId (omitting sourceSessionId) -> in-place update v2, preserves layout & sourceSessionId!
    let update = call_tool(
        &mcp,
        32,
        "canvas_deliver",
        json!({
            "artifactId": "spec-doc",
            "kind": "markdown",
            "title": "Spec Final",
            "content": "# Final v2",
            "canvasId": "work",
            "w": 300,
            "h": 200
        }),
    )
    .await;
    assert!(update.error.is_none(), "update err: {:?}", update.error);
    let out_upd = &update.result.expect("update result")["structuredContent"];
    assert_eq!(out_upd["version"], 2);
    assert_eq!(out_upd["updated"], true);
    assert_eq!(out_upd["layout"]["x"], 780.0);
    assert_eq!(out_upd["layout"]["y"], 440.0);
    assert_eq!(out_upd["layout"]["w"], 560);
    assert_eq!(out_upd["layout"]["h"], 460);
    assert_eq!(out_upd["layout"]["pinned"], true);

    let updated_pkg = store
        .get_widget("com.pulsehub.artifact.spec-doc")
        .expect("get updated pkg")
        .expect("updated pkg exists");
    let updated_meta = updated_pkg.manifest.artifact.expect("updated meta");
    assert_eq!(updated_meta.version, 2);
    assert_eq!(
        updated_meta.source_session_id.as_deref(),
        Some("acp-worker-1")
    );

    // Archiving or deleting the source ACP session keeps the delivered artifact card intact
    let del_acp = call_tool(
        &mcp,
        33,
        "acp_delete",
        json!({ "sessionId": "acp-worker-1", "confirmed": true }),
    )
    .await;
    assert!(del_acp.error.is_none());
    let still_exists = store
        .get_widget("com.pulsehub.artifact.spec-doc")
        .expect("artifact survives source session delete");
    assert!(still_exists.is_some());
    assert_eq!(
        store
            .list_layouts_for_canvas("work")
            .expect("list work layouts")
            .iter()
            .filter(|l| l.widget_id == "com.pulsehub.artifact.spec-doc")
            .count(),
        1
    );

    // Default canvas fallback when neither canvasId nor existing sourceSessionId is present
    let default_resp = call_tool(
        &mcp,
        34,
        "canvas_deliver",
        json!({
            "artifactId": "standalone-note",
            "kind": "markdown",
            "title": "Standalone",
            "content": "Hello"
        }),
    )
    .await;
    assert!(default_resp.error.is_none());
    assert_eq!(
        default_resp.result.expect("default result")["structuredContent"]["canvasId"],
        DEFAULT_CANVAS_ID
    );
}
