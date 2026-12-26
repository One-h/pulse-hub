mod common;

use agent_workspace::{compute_rich_step_diff, ArtifactService};
use common::{in_memory_bus, in_memory_store};
use hub_app::AppPaths;
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::CanvasLayoutItem;
use hub_contracts::rich::{RichStepMeta, MAX_RICH_HISTORY_STEPS};
use hub_store::StateStore;
use serde_json::{json, Value};
use widget_pkg::{
    RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize,
};

fn append_step_via_diff(
    store: &StateStore,
    artifact_id: &str,
    note: Option<&str>,
    next_state: &Value,
    ts: i64,
) -> RichStepMeta {
    let prev = store
        .get_latest_rich_step_state(artifact_id)
        .expect("read latest rich step");
    let diff = compute_rich_step_diff(prev.as_ref(), next_state);
    store
        .append_rich_step(
            artifact_id,
            note,
            &diff.added_block_ids,
            &diff.added_shape_ids,
            next_state,
            ts,
        )
        .expect("append rich step")
}

fn sample_widget(id: &str, name: &str) -> WidgetPackage {
    WidgetPackage {
        manifest: WidgetManifest {
            schema_version: "1.0".into(),
            id: id.into(),
            name: name.into(),
            version: "0.1.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            default_size: WidgetSize { w: 280, h: 160 },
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
            artifact: None,
        },
        logic_js: None,
        view_js: "export function render() { return false; }".into(),
        view_html: None,
    }
}

#[test]
fn rich_history_appends_diffs_restores_up_to_seq_and_prunes_beyond_120_steps() {
    let store = in_memory_store();
    let artifact_id = "rich-store-329";
    let widget_id = format!("com.pulsehub.artifact.{artifact_id}");

    // Step 1: initial rich state with 1 KPI + 1 sketch (2 shapes)
    let state_1 = json!({
        "title": "Architecture",
        "blocks": [
            { "id": "kpi-1", "type": "kpi", "label": "Steps", "value": "1" },
            {
                "id": "sketch-1",
                "type": "sketch",
                "style": "clean",
                "shapes": [
                    { "id": "s-box1", "kind": "rect", "x": 20, "y": 20, "w": 120, "h": 60, "text": "Client" },
                    { "id": "s-box2", "kind": "rect", "x": 200, "y": 20, "w": 120, "h": 60, "text": "API" }
                ]
            }
        ]
    });
    let m1 = append_step_via_diff(
        &store,
        artifact_id,
        Some("Initial client & API"),
        &state_1,
        1_000,
    );
    assert_eq!(m1.seq, 1);
    assert_eq!(m1.note.as_deref(), Some("Initial client & API"));
    assert_eq!(m1.added_block_ids, vec!["kpi-1", "sketch-1"]);
    assert_eq!(m1.added_shape_ids, vec!["s-box1", "s-box2"]);

    // Step 2: add 2 new shapes to sketch-1 while kpi-1 & existing shapes stay unchanged
    let state_2 = json!({
        "title": "Architecture",
        "blocks": [
            { "id": "kpi-1", "type": "kpi", "label": "Steps", "value": "1" },
            {
                "id": "sketch-1",
                "type": "sketch",
                "style": "clean",
                "shapes": [
                    { "id": "s-box1", "kind": "rect", "x": 20, "y": 20, "w": 120, "h": 60, "text": "Client" },
                    { "id": "s-box2", "kind": "rect", "x": 200, "y": 20, "w": 120, "h": 60, "text": "API" },
                    { "id": "s-arrow1", "kind": "arrow", "from": "s-box1", "to": "s-box2" },
                    { "id": "s-db", "kind": "ellipse", "x": 200, "y": 140, "w": 120, "h": 60, "text": "SQLite" }
                ]
            }
        ]
    });
    let m2 = append_step_via_diff(
        &store,
        artifact_id,
        Some("Add arrow and SQLite node"),
        &state_2,
        2_000,
    );
    assert_eq!(m2.seq, 2);
    assert_eq!(m2.added_block_ids, vec!["sketch-1"]);
    assert_eq!(m2.added_shape_ids, vec!["s-arrow1", "s-db"]);

    // Step 3: append a callout block inside a nested row
    let state_3 = json!({
        "title": "Architecture",
        "blocks": [
            { "id": "kpi-1", "type": "kpi", "label": "Steps", "value": "1" },
            {
                "id": "sketch-1",
                "type": "sketch",
                "style": "clean",
                "shapes": [
                    { "id": "s-box1", "kind": "rect", "x": 20, "y": 20, "w": 120, "h": 60, "text": "Client" },
                    { "id": "s-box2", "kind": "rect", "x": 200, "y": 20, "w": 120, "h": 60, "text": "API" },
                    { "id": "s-arrow1", "kind": "arrow", "from": "s-box1", "to": "s-box2" },
                    { "id": "s-db", "kind": "ellipse", "x": 200, "y": 140, "w": 120, "h": 60, "text": "SQLite" }
                ]
            },
            {
                "id": "row-extra",
                "type": "row",
                "children": [
                    { "id": "callout-1", "type": "callout", "tone": "success", "title": "Verified" }
                ]
            }
        ]
    });
    let m3 = append_step_via_diff(&store, artifact_id, None, &state_3, 3_000);
    assert_eq!(m3.seq, 3);
    assert_eq!(m3.note, None);
    assert_eq!(m3.added_block_ids, vec!["row-extra", "callout-1"]);
    assert!(m3.added_shape_ids.is_empty());

    // Metadata query
    let meta = store
        .get_rich_history_meta(artifact_id, &widget_id)
        .expect("history meta");
    assert_eq!(meta.total_steps, 3);
    assert_eq!(meta.min_seq, 1);
    assert_eq!(meta.latest_seq, 3);
    assert_eq!(meta.steps.len(), 3);

    // Exact upToSeq snapshot restoration
    let snap1 = store
        .read_rich_step_snapshot(artifact_id, &widget_id, Some(1))
        .expect("read step 1");
    assert_eq!(snap1.seq, 1);
    assert_eq!(snap1.state, state_1);

    let snap2 = store
        .read_rich_step_snapshot(artifact_id, &widget_id, Some(2))
        .expect("read step 2");
    assert_eq!(snap2.seq, 2);
    assert_eq!(snap2.state, state_2);

    let snap_latest = store
        .read_rich_step_snapshot(artifact_id, &widget_id, None)
        .expect("read latest");
    assert_eq!(snap_latest.seq, 3);
    assert_eq!(snap_latest.state, state_3);

    // Append 130 more steps (total 133); verify safe pruning to MAX_RICH_HISTORY_STEPS (120)
    for idx in 4..=133u64 {
        let s = json!({
            "title": "Architecture",
            "blocks": [
                { "id": "kpi-1", "type": "kpi", "label": "Steps", "value": format!("{idx}") }
            ]
        });
        let step = append_step_via_diff(
            &store,
            artifact_id,
            Some(&format!("Step {idx}")),
            &s,
            idx as i64 * 1000,
        );
        assert_eq!(step.seq, idx);
    }

    let pruned_meta = store
        .get_rich_history_meta(artifact_id, &widget_id)
        .expect("pruned meta");
    assert_eq!(pruned_meta.total_steps, MAX_RICH_HISTORY_STEPS);
    assert_eq!(pruned_meta.min_seq, 14);
    assert_eq!(pruned_meta.latest_seq, 133);

    // Pruned steps < 14 are no longer readable
    assert!(store
        .read_rich_step_snapshot(artifact_id, &widget_id, Some(13))
        .is_err());
    // Step 14 and 133 are still accurately readable
    let snap14 = store
        .read_rich_step_snapshot(artifact_id, &widget_id, Some(14))
        .expect("read step 14");
    assert_eq!(snap14.seq, 14);
    assert_eq!(snap14.note.as_deref(), Some("Step 14"));
}

