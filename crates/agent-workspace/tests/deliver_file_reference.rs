mod common;

use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale,
    build_auto_deliver_artifacts_guidance_with_observer_for_locale, ArtifactService, McpConfig,
    McpServer, MAX_ARTIFACT_SOURCE_BYTES,
};
use common::{
    call_mcp_tool, create_temp_dir, in_memory_bus, structured_content, test_services_with_options,
    TestServicesOptions,
};
use hub_app::AppPaths;
use hub_contracts::artifact::{ArtifactReloadStatus, WidgetArtifactKind};
use hub_contracts::desktop::ResolvedLocale;
use serde_json::json;
use std::path::Path;
use widget_pkg::RendererKind;

fn make_server_with_artifacts_dir() -> (
    hub_store::StateStore,
    McpServer,
    core_bus::EventBus,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    let root = create_temp_dir("deliver-file-ref");
    let export_dir = root.join("exports");
    let artifacts_dir = root.join("artifacts");
    std::fs::create_dir_all(&export_dir).expect("create exports dir");
    std::fs::create_dir_all(&artifacts_dir).expect("create artifacts dir");
    let (store, bus) = in_memory_bus();
    let mut opts = TestServicesOptions::for_export_dir(&export_dir, "tok-file-ref");
    opts.paths.artifacts_dir = artifacts_dir.clone();
    let services = test_services_with_options(&store, &bus, opts);
    let mcp = McpServer::new(
        services,
        bus.clone(),
        McpConfig::new(export_dir, "tok-file-ref"),
    );
    (store, mcp, bus, root, artifacts_dir)
}

