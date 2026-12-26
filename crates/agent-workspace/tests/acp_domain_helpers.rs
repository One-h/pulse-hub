mod common;

use agent_workspace::{
    derive_default_acp_title, extract_cwd_basename, record_recent_cwd_list, remove_recent_cwd_list,
    strip_injected_acp_prompt_context, summarize_acp_preview, SearchService,
};
use common::{in_memory_bus, test_services_with_options, TestServicesOptions};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::CanvasLayoutItem;
use hub_contracts::graph::{GraphNodeStatus, GraphOp, DEFAULT_GRAPH_BRANCH_ID};
use hub_contracts::search::{WorkspaceSearchHitKind, WorkspaceSearchQuery};
use serde_json::json;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

#[test]
fn extracts_cwd_basename_and_derives_title_across_platforms() {
    assert_eq!(
        extract_cwd_basename("/Users/hongan/Documents/super/runtimes/pulse-hub/"),
        "pulse-hub"
    );
    assert_eq!(extract_cwd_basename(r"C:\workspace\my-app\"), "my-app");
    assert_eq!(
        derive_default_acp_title("claude", "/tmp/pulse-hub"),
        "Claude Code · pulse-hub"
    );
    assert_eq!(
        derive_default_acp_title("opencode", r"D:\dev\api"),
        "OpenCode · api"
    );
}

#[test]
fn dedups_recent_cwds_and_persists_via_acp_session_service() {
    let mut list = vec![];
    list = record_recent_cwd_list(list, "/tmp/alpha/", 3);
    list = record_recent_cwd_list(list, "/tmp/beta", 3);
    list = record_recent_cwd_list(list, "/tmp/gamma", 3);
    assert_eq!(list, vec!["/tmp/gamma", "/tmp/beta", "/tmp/alpha"]);

    list = record_recent_cwd_list(list, "/tmp/alpha", 3);
    assert_eq!(list, vec!["/tmp/alpha", "/tmp/gamma", "/tmp/beta"]);

    list = record_recent_cwd_list(list, "/tmp/delta", 3);
    assert_eq!(list, vec!["/tmp/delta", "/tmp/alpha", "/tmp/gamma"]);

    list = remove_recent_cwd_list(list, "/tmp/alpha/");
    assert_eq!(list, vec!["/tmp/delta", "/tmp/gamma"]);

    let (store, bus) = in_memory_bus();
    let services = test_services_with_options(
        &store,
        &bus,
        TestServicesOptions::for_export_dir(&std::env::temp_dir(), "test"),
    );
    let svc = &services.acp_session;
    assert!(svc.list_recent_cwds().unwrap().is_empty());
    assert_eq!(
        svc.record_recent_cwd("/tmp/repo-a/").unwrap(),
        vec!["/tmp/repo-a"]
    );
    assert_eq!(
        svc.record_recent_cwd("/tmp/repo-b").unwrap(),
        vec!["/tmp/repo-b", "/tmp/repo-a"]
    );
    assert_eq!(
        svc.record_recent_cwd("/tmp/repo-a").unwrap(),
        vec!["/tmp/repo-a", "/tmp/repo-b"]
    );
    assert_eq!(
        svc.remove_recent_cwd("/tmp/repo-b/").unwrap(),
        vec!["/tmp/repo-a"]
    );
}

#[test]
fn strips_injected_context_and_summarizes_previews_safely() {
    let wrapped = "[Pulse Hub ACP Session Context]\n- activeCanvasId: focus\n- sessionId: acp-1\n\nUser request:   检查 PR 状态  ";
    assert_eq!(strip_injected_acp_prompt_context(wrapped), "检查 PR 状态");
    let with_system = "[Pulse Hub Context]\ncanvasId: c1 | activeCanvasId: c1 | sessionId: acp-2\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\n[System Prompt]\nAlways check tests first.\n\nUser request: Run CI check";
    assert_eq!(
        strip_injected_acp_prompt_context(with_system),
        "Run CI check"
    );
    let with_resumed = "[Pulse Hub Context]\ncanvasId: c1 | activeCanvasId: c1 | sessionId: acp-2\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\n[System Prompt]\nAlways check tests first.\n\n[Resumed session context from earlier messages]\nUser: hi\n\n[Current user request]\nCheck logs again";
    assert_eq!(
        strip_injected_acp_prompt_context(with_resumed),
        "Check logs again"
    );
    let system_only = "[System Prompt]\nBe concise.\n\nUser request: Summarize diff";
    assert_eq!(
        strip_injected_acp_prompt_context(system_only),
        "Summarize diff"
    );
    assert_eq!(strip_injected_acp_prompt_context("普通问题"), "普通问题");
    assert_eq!(
        summarize_acp_preview("   hello \n\t world  ", 32).as_deref(),
        Some("hello world")
    );
    assert_eq!(
        summarize_acp_preview("你好世界和平", 4).as_deref(),
        Some("你好世…")
    );
    assert_eq!(summarize_acp_preview("   \n ", 10), None);
}

#[test]
fn search_service_dynamically_projects_unprojected_graph_ops() {
    let (store, bus) = in_memory_bus();
    let widget_id = "com.pulsehub.artifact.graph-ops-only";
    let pkg = WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: widget_id.into(),
            name: "Ops Only Graph".into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 420, h: 280 },
            topics: vec![],
            sources: vec![],
            resolvers: vec![],
            permissions: WidgetPermissions::default(),
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: Some(WidgetArtifactMeta {
                artifact_id: "graph-ops-only".into(),
                kind: WidgetArtifactKind::Graph,
                version: 1,
                source_session_id: None,
                source_url: None,
                source_path: None,
                source_mtime_ms: None,
                source_hash: None,
                source_managed: None,
                live_status: ArtifactLiveStatus::Static,
                live_proposal: None,
                archived_at: None,
                archived_from_canvas_id: None,
                schedule_id: None,
                series_key: None,
            }),
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    };
    store.upsert_widget(&pkg, 1000).expect("upsert graph");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "default".into(),
            widget_id: widget_id.into(),
            x: 80.0,
            y: 120.0,
            w: 420,
            h: 280,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("layout");
    store
        .ensure_graph_branch(
            "graph-ops-only",
            DEFAULT_GRAPH_BRANCH_ID,
            "main",
            None,
            1000,
        )
        .expect("branch");
    store
        .append_graph_ops(
            "graph-ops-only",
            DEFAULT_GRAPH_BRANCH_ID,
            None,
            None,
            None,
            &[GraphOp::AddNode {
                id: "n-1".into(),
                title: "Dynamic Graph Node".into(),
                summary: Some("unique_dynamic_graph_projection_needle".into()),
                status: GraphNodeStatus::Verified,
                group_id: None,
                evidence: None,
                file_ref: None,
                url: None,
                session_id: None,
                tags: vec![],
                blocks: vec![],
            }],
            1001,
        )
        .expect("append ops");

    let search = SearchService::new(store, bus);
    let hits = search
        .search_workspace_content(&WorkspaceSearchQuery {
            query: "unique_dynamic_graph_projection_needle".into(),
            canvas_id: None,
            limit: None,
        })
        .expect("search");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].kind, WorkspaceSearchHitKind::Artifact);
    assert_eq!(hits[0].target_id, widget_id);
    assert_eq!(hits[0].artifact_kind, Some(WidgetArtifactKind::Graph));
}