#[test]
fn rich_history_is_preserved_on_archive_and_removed_on_widget_or_canvas_delete() {
    let (store, bus) = in_memory_bus();
    store.create_canvas("ops", "Ops").expect("create ops");

    let artifact_id = "rich-lifecycle-329";
    let widget_id = format!("com.pulsehub.artifact.{artifact_id}");
    let mut pkg = sample_widget(&widget_id, "Rich Lifecycle");
    pkg.manifest.artifact = Some(WidgetArtifactMeta {
        artifact_id: artifact_id.into(),
        kind: WidgetArtifactKind::Rich,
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
    });
    store.upsert_widget(&pkg, 1_000).expect("upsert widget");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "ops".into(),
            widget_id: widget_id.clone(),
            x: 20.0,
            y: 20.0,
            w: 420,
            h: 320,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("upsert layout");

    let s1 = json!({ "blocks": [{ "id": "k1", "type": "kpi", "label": "A", "value": "1" }] });
    append_step_via_diff(&store, artifact_id, Some("Step 1"), &s1, 1_000);
    let s2 = json!({ "blocks": [{ "id": "k1", "type": "kpi", "label": "A", "value": "2" }] });
    append_step_via_diff(&store, artifact_id, Some("Step 2"), &s2, 2_000);

    // Archive preserves rich step history
    let artifact_service = ArtifactService::new(
        store.clone(),
        bus,
        AppPaths::from_data_dir(std::env::temp_dir()),
    );
    artifact_service
        .archive(&widget_id)
        .expect("archive widget");
    let after_archive = store
        .get_rich_history_meta(artifact_id, &widget_id)
        .expect("meta after archive");
    assert_eq!(after_archive.total_steps, 2);

    // Deleting widget removes rich step history
    assert!(store.delete_widget(&widget_id).expect("delete widget"));
    let after_delete = store
        .get_rich_history_meta(artifact_id, &widget_id)
        .expect("meta after delete");
    assert_eq!(after_delete.total_steps, 0);

    // Also verify delete_canvas cascades exclusive artifact_rich_steps
    let artifact_id_2 = "rich-canvas-cascade-329";
    let widget_id_2 = format!("com.pulsehub.artifact.{artifact_id_2}");
    let mut pkg2 = sample_widget(&widget_id_2, "Canvas Cascade");
    pkg2.manifest.artifact = Some(WidgetArtifactMeta {
        artifact_id: artifact_id_2.into(),
        kind: WidgetArtifactKind::Rich,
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
    });
    store.upsert_widget(&pkg2, 1_000).expect("upsert widget 2");
    store
        .upsert_layout(&CanvasLayoutItem {
            canvas_id: "ops".into(),
            widget_id: widget_id_2.clone(),
            x: 20.0,
            y: 20.0,
            w: 420,
            h: 320,
            visible: true,
            z_index: 1,
            pinned: false,
        })
        .expect("upsert layout 2");
    append_step_via_diff(&store, artifact_id_2, Some("Step 1"), &s1, 1_000);
    store.delete_canvas("ops").expect("delete canvas");
    let after_canvas_delete = store
        .get_rich_history_meta(artifact_id_2, &widget_id_2)
        .expect("meta after canvas delete");
    assert_eq!(after_canvas_delete.total_steps, 0);
}