#[tokio::test]
async fn canvas_deliver_reads_local_markdown_and_html_by_source_path_without_content() {
    let (store, mcp, _bus, root, _artifacts_dir) = make_server_with_artifacts_dir();
    let work_dir = root.join("workspace");
    std::fs::create_dir_all(&work_dir).expect("create workspace");

    let md_path = work_dir.join("report.md");
    let md_body = "# Quarterly Perf Report\n\n- P95 latency: **18 ms**\n- Idle FPS: `0`";
    std::fs::write(&md_path, md_body).expect("write report.md");

    let md_resp = call_mcp_tool(
        &mcp,
        1,
        "canvas_deliver",
        json!({
            "artifactId": "perf-report",
            "kind": "markdown",
            "title": "Perf Report",
            "sourcePath": md_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(md_resp.error.is_none(), "md err: {:?}", md_resp.error);
    let md_out = structured_content(&md_resp);
    assert_eq!(md_out["ok"], true);
    assert_eq!(md_out["sourcePath"], md_path.to_string_lossy().to_string());
    assert_eq!(md_out["sourceManaged"], false);

    let md_pkg = store
        .get_widget("com.pulsehub.artifact.perf-report")
        .expect("get md pkg")
        .expect("md pkg exists");
    let md_meta = md_pkg.manifest.artifact.expect("md meta");
    assert_eq!(md_meta.kind, WidgetArtifactKind::Markdown);
    assert_eq!(
        md_meta.source_path.as_deref(),
        Some(md_path.to_string_lossy().as_ref())
    );
    assert_eq!(md_meta.source_managed, Some(false));
    assert!(md_meta.source_mtime_ms.is_some());
    assert!(md_meta.source_hash.is_some());

    let md_state = store
        .get_widget_state("com.pulsehub.artifact.perf-report")
        .expect("get md state")
        .expect("md state exists");
    assert_eq!(md_state.state["blocks"][0]["type"], "markdown");
    assert_eq!(md_state.state["blocks"][0]["content"], md_body);
    assert!(
        md_state.state.get("footer").is_none(),
        "raw sourcePath must not leak into SchemaCard footer"
    );

    // HTML file-backed delivery omitting content
    let html_path = work_dir.join("demo.html");
    let html_body =
        "<!doctype html><html><body><h1>Live Prototype</h1><p>File-first</p></body></html>";
    std::fs::write(&html_path, html_body).expect("write demo.html");

    let html_resp = call_mcp_tool(
        &mcp,
        2,
        "canvas_deliver",
        json!({
            "artifactId": "proto-demo",
            "kind": "html",
            "title": "Proto Demo",
            "sourcePath": html_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(html_resp.error.is_none(), "html err: {:?}", html_resp.error);
    let html_out = structured_content(&html_resp);
    assert_eq!(
        html_out["sourcePath"],
        html_path.to_string_lossy().to_string()
    );
    assert_eq!(html_out["sourceManaged"], false);

    let html_pkg = store
        .get_widget("com.pulsehub.artifact.proto-demo")
        .expect("get html pkg")
        .expect("html pkg exists");
    assert_eq!(html_pkg.manifest.renderer, RendererKind::HtmlSandbox);
    assert_eq!(html_pkg.view_html.as_deref(), Some(html_body));

    // External user files remain untouched by Pulse Hub
    assert_eq!(std::fs::read_to_string(&md_path).unwrap(), md_body);
    assert_eq!(std::fs::read_to_string(&html_path).unwrap(), html_body);

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn content_only_delivery_writes_managed_artifact_files_and_updates_in_place() {
    let (store, mcp, _bus, root, artifacts_dir) = make_server_with_artifacts_dir();

    // 1. Markdown content-only -> writes <artifacts_dir>/default/design-notes.md
    let md_resp = call_mcp_tool(
        &mcp,
        10,
        "canvas_deliver",
        json!({
            "artifactId": "design-notes",
            "kind": "markdown",
            "title": "Design Notes",
            "content": "# Design v1\n\nInitial draft."
        }),
    )
    .await;
    assert!(md_resp.error.is_none(), "md err: {:?}", md_resp.error);
    let md_out = structured_content(&md_resp);
    let managed_md_str = md_out["sourcePath"]
        .as_str()
        .expect("managed sourcePath returned")
        .to_string();
    assert_eq!(md_out["sourceManaged"], true);
    let managed_md_path = Path::new(&managed_md_str);
    assert!(
        managed_md_path.starts_with(&artifacts_dir),
        "managed file must live under artifacts_dir: {managed_md_str}"
    );
    assert!(managed_md_path.ends_with("default/design-notes.md"));
    assert_eq!(
        std::fs::read_to_string(managed_md_path).expect("read managed md"),
        "# Design v1\n\nInitial draft."
    );

    // 2. In-place update with new content -> updates the managed file on disk
    let md_v2_resp = call_mcp_tool(
        &mcp,
        11,
        "canvas_deliver",
        json!({
            "artifactId": "design-notes",
            "kind": "markdown",
            "title": "Design Notes",
            "content": "# Design v2\n\nUpdated in place."
        }),
    )
    .await;
    assert!(md_v2_resp.error.is_none());
    let md_v2_out = structured_content(&md_v2_resp);
    assert_eq!(md_v2_out["version"], 2);
    assert_eq!(md_v2_out["sourcePath"], managed_md_str);
    assert_eq!(
        std::fs::read_to_string(managed_md_path).expect("read updated managed md"),
        "# Design v2\n\nUpdated in place."
    );

    // 3. HTML content-only -> writes <artifacts_dir>/default/ui-widget.html
    let html_resp = call_mcp_tool(
        &mcp,
        12,
        "canvas_deliver",
        json!({
            "artifactId": "ui-widget",
            "kind": "html",
            "title": "UI Widget",
            "content": "<!doctype html><html><body><h2>Managed HTML</h2></body></html>"
        }),
    )
    .await;
    assert!(html_resp.error.is_none(), "html err: {:?}", html_resp.error);
    let html_out = structured_content(&html_resp);
    let managed_html_str = html_out["sourcePath"]
        .as_str()
        .expect("managed html sourcePath")
        .to_string();
    assert_eq!(html_out["sourceManaged"], true);
    assert!(Path::new(&managed_html_str).ends_with("default/ui-widget.html"));
    assert_eq!(
        std::fs::read_to_string(&managed_html_str).expect("read managed html"),
        "<!doctype html><html><body><h2>Managed HTML</h2></body></html>"
    );

    let pkg = store
        .get_widget("com.pulsehub.artifact.ui-widget")
        .unwrap()
        .unwrap();
    assert_eq!(pkg.manifest.artifact.unwrap().source_managed, Some(true));

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn rejects_missing_directory_oversized_binary_and_unsafe_source_files() {
    let (store, mcp, _bus, root, _artifacts_dir) = make_server_with_artifacts_dir();
    let test_dir = root.join("bad-inputs");
    std::fs::create_dir_all(&test_dir).expect("create bad-inputs");

    // 1. Non-existent path
    let missing_path = test_dir.join("missing.md");
    let err_missing = call_mcp_tool(
        &mcp,
        20,
        "canvas_deliver",
        json!({
            "artifactId": "bad-missing",
            "kind": "markdown",
            "title": "Missing",
            "sourcePath": missing_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(err_missing.error.is_some());
    assert!(err_missing
        .error
        .unwrap()
        .message
        .to_lowercase()
        .contains("does not exist"));

    // 2. Directory path (even named ending with .md)
    let dir_as_md = test_dir.join("folder.md");
    std::fs::create_dir_all(&dir_as_md).expect("create dir.md");
    let err_dir = call_mcp_tool(
        &mcp,
        21,
        "canvas_deliver",
        json!({
            "artifactId": "bad-dir",
            "kind": "markdown",
            "title": "Dir",
            "sourcePath": dir_as_md.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(err_dir.error.is_some());
    assert!(err_dir
        .error
        .unwrap()
        .message
        .to_lowercase()
        .contains("directory"));

    // 3. Relative path
    let err_rel = call_mcp_tool(
        &mcp,
        22,
        "canvas_deliver",
        json!({
            "artifactId": "bad-rel",
            "kind": "markdown",
            "title": "Rel",
            "sourcePath": "docs/report.md",
        }),
    )
    .await;
    assert!(err_rel.error.is_some());
    assert!(err_rel
        .error
        .unwrap()
        .message
        .to_lowercase()
        .contains("absolute"));

    // 4. Oversized > 2 MB file
    let big_path = test_dir.join("huge.md");
    let big_content = "a".repeat(MAX_ARTIFACT_SOURCE_BYTES + 128);
    std::fs::write(&big_path, big_content).expect("write huge.md");
    let err_big = call_mcp_tool(
        &mcp,
        23,
        "canvas_deliver",
        json!({
            "artifactId": "bad-big",
            "kind": "markdown",
            "title": "Huge",
            "sourcePath": big_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(err_big.error.is_some());
    assert!(err_big.error.unwrap().message.contains("2 MB"));

    // 5. Non-UTF-8 binary file
    let bin_path = test_dir.join("binary.md");
    std::fs::write(&bin_path, [0xffu8, 0xfe, 0x00, 0x80, 0xc3, 0x28]).expect("write binary.md");
    let err_bin = call_mcp_tool(
        &mcp,
        24,
        "canvas_deliver",
        json!({
            "artifactId": "bad-bin",
            "kind": "markdown",
            "title": "Binary",
            "sourcePath": bin_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(err_bin.error.is_some());
    assert!(err_bin.error.unwrap().message.contains("UTF-8"));

    // 6. Disallowed extension (.png for markdown, .md for html)
    let png_path = test_dir.join("image.png");
    std::fs::write(&png_path, "not really png").expect("write image.png");
    let err_ext = call_mcp_tool(
        &mcp,
        25,
        "canvas_deliver",
        json!({
            "artifactId": "bad-ext",
            "kind": "markdown",
            "title": "Bad Ext",
            "sourcePath": png_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(err_ext.error.is_some());
    assert!(err_ext
        .error
        .unwrap()
        .message
        .to_lowercase()
        .contains("extension"));

    // 7. Unsafe HTML file containing __TAURI__ must still be rejected by sandbox validator
    let evil_html_path = test_dir.join("evil.html");
    std::fs::write(
        &evil_html_path,
        "<div>bad</div><script>window.__TAURI__.invoke('boom')</script>",
    )
    .expect("write evil.html");
    let err_evil = call_mcp_tool(
        &mcp,
        26,
        "canvas_deliver",
        json!({
            "artifactId": "evil-from-file",
            "kind": "html",
            "title": "Evil",
            "sourcePath": evil_html_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(err_evil.error.is_some());
    assert!(store
        .get_widget("com.pulsehub.artifact.evil-from-file")
        .unwrap()
        .is_none());

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn reload_syncs_disk_changes_and_degrades_gracefully_when_source_deleted() {
    let (store, mcp, bus, root, _artifacts_dir) = make_server_with_artifacts_dir();
    let artifact_service =
        ArtifactService::new(store.clone(), bus.clone(), AppPaths::from_data_dir(&root));
    let work_dir = root.join("sync");
    std::fs::create_dir_all(&work_dir).expect("create sync dir");
    let mut rx = bus.subscribe();

    let md_path = work_dir.join("plan.md");
    std::fs::write(&md_path, "# Plan v1\n\nInitial step.").expect("write plan v1");

    let deliver = call_mcp_tool(
        &mcp,
        30,
        "canvas_deliver",
        json!({
            "artifactId": "sync-plan",
            "kind": "markdown",
            "title": "Sync Plan",
            "sourcePath": md_path.to_string_lossy().to_string(),
        }),
    )
    .await;
    assert!(deliver.error.is_none());
    let widget_id = "com.pulsehub.artifact.sync-plan";

    // Drain initial events
    while rx.try_recv().is_ok() {}

    // 1. Unchanged reload -> returns Unchanged, keeps v1
    let unchanged = artifact_service
        .reload_from_source(widget_id)
        .expect("reload unchanged");
    assert_eq!(unchanged.status, ArtifactReloadStatus::Unchanged);
    assert_eq!(unchanged.version, 1);

    // 2. Edit file on disk -> reload updates SQLite snapshot, increments version, broadcasts hub.widget.updated
    let updated_md = "# Plan v2\n\nUpdated directly on disk.";
    std::fs::write(&md_path, updated_md).expect("write plan v2");
    let reloaded = artifact_service
        .reload_from_source(widget_id)
        .expect("reload updated");
    assert_eq!(reloaded.status, ArtifactReloadStatus::Updated);
    assert_eq!(reloaded.version, 2);
    let stored_state = store
        .get_widget_state(widget_id)
        .expect("get state")
        .expect("state exists");
    assert_eq!(stored_state.state["blocks"][0]["content"], updated_md);

    let mut saw_reload_event = false;
    while let Ok(evt) = rx.try_recv() {
        if evt.topic == "hub.widget.updated"
            && evt.payload.get("reloadedFromSource") == Some(&json!(true))
            && evt.payload.get("version") == Some(&json!(2))
        {
            saw_reload_event = true;
        }
    }
    assert!(saw_reload_event, "expected hub.widget.updated on reload");

    // 3. Delete source file -> reload returns Missing and preserves cached SQLite snapshot
    std::fs::remove_file(&md_path).expect("remove source file");
    let missing = artifact_service
        .reload_from_source(widget_id)
        .expect("reload missing");
    assert_eq!(missing.status, ArtifactReloadStatus::Missing);
    assert_eq!(missing.version, 2);
    let preserved_state = store
        .get_widget_state(widget_id)
        .expect("get preserved state")
        .expect("preserved state exists");
    assert_eq!(preserved_state.state["blocks"][0]["content"], updated_md);

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn canvas_deliver_schema_budget_and_bilingual_file_first_prompts_pass() {
    let tools = McpServer::tool_definitions();
    let deliver = tools
        .as_array()
        .expect("tools array")
        .iter()
        .find(|t| t.get("name").and_then(|v| v.as_str()) == Some("canvas_deliver"))
        .expect("canvas_deliver tool");
    let deliver_bytes = serde_json::to_string(deliver).unwrap().len();
    assert!(
        deliver_bytes <= 18_500,
        "canvas_deliver schema exceeded 18500 B: {deliver_bytes} B"
    );

    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let main_guidance = build_auto_deliver_artifacts_guidance_for_locale("acp-339", locale);
        assert!(main_guidance.contains("sourcePath"));
        assert!(main_guidance.contains(".md"));
        assert!(main_guidance.contains(".html"));

        let observer_main =
            build_auto_deliver_artifacts_guidance_with_observer_for_locale("acp-339", locale, true);
        assert!(observer_main.contains("sourcePath"));
    }
}
