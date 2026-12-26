mod common;

use common::{in_memory_bus, in_memory_store, sample_widget};
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineMessageKind,
};
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::graph::{GraphNodeStatus, GraphOp, DEFAULT_GRAPH_BRANCH_ID};
use serde_json::json;
use widget_pkg::{DataSourceSpec, IntervalSpec, WidgetArtifactMeta, WidgetPackage};

fn make_artifact_widget(
    widget_id: &str,
    artifact_id: &str,
    kind: WidgetArtifactKind,
) -> WidgetPackage {
    let mut pkg = sample_widget(widget_id, artifact_id);
    pkg.manifest.artifact = Some(WidgetArtifactMeta {
        artifact_id: artifact_id.to_string(),
        kind,
        version: 1,
        source_session_id: Some("acp-worker-1".into()),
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
    });
    pkg
}

fn make_layout(canvas_id: &str, widget_id: &str) -> CanvasLayoutItem {
    CanvasLayoutItem {
        canvas_id: canvas_id.to_string(),
        widget_id: widget_id.to_string(),
        x: 60.0,
        y: 80.0,
        w: 360,
        h: 240,
        visible: true,
        z_index: 1,
        pinned: false,
    }
}

fn make_session(session_id: &str, canvas_id: &str, archived: bool) -> AcpSessionCardRecord {
    AcpSessionCardRecord {
        session_id: session_id.to_string(),
        canvas_id: canvas_id.to_string(),
        title: format!("Session {session_id}"),
        engine: "claude".into(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived,
        x: 60.0,
        y: 80.0,
        w: 360,
        h: 280,
        visible: !archived && session_id != "acp-drawer",
        z_index: 1,
        pinned: false,
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: None,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: None,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: AcpPermissionMode::Ask,
        auto_deliver_artifacts: false,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: archived.then_some(1_500),
        created_at: 1_000,
        updated_at: 1_000,
    }
}

fn make_timeline_entry(id: &str) -> AcpTimelineEntry {
    AcpTimelineEntry {
        id: id.to_string(),
        seq: 1,
        kind: AcpTimelineMessageKind::User,
        text: Some("hello".into()),
        tool_call_id: None,
        title: None,
        status: None,
        tool_kind: None,
        detail: None,
        raw_input: None,
        raw_output: None,
        locations: Vec::new(),
        request_id: None,
        options: Vec::new(),
        decision: None,
        error_summary: None,
        prompt_id: None,
        source: None,
        attachments: Vec::new(),
        ts: 1_000,
    }
}

#[test]
fn delete_canvas_cascades_exclusive_artifacts_and_graph_data_while_protecting_shared_and_regular_widgets(
) {
    let store = in_memory_store();
    store.create_canvas("ops", "Ops").expect("create ops");

    // 1. Canvas-exclusive markdown artifact (only on `ops`)
    let exclusive_md = make_artifact_widget(
        "com.pulsehub.artifact.ops-only-note",
        "ops-only-note",
        WidgetArtifactKind::Markdown,
    );
    store
        .upsert_widget(&exclusive_md, 1_000)
        .expect("upsert exclusive md");
    store
        .save_widget_state(
            &exclusive_md.manifest.id,
            &json!({ "markdown": "only on ops" }),
            1_000,
        )
        .expect("save exclusive md state");
    store
        .save_widget_config(
            &exclusive_md.manifest.id,
            &json!({ "theme": "dark" }),
            1_000,
        )
        .expect("save exclusive md config");
    store
        .set_widget_ai_readable(&exclusive_md.manifest.id, false, 1_000)
        .expect("save exclusive md perm");
    store
        .upsert_layout(&make_layout("ops", &exclusive_md.manifest.id))
        .expect("layout exclusive md");

    // 2. Canvas-exclusive Living Graph artifact whose raw artifact_id differs from sanitized slug
    let exclusive_graph_aid = "Ops Only Graph";
    let exclusive_graph = make_artifact_widget(
        "com.pulsehub.artifact.ops-only-graph",
        exclusive_graph_aid,
        WidgetArtifactKind::Graph,
    );
    store
        .upsert_widget(&exclusive_graph, 1_000)
        .expect("upsert exclusive graph");
    store
        .save_widget_state(
            &exclusive_graph.manifest.id,
            &json!({ "artifactId": exclusive_graph_aid }),
            1_000,
        )
        .expect("save exclusive graph state");
    store
        .save_widget_config(&exclusive_graph.manifest.id, &json!({ "zoom": 1.0 }), 1_000)
        .expect("save exclusive graph config");
    store
        .set_widget_ai_readable(&exclusive_graph.manifest.id, true, 1_000)
        .expect("save exclusive graph perm");
    store
        .upsert_layout(&make_layout("ops", &exclusive_graph.manifest.id))
        .expect("layout exclusive graph");
    store
        .ensure_graph_branch(
            exclusive_graph_aid,
            DEFAULT_GRAPH_BRANCH_ID,
            "main",
            Some("acp-worker-1"),
            1_000,
        )
        .expect("ensure exclusive graph main branch");
    store
        .append_graph_ops(
            exclusive_graph_aid,
            DEFAULT_GRAPH_BRANCH_ID,
            Some("acp-worker-1"),
            Some("Agent"),
            Some("init"),
            &[GraphOp::AddNode {
                id: "n1".into(),
                title: "Step 1".into(),
                summary: None,
                status: GraphNodeStatus::Active,
                group_id: None,
                evidence: None,
                file_ref: None,
                url: None,
                session_id: Some("acp-worker-1".into()),
                tags: Vec::new(),
                blocks: Vec::new(),
            }],
            1_100,
        )
        .expect("append exclusive graph ops");
    store
        .create_graph_fork_branch(
            exclusive_graph_aid,
            DEFAULT_GRAPH_BRANCH_ID,
            1,
            Some("n1"),
            "Alt branch",
            Some("acp-worker-1"),
            1_200,
        )
        .expect("fork exclusive graph branch");

    // 3. Cross-canvas shared Living Graph artifact (mounted on BOTH `ops` and `default`)
    let shared_graph_aid = "shared-graph";
    let shared_graph = make_artifact_widget(
        "com.pulsehub.artifact.shared-graph",
        shared_graph_aid,
        WidgetArtifactKind::Graph,
    );
    store
        .upsert_widget(&shared_graph, 1_000)
        .expect("upsert shared graph");
    store
        .save_widget_state(
            &shared_graph.manifest.id,
            &json!({ "artifactId": shared_graph_aid }),
            1_000,
        )
        .expect("save shared graph state");
    store
        .save_widget_config(&shared_graph.manifest.id, &json!({ "zoom": 1.2 }), 1_000)
        .expect("save shared graph config");
    store
        .set_widget_ai_readable(&shared_graph.manifest.id, false, 1_000)
        .expect("save shared graph perm");
    store
        .upsert_layout(&make_layout("ops", &shared_graph.manifest.id))
        .expect("layout shared graph on ops");
    store
        .upsert_layout(&make_layout(DEFAULT_CANVAS_ID, &shared_graph.manifest.id))
        .expect("layout shared graph on default");
    store
        .ensure_graph_branch(
            shared_graph_aid,
            DEFAULT_GRAPH_BRANCH_ID,
            "main",
            Some("acp-default"),
            1_000,
        )
        .expect("ensure shared graph branch");
    store
        .append_graph_ops(
            shared_graph_aid,
            DEFAULT_GRAPH_BRANCH_ID,
            None,
            Some("Agent"),
            Some("shared"),
            &[GraphOp::AddNode {
                id: "s1".into(),
                title: "Shared Node".into(),
                summary: None,
                status: GraphNodeStatus::Verified,
                group_id: None,
                evidence: None,
                file_ref: None,
                url: None,
                session_id: None,
                tags: Vec::new(),
                blocks: Vec::new(),
            }],
            1_100,
        )
        .expect("append shared graph ops");

    // 4. Regular (non-artifact) widget placed ONLY on `ops` — must NOT be cascade-deleted
    let regular_ops_only = sample_widget("com.example.ops-only-widget", "Regular Ops Widget");
    store
        .upsert_widget(&regular_ops_only, 1_000)
        .expect("upsert regular widget");
    store
        .save_widget_state(
            &regular_ops_only.manifest.id,
            &json!({ "value": 42 }),
            1_000,
        )
        .expect("save regular state");
    store
        .save_widget_config(
            &regular_ops_only.manifest.id,
            &json!({ "unit": "ms" }),
            1_000,
        )
        .expect("save regular config");
    store
        .set_widget_ai_readable(&regular_ops_only.manifest.id, true, 1_000)
        .expect("save regular perm");
    store
        .upsert_layout(&make_layout("ops", &regular_ops_only.manifest.id))
        .expect("layout regular on ops");

    // 5. ACP sessions on `ops` (active, archived, drawer) + `default`
    for sess in [
        make_session("acp-worker-1", "ops", false),
        make_session("acp-worker-2", "ops", true),
        make_session("acp-drawer", "ops", false),
        make_session("acp-default-worker", DEFAULT_CANVAS_ID, false),
    ] {
        let sid = sess.session_id.clone();
        store.upsert_acp_session(&sess).expect("upsert session");
        store
            .upsert_acp_timeline_entry(&sid, &make_timeline_entry(&format!("e-{sid}")))
            .expect("upsert timeline");
    }

    let outcome = store
        .delete_canvas_with_cleanup("ops")
        .expect("delete ops canvas");

    assert!(outcome.deleted);
    assert_eq!(
        outcome.deleted_session_ids,
        vec!["acp-worker-1".to_string(), "acp-worker-2".to_string()]
    );
    assert_eq!(
        outcome.deleted_artifact_widget_ids,
        vec![
            "com.pulsehub.artifact.ops-only-graph".to_string(),
            "com.pulsehub.artifact.ops-only-note".to_string(),
        ]
    );

    // Exclusive markdown artifact fully removed
    assert!(store
        .get_widget(&exclusive_md.manifest.id)
        .expect("query exclusive md")
        .is_none());
    assert!(store
        .get_widget_state(&exclusive_md.manifest.id)
        .expect("state")
        .is_none());
    assert!(store
        .get_widget_config(&exclusive_md.manifest.id)
        .expect("config")
        .is_none());
    assert!(store
        .get_widget_ai_readable(&exclusive_md.manifest.id)
        .expect("perm")
        .is_none());

    // Exclusive Living Graph artifact + graph branches/ops fully removed
    assert!(store
        .get_widget(&exclusive_graph.manifest.id)
        .expect("query exclusive graph")
        .is_none());
    assert!(store
        .get_widget_state(&exclusive_graph.manifest.id)
        .expect("state")
        .is_none());
    assert!(store
        .get_widget_config(&exclusive_graph.manifest.id)
        .expect("config")
        .is_none());
    assert!(store
        .get_widget_ai_readable(&exclusive_graph.manifest.id)
        .expect("perm")
        .is_none());
    assert!(store
        .list_graph_branches(exclusive_graph_aid)
        .expect("list branches")
        .is_empty());
    assert!(store
        .get_graph_branch(exclusive_graph_aid, DEFAULT_GRAPH_BRANCH_ID)
        .expect("get main branch")
        .is_none());
    assert!(store
        .resolve_branch_lineage_ops(exclusive_graph_aid, DEFAULT_GRAPH_BRANCH_ID, None)
        .expect("ops")
        .is_empty());

    // Shared artifact strictly preserved across all tables + default canvas layout
    assert!(store
        .get_widget(&shared_graph.manifest.id)
        .expect("query shared graph")
        .is_some());
    assert!(store
        .get_widget_state(&shared_graph.manifest.id)
        .expect("shared state")
        .is_some());
    assert!(store
        .get_widget_config(&shared_graph.manifest.id)
        .expect("shared config")
        .is_some());
    assert_eq!(
        store
            .get_widget_ai_readable(&shared_graph.manifest.id)
            .expect("shared perm"),
        Some(false)
    );
    assert_eq!(
        store
            .list_graph_branches(shared_graph_aid)
            .expect("shared branches")
            .len(),
        1
    );
    assert_eq!(
        store
            .resolve_branch_lineage_ops(shared_graph_aid, DEFAULT_GRAPH_BRANCH_ID, None)
            .expect("shared ops")
            .len(),
        1
    );
    let default_layouts = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("default layouts");
    assert!(default_layouts
        .iter()
        .any(|l| l.widget_id == shared_graph.manifest.id));

    // Regular widget preserved even though it was only laid out on `ops`
    assert!(store
        .get_widget(&regular_ops_only.manifest.id)
        .expect("query regular")
        .is_some());
    assert!(store
        .get_widget_state(&regular_ops_only.manifest.id)
        .expect("regular state")
        .is_some());
    assert!(store
        .get_widget_config(&regular_ops_only.manifest.id)
        .expect("regular config")
        .is_some());
    assert_eq!(
        store
            .get_widget_ai_readable(&regular_ops_only.manifest.id)
            .expect("regular perm"),
        Some(true)
    );

    // Non-drawer sessions on `ops` deleted; drawer & default canvas session preserved
    assert!(store.get_acp_session("acp-worker-1").expect("s1").is_none());
    assert!(store.get_acp_session("acp-worker-2").expect("s2").is_none());
    assert!(store
        .list_acp_timeline_entries("acp-worker-1")
        .expect("t1")
        .is_empty());
    let drawer = store
        .get_acp_session("acp-drawer")
        .expect("drawer")
        .expect("drawer survives");
    assert_eq!(drawer.canvas_id, DEFAULT_CANVAS_ID);
    assert!(store
        .get_acp_session("acp-default-worker")
        .expect("default worker")
        .is_some());
}

#[tokio::test]
async fn event_bus_delete_canvas_stops_scheduled_sources_only_for_exclusive_artifacts() {
    let (store, bus) = in_memory_bus();
    store.create_canvas("ops", "Ops").expect("create ops");

    let make_live_pkg = |widget_id: &str, artifact_id: Option<&str>| {
        let mut pkg = if let Some(aid) = artifact_id {
            let mut p = make_artifact_widget(widget_id, aid, WidgetArtifactKind::Rich);
            if let Some(ref mut meta) = p.manifest.artifact {
                meta.live_status = ArtifactLiveStatus::Active;
            }
            p
        } else {
            sample_widget(widget_id, widget_id)
        };
        pkg.manifest.topics = vec![format!("test.{widget_id}")];
        pkg.manifest.permissions.network = vec!["127.0.0.1".into()];
        pkg.manifest.sources = vec![DataSourceSpec {
            id: "poll-1".into(),
            source_type: "http_poll".into(),
            url: "http://127.0.0.1:9/health".into(),
            method: "GET".into(),
            interval_sec: IntervalSpec::Seconds(300),
            topic: format!("test.{widget_id}"),
            ..DataSourceSpec::default()
        }];
        pkg
    };

    let exclusive_live = make_live_pkg(
        "com.pulsehub.artifact.live-exclusive",
        Some("live-exclusive"),
    );
    let shared_live = make_live_pkg("com.pulsehub.artifact.live-shared", Some("live-shared"));
    let regular_live = make_live_pkg("com.example.live-regular", None);

    store
        .upsert_layout(&make_layout("ops", &exclusive_live.manifest.id))
        .expect("layout exclusive live");
    store
        .upsert_layout(&make_layout("ops", &shared_live.manifest.id))
        .expect("layout shared live on ops");
    store
        .upsert_layout(&make_layout(DEFAULT_CANVAS_ID, &shared_live.manifest.id))
        .expect("layout shared live on default");
    store
        .upsert_layout(&make_layout("ops", &regular_live.manifest.id))
        .expect("layout regular live on ops");

    for pkg in [&exclusive_live, &shared_live, &regular_live] {
        store.upsert_widget(pkg, 1_000).expect("upsert live pkg");
        bus.schedule_widget_sources(pkg)
            .expect("schedule live sources");
        assert_eq!(
            bus.active_source_task_count(&pkg.manifest.id),
            1,
            "source task should be active for {}",
            pkg.manifest.id
        );
    }

    let outcome = bus.delete_canvas("ops").expect("bus delete canvas");
    assert!(outcome.deleted);
    assert_eq!(
        outcome.deleted_artifact_widget_ids,
        vec!["com.pulsehub.artifact.live-exclusive".to_string()]
    );

    assert_eq!(
        bus.active_source_task_count(&exclusive_live.manifest.id),
        0,
        "cascade-deleted live artifact must have its scheduled sources stopped"
    );
    assert!(store
        .get_widget(&exclusive_live.manifest.id)
        .expect("query exclusive live")
        .is_none());

    assert_eq!(
        bus.active_source_task_count(&shared_live.manifest.id),
        1,
        "shared cross-canvas artifact must keep its scheduled sources running"
    );
    assert!(store
        .get_widget(&shared_live.manifest.id)
        .expect("query shared live")
        .is_some());

    assert_eq!(
        bus.active_source_task_count(&regular_live.manifest.id),
        1,
        "regular widget must keep its scheduled sources running"
    );
    assert!(store
        .get_widget(&regular_live.manifest.id)
        .expect("query regular live")
        .is_some());

    bus.stop_widget_sources(&shared_live.manifest.id);
    bus.stop_widget_sources(&regular_live.manifest.id);
}

#[test]
fn delete_canvas_guards_default_and_nonexistent_canvases() {
    let store = in_memory_store();

    let err = store
        .delete_canvas_with_cleanup(DEFAULT_CANVAS_ID)
        .expect_err("default canvas cannot be deleted");
    assert!(matches!(err, hub_store::StoreError::InvalidCanvas(_)));

    let missing = store
        .delete_canvas_with_cleanup("does-not-exist")
        .expect("nonexistent canvas delete is idempotent");
    assert!(!missing.deleted);
    assert!(missing.deleted_session_ids.is_empty());
    assert!(missing.deleted_artifact_widget_ids.is_empty());
}
