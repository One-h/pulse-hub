use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_store::StateStore;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};
use widget_pkg::{RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPermissions, WidgetSize};

#[test]
fn legacy_widgets_table_without_archived_at_migrates_non_destructively() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let db_path = std::env::temp_dir().join(format!("pulse-hub-legacy-widgets-{nanos}.sqlite"));

    {
        let conn = rusqlite::Connection::open(&db_path).expect("open raw sqlite");
        conn.execute_batch(
            "CREATE TABLE widgets (
                id TEXT PRIMARY KEY,
                manifest_json TEXT NOT NULL,
                logic_js TEXT,
                view_js TEXT NOT NULL,
                view_html TEXT,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE widget_states (
                widget_id TEXT PRIMARY KEY,
                state_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .expect("create legacy schema");
        let manifest_json = serde_json::to_string(&WidgetManifest {
            schema_version: "1.0.0".into(),
            id: "com.pulsehub.artifact.legacy-card".into(),
            name: "Legacy Artifact".into(),
            version: "1.0.0".into(),
            author: "test".into(),
            renderer: RendererKind::Schema,
            topics: vec![],
            default_size: WidgetSize { w: 320, h: 200 },
            permissions: WidgetPermissions::default(),
            sources: vec![],
            resolvers: vec![],
            actions: vec![],
            config_schema: json!({}),
            notification_presets: vec![],
            i18n: None,
            default_pinned: false,
            allow_ai_read: true,
            artifact: Some(WidgetArtifactMeta {
                kind: WidgetArtifactKind::Markdown,
                artifact_id: "legacy-card".into(),
                source_session_id: Some("acp-legacy".into()),
                source_url: None,
                source_path: None,
                source_mtime_ms: None,
                source_hash: None,
                source_managed: None,
                version: 1,
                live_status: ArtifactLiveStatus::Static,
                live_proposal: None,
                archived_at: None,
                archived_from_canvas_id: None,
                schedule_id: None,
                series_key: None,
            }),
        })
        .expect("serialize manifest");
        conn.execute(
            "INSERT INTO widgets (id, manifest_json, logic_js, view_js, view_html, updated_at)
             VALUES (?1, ?2, '', '', NULL, 1234)",
            rusqlite::params!["com.pulsehub.artifact.legacy-card", manifest_json],
        )
        .expect("insert legacy widget");
        conn.execute(
            "INSERT INTO widget_states (widget_id, state_json, updated_at)
             VALUES (?1, ?2, 1234)",
            rusqlite::params![
                "com.pulsehub.artifact.legacy-card",
                r#"{"title":"Preserved"}"#
            ],
        )
        .expect("insert legacy state");
    }

    let store = StateStore::open_file(&db_path).expect("open with migration");
    let pkg = store
        .get_widget("com.pulsehub.artifact.legacy-card")
        .expect("query migrated widget")
        .expect("legacy widget preserved");
    assert_eq!(pkg.manifest.name, "Legacy Artifact");
    assert!(pkg
        .manifest
        .artifact
        .as_ref()
        .unwrap()
        .archived_at
        .is_none());
    let state = store
        .get_widget_state("com.pulsehub.artifact.legacy-card")
        .expect("query state")
        .expect("legacy state preserved");
    assert_eq!(state.state["title"], json!("Preserved"));
    assert!(store.list_archived_artifacts().expect("list").is_empty());

    let _ = std::fs::remove_file(&db_path);
}
