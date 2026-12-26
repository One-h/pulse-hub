mod common;

use agent_workspace::{
    canonical_observer_board_artifact_id, AcpSessionPool, ArtifactService, ArtifactServiceError,
    DeliverRequest, DeliverService, GraphService, RichPatchRequest,
};
use common::{create_temp_dir, in_memory_bus, make_node_session_spec};
use hub_app::{AppPaths, CanvasService, Origin, SettingsService, WidgetService};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use serde_json::json;
use std::sync::Arc;
use widget_pkg::RendererKind;

fn make_deliver_service() -> (
    hub_store::StateStore,
    core_bus::EventBus,
    Arc<AcpSessionPool>,
    Arc<WidgetService>,
    DeliverService,
    std::path::PathBuf,
) {
    let root = create_temp_dir("pulse-hub-deliver-service");
    let paths = AppPaths::from_data_dir(&root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    std::fs::create_dir_all(&paths.artifacts_dir).expect("artifacts dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export dir");

    let (store, bus) = in_memory_bus();
    let acp_pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok".into(),
    ));
    let artifact_svc = Arc::new(ArtifactService::new(
        store.clone(),
        bus.clone(),
        paths.clone(),
    ));
    let widget_svc = Arc::new(
        WidgetService::new(store.clone(), bus.clone(), paths.clone())
            .with_lifecycle_hook(artifact_svc),
    );
    let canvas_svc = Arc::new(
        CanvasService::new(store.clone(), bus.clone(), paths.clone())
            .with_deletion_hook(acp_pool.clone()),
    );
    let settings_svc = Arc::new(SettingsService::new(store.clone(), bus.clone()));
    let graph_svc = Arc::new(GraphService::new(
        store.clone(),
        bus.clone(),
        acp_pool.clone(),
    ));
    let deliver_svc = DeliverService::new(
        store.clone(),
        widget_svc.clone(),
        canvas_svc,
        settings_svc,
        graph_svc,
        acp_pool.clone(),
    );
    (store, bus, acp_pool, widget_svc, deliver_svc, root)
}

