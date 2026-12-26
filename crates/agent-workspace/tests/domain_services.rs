use agent_workspace::{
    AcpSessionPool, AnalyticsService, ArtifactService, GraphPatchInput, GraphService,
    RichPatchInput, RichService, SearchService, WidgetAiActionService,
};
use core_bus::{EventBus, MemorySecretResolver, NetworkProxy};
use hub_app::{AppPaths, ArtifactSourceSync, Origin, UpsertArtifactWidgetInput, WidgetService};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::events::HubWidgetUpdatedPayload;
use hub_contracts::graph::{GraphOp, DEFAULT_GRAPH_BRANCH_ID};
use hub_contracts::search::WorkspaceSearchQuery;
use hub_store::{HubAnalyticsQuery, StateStore};
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::Mutex as AsyncMutex;
use uuid::Uuid;
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn make_temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pulse-hub-proto-svc-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_artifact(artifact_id: &str, kind: WidgetArtifactKind) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: format!("com.pulsehub.artifact.{artifact_id}"),
            name: format!("Artifact {artifact_id}"),
            version: "0.1.0".into(),
            author: "acp:canvas_deliver".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 420, h: 320 },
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
                kind,
                source_session_id: None,
                artifact_id: artifact_id.into(),
                version: 1,
                source_url: None,
                source_path: None,
                source_mtime_ms: None,
                source_hash: None,
                source_managed: None,
                live_proposal: None,
                live_status: ArtifactLiveStatus::Static,
                archived_at: None,
                archived_from_canvas_id: None,
                schedule_id: None,
                series_key: None,
            }),
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[tokio::test]
async fn artifact_graph_rich_search_analytics_and_ai_action_services_work_end_to_end() {
    let root = make_temp_root("all");
    let paths = AppPaths::from_data_dir(&root);
    std::fs::create_dir_all(&paths.widgets_dir).expect("widgets dir");
    std::fs::create_dir_all(&paths.artifacts_dir).expect("artifacts dir");
    std::fs::create_dir_all(&paths.export_dir).expect("export dir");

    let store = StateStore::open_in_memory().expect("open store");
    let proxy = NetworkProxy::new(Arc::new(MemorySecretResolver::default())).expect("proxy");
    let bus = EventBus::new(store.clone(), proxy);
    let acp_pool = Arc::new(AcpSessionPool::new(
        store.clone(),
        bus.clone(),
        String::new(),
        "tok".into(),
    ));
    let widget_svc = Arc::new(WidgetService::new(
        store.clone(),
        bus.clone(),
        paths.clone(),
    ));

    let artifact_svc = ArtifactService::new(store.clone(), bus.clone(), paths.clone());
    let graph_svc = GraphService::new(store.clone(), bus.clone(), acp_pool);
    let rich_svc = RichService::new(store.clone(), bus.clone(), widget_svc.clone());
    let search_svc = SearchService::new(store.clone(), bus.clone());
    let analytics_svc = AnalyticsService::new(store.clone());
    let ai_action_svc = WidgetAiActionService::new(
        store,
        bus.clone(),
        Arc::new(AsyncMutex::new(HashMap::new())),
        String::new(),
        "tok".into(),
    );

    // Rich artifact lifecycle via WidgetService + RichService + ArtifactService
    let rich_pkg = make_artifact("rich-svc-doc", WidgetArtifactKind::Rich);
    widget_svc
        .upsert_artifact_widget(UpsertArtifactWidgetInput {
            package: rich_pkg,
            state: Some(json!({
                "title": "Architecture Summary",
                "blocks": [{ "id": "b1", "type": "markdown", "content": "QuantumSearchToken99" }]
            })),
            rich_step: None,
            layout: None,
            source_sync: ArtifactSourceSync::Unchanged,
            now_ms: None,
            event_payload: HubWidgetUpdatedPayload {
                widget_id: Some("com.pulsehub.artifact.rich-svc-doc".to_string()),
                ..Default::default()
            },
            origin: Origin::McpCanvasDeliver,
        })
        .expect("upsert rich");

    let patch_out = rich_svc
        .patch(RichPatchInput {
            raw_artifact_id: "rich-svc-doc".into(),
            caller_is_observer: false,
            caller_session_id: None,
            title: Some("Updated Summary".into()),
            subtitle: None,
            badge: None,
            badge_tone: None,
            footer: None,
            note: Some("step 1".into()),
            surface: None,
            ink_style: None,
            raw_ops: vec![],
            origin: Origin::McpCanvasRichPatch,
        })
        .expect("rich patch");
    assert_eq!(patch_out.title, "Updated Summary");
    assert_eq!(
        rich_svc
            .history_meta("rich-svc-doc")
            .expect("rich meta")
            .total_steps,
        1
    );

    let search_hits = search_svc
        .search_workspace_content(&WorkspaceSearchQuery {
            query: "QuantumSearchToken99".into(),
            canvas_id: None,
            limit: Some(10),
        })
        .expect("search");
    assert_eq!(search_hits.len(), 1);

    let archived = artifact_svc
        .archive("com.pulsehub.artifact.rich-svc-doc")
        .expect("archive");
    assert!(archived
        .manifest
        .artifact
        .as_ref()
        .is_some_and(|a| a.archived_at.is_some()));
    assert_eq!(
        artifact_svc.list_archived().expect("list archived").len(),
        1
    );
    let restored = artifact_svc
        .restore("com.pulsehub.artifact.rich-svc-doc", None)
        .expect("restore");
    assert!(restored
        .package
        .manifest
        .artifact
        .as_ref()
        .is_some_and(|a| a.archived_at.is_none()));

    // Graph service initialize + patch + read
    let graph_pkg = make_artifact("graph-svc-doc", WidgetArtifactKind::Graph);
    let (graph_state, _) = graph_svc
        .initialize_delivered_graph(
            "graph-svc-doc",
            None,
            None,
            &[],
            None,
            "Graph Doc",
            None,
            None,
            EventBus::now_ms(),
        )
        .expect("init graph");
    widget_svc
        .upsert_artifact_widget(UpsertArtifactWidgetInput {
            package: graph_pkg,
            state: Some(graph_state),
            rich_step: None,
            layout: None,
            source_sync: ArtifactSourceSync::Unchanged,
            now_ms: None,
            event_payload: HubWidgetUpdatedPayload {
                widget_id: Some("com.pulsehub.artifact.graph-svc-doc".to_string()),
                ..Default::default()
            },
            origin: Origin::McpCanvasDeliver,
        })
        .expect("upsert graph");
    let graph_patch = graph_svc
        .patch(GraphPatchInput {
            raw_artifact_id: "graph-svc-doc".into(),
            branch_id: DEFAULT_GRAPH_BRANCH_ID.into(),
            caller_is_observer: false,
            caller_session_id: None,
            explicit_session_id: None,
            explicit_actor: Some("tester".into()),
            note: None,
            ops: vec![GraphOp::MarkMilestone {
                title: "M1".into(),
                summary: None,
            }],
            origin: Origin::McpCanvasGraphPatch,
        })
        .expect("graph patch");
    assert_eq!(graph_patch.total_steps, 1);
    assert_eq!(
        graph_svc
            .read_snapshot("graph-svc-doc", None, None)
            .expect("graph read")
            .projection
            .total_steps,
        1
    );

    // Analytics service & AI action cancel
    let summary = analytics_svc
        .query(&HubAnalyticsQuery::default_window(EventBus::now_ms()))
        .expect("analytics query");
    assert_eq!(summary.overview.active_sessions, 0);
    assert!(!ai_action_svc.cancel("non-existent").await);

    let _ = std::fs::remove_dir_all(root);
}