#[tokio::test]
async fn deliver_service_delivers_markdown_html_rich_pr_and_patches_rich() {
    let (store, bus, _acp_pool, _widget_svc, deliver_svc, root) = make_deliver_service();
    let mut rx = bus.subscribe();

    // 1. Markdown
    let md = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "svc-md-doc".into(),
                kind: WidgetArtifactKind::Markdown,
                title: "Service Markdown Doc".into(),
                content: Some(json!("# Hello\n\nBody text")),
                source_session_id: None,
                canvas_id: None,
                summary: Some("Short summary".into()),
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: None,
                h: None,
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("deliver markdown");
    assert_eq!(md.widget_id, "com.pulsehub.artifact.svc-md-doc");
    assert_eq!(md.version, 1);
    assert!(!md.updated);
    assert_eq!(md.live_status, ArtifactLiveStatus::Static);
    assert_eq!(md.canvas_id, DEFAULT_CANVAS_ID);
    assert_eq!(md.source_managed, Some(true));
    let md_state = store
        .get_widget_state(&md.widget_id)
        .expect("state")
        .expect("exists");
    assert_eq!(md_state.state["blocks"][0]["type"], "markdown");
    assert_eq!(md_state.state["subtitle"], "Short summary");

    // 2. HTML
    let html = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "svc-html-proto".into(),
                kind: WidgetArtifactKind::Html,
                title: "Interactive Prototype".into(),
                content: Some(json!(
                    "<!doctype html><html><body><h1>Hi</h1></body></html>"
                )),
                source_session_id: None,
                canvas_id: None,
                summary: None,
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: Some(520),
                h: Some(400),
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("deliver html");
    assert_eq!(html.layout.w, 520);
    assert_eq!(html.layout.h, 400);
    let html_pkg = store
        .get_widget(&html.widget_id)
        .expect("pkg")
        .expect("exists");
    assert_eq!(html_pkg.manifest.renderer, RendererKind::HtmlSandbox);
    assert!(html_pkg
        .view_html
        .as_deref()
        .is_some_and(|h| h.contains("<h1>Hi</h1>")));

    // 3. PR
    let pr = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "svc-pr-402".into(),
                kind: WidgetArtifactKind::Pr,
                title: "Refactor DeliverService".into(),
                content: Some(json!({
                    "url": "https://github.com/One-h/pulse-hub/pull/402",
                    "number": 402,
                    "status": "open",
                    "branch": "refactor/issue-402",
                    "base": "main",
                    "ci": "passing",
                    "filesChanged": 8,
                    "additions": 300,
                    "deletions": 120,
                    "checklist": ["Extract content module", "Slim MCP tools"]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: Some("Extracts DeliverService".into()),
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: None,
                h: None,
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("deliver pr");
    let pr_state = store
        .get_widget_state(&pr.widget_id)
        .expect("pr state")
        .expect("exists");
    assert_eq!(pr_state.state["badge"], "OPEN");
    assert_eq!(
        pr_state.state["subtitle"],
        "#402 · refactor/issue-402 → main"
    );

    // 4. Rich + patch_rich
    let rich = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "svc-rich-brief".into(),
                kind: WidgetArtifactKind::Rich,
                title: "Architecture Brief".into(),
                content: Some(json!({
                    "surface": "whiteboard",
                    "inkStyle": "hand",
                    "blocks": [
                        { "id": "b-kpi", "type": "kpi", "label": "Coverage", "value": "95%" },
                        {
                            "type": "sketch",
                            "layout": "stack",
                            "shapes": [
                                { "id": "n1", "kind": "rect", "text": "MCP" },
                                { "id": "n2", "kind": "rect", "text": "DeliverService" },
                                { "id": "a1", "kind": "arrow", "from": "n1", "to": "n2" }
                            ]
                        }
                    ]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: Some("Initial delivery".into()),
                note: Some("v1 step".into()),
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: None,
                h: None,
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("deliver rich");
    assert_eq!(rich.step_seq, Some(1));
    assert_eq!(rich.sketch_block_ids, vec!["sketch-main"]);

    let patched = deliver_svc
        .patch_rich(
            RichPatchRequest {
                artifact_id: "svc-rich-brief".into(),
                caller_is_observer: false,
                caller_session_id: None,
                title: Some("Architecture Brief v2".into()),
                subtitle: None,
                badge: Some("UPDATED".into()),
                badge_tone: Some("success".into()),
                footer: None,
                note: Some("v2 patch".into()),
                surface: None,
                ink_style: None,
                ops: vec![
                    json!({
                        "op": "update_block",
                        "blockId": "b-kpi",
                        "patch": { "value": "100%" }
                    }),
                    json!({
                        "op": "append_items",
                        "blockId": "sketch-main",
                        "items": [{ "id": "n3", "kind": "ellipse", "text": "WidgetService" }]
                    }),
                ],
            },
            Origin::McpCanvasRichPatch,
        )
        .expect("patch rich");
    assert_eq!(patched.version, 2);
    assert_eq!(patched.step_seq, 2);
    assert_eq!(patched.applied_ops, 2);
    assert_eq!(patched.touched_sketch_ids, vec!["sketch-main"]);

    // Verify Bus events were published
    let mut widget_updated_count = 0usize;
    let mut layout_updated_count = 0usize;
    while let Ok(ev) = rx.try_recv() {
        match ev.topic.as_str() {
            "hub.widget.updated" => widget_updated_count += 1,
            "hub.layout.updated" => layout_updated_count += 1,
            _ => {}
        }
    }
    assert_eq!(widget_updated_count, 5);
    assert!(layout_updated_count >= 4);

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn deliver_service_enforces_observer_single_whiteboard_and_allows_canonical_update() {
    let (_store, _bus, acp_pool, _widget_svc, deliver_svc, root) = make_deliver_service();
    acp_pool
        .register_session(make_node_session_spec(
            "acp-main-402",
            "claude",
            "Main 402",
            root.to_str().expect("root"),
            "",
        ))
        .await;

    let canonical_board = canonical_observer_board_artifact_id("acp-main-402");
    let first = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "ad-hoc-board-name".into(),
                kind: WidgetArtifactKind::Rich,
                title: "Observer Turn 1".into(),
                content: Some(json!({
                    "surface": "whiteboard",
                    "blocks": [
                        { "id": "callout-1", "type": "callout", "title": "Step 1", "detail": "Initial" }
                    ]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: None,
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: None,
                h: None,
                caller_session_id: Some("acp-main-402".into()),
                caller_is_observer: true,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("first observer deliver converges to canonical id");
    assert_eq!(first.artifact_id, canonical_board);
    assert_eq!(first.source_session_id.as_deref(), Some("acp-main-402"));
    assert_eq!(first.version, 1);

    // Second deliver with different ad-hoc artifactId must be rejected with ObserverSingleBoardConflict
    let conflict = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: "different-board-name".into(),
                kind: WidgetArtifactKind::Rich,
                title: "Observer Duplicate".into(),
                content: Some(json!({
                    "blocks": [{ "type": "markdown", "content": "Duplicate" }]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: None,
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: None,
                h: None,
                caller_session_id: Some("acp-main-402".into()),
                caller_is_observer: true,
            },
            Origin::McpCanvasDeliver,
        )
        .expect_err("duplicate observer board must fail");
    assert!(matches!(
        conflict,
        ArtifactServiceError::ObserverSingleBoardConflict { .. }
    ));

    // Updating the canonical observer board directly via DeliverService::deliver succeeds (version 2)
    let updated = deliver_svc
        .deliver(
            DeliverRequest {
                artifact_id: canonical_board.clone(),
                kind: WidgetArtifactKind::Rich,
                title: "Observer Turn 2".into(),
                content: Some(json!({
                    "surface": "whiteboard",
                    "blocks": [
                        { "id": "callout-2", "type": "callout", "title": "Step 2", "detail": "Updated" }
                    ]
                })),
                source_session_id: None,
                canvas_id: None,
                summary: None,
                note: None,
                source_url: None,
                source_path: None,
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                w: None,
                h: None,
                caller_session_id: Some("acp-main-402".into()),
                caller_is_observer: true,
            },
            Origin::McpCanvasDeliver,
        )
        .expect("updating canonical observer board succeeds");
    assert_eq!(updated.artifact_id, canonical_board);
    assert!(updated.updated);
    assert_eq!(updated.version, 2);

    // Patching via DeliverService::patch_rich as observer succeeds (version 3)
    let patched = deliver_svc
        .patch_rich(
            RichPatchRequest {
                artifact_id: canonical_board,
                caller_is_observer: true,
                caller_session_id: Some("acp-main-402".into()),
                title: Some("Observer Turn 3".into()),
                subtitle: None,
                badge: None,
                badge_tone: None,
                footer: None,
                note: None,
                surface: None,
                ink_style: None,
                ops: vec![json!({
                    "op": "append_block",
                    "block": { "id": "callout-3", "type": "callout", "title": "Step 3", "detail": "Patched" }
                })],
            },
            Origin::McpCanvasRichPatch,
        )
        .expect("observer rich patch succeeds");
    assert_eq!(patched.version, 3);
    assert_eq!(patched.block_count, 2);

    let _ = std::fs::remove_dir_all(&root);
}
