use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::desktop::DesktopSettings;
use hub_store::StateStore;
use serde_json::json;

#[test]
fn desktop_settings_defaults_auto_deliver_canvas_artifacts_and_persists_in_sqlite() {
    let legacy: DesktopSettings = serde_json::from_value(json!({
        "alwaysOnTop": false,
        "activeCanvasId": "default"
    }))
    .expect("deserialize legacy DesktopSettings without autoDeliverCanvasArtifacts");
    assert!(!legacy.auto_deliver_canvas_artifacts);

    let default_settings = DesktopSettings::default();
    assert!(!default_settings.auto_deliver_canvas_artifacts);

    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-auto-deliver-settings-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let db_path = dir.join("settings.db");

    {
        let store = StateStore::open_file(&db_path).expect("open store");
        let loaded = store.load_desktop_settings().expect("load default");
        assert!(!loaded.auto_deliver_canvas_artifacts);

        let updated = DesktopSettings {
            auto_deliver_canvas_artifacts: true,
            ..loaded
        };
        store
            .save_desktop_settings(&updated, 1000)
            .expect("save updated desktop settings");
    }

    {
        let reopened = StateStore::open_file(&db_path).expect("reopen store");
        let reloaded = reopened.load_desktop_settings().expect("reload settings");
        assert!(reloaded.auto_deliver_canvas_artifacts);
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn sqlite_migrates_legacy_acp_sessions_table_and_persists_auto_deliver_artifacts() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-auto-deliver-migration-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let db_path = dir.join("legacy.db");

    // Simulate a legacy database created before auto_deliver_artifacts column existed
    {
        let conn = rusqlite::Connection::open(&db_path).expect("open legacy sqlite");
        conn.execute_batch(
            "CREATE TABLE acp_sessions (
                session_id TEXT PRIMARY KEY,
                canvas_id TEXT NOT NULL DEFAULT 'default',
                title TEXT NOT NULL,
                engine TEXT NOT NULL,
                command TEXT,
                args_json TEXT NOT NULL DEFAULT '[]',
                cwd TEXT NOT NULL,
                x REAL NOT NULL,
                y REAL NOT NULL,
                w INTEGER NOT NULL,
                h INTEGER NOT NULL,
                visible INTEGER NOT NULL DEFAULT 1,
                z_index INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'idle',
                last_error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            INSERT INTO acp_sessions (session_id, canvas_id, title, engine, cwd, x, y, w, h, created_at, updated_at)
            VALUES ('legacy-auto-1', 'default', 'Claude · legacy', 'claude', '/tmp', 60, 80, 360, 440, 100, 100);",
        )
        .expect("seed legacy schema");
    }

    // Open and confirm ALTER TABLE migration adds auto_deliver_artifacts defaulting to false
    let store1 = StateStore::open_file(&db_path).expect("migrate legacy db first open");
    let legacy = store1
        .get_acp_session("legacy-auto-1")
        .expect("read legacy row")
        .expect("legacy row exists");
    assert!(!legacy.auto_deliver_artifacts);

    // Update via dedicated updater
    assert!(store1
        .update_acp_session_auto_deliver_artifacts("legacy-auto-1", true, 200)
        .expect("update auto_deliver_artifacts"));

    // Insert a brand-new session with auto_deliver_artifacts = true
    let fresh = AcpSessionCardRecord {
        session_id: "fresh-auto-2".into(),
        canvas_id: DEFAULT_CANVAS_ID.into(),
        title: "Codex · fresh".into(),
        engine: "codex".into(),
        command: None,
        args: Vec::new(),
        cwd: "/tmp".into(),
        remote_session_id: None,
        model: None,
        system_prompt: None,
        parent_session_id: None,
        archived: false,
        x: 460.0,
        y: 80.0,
        w: DEFAULT_ACP_CARD_WIDTH,
        h: DEFAULT_ACP_CARD_HEIGHT,
        visible: true,
        z_index: 2,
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
        auto_deliver_artifacts: true,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: None,
        has_more_history: None,
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: 210,
        updated_at: 210,
    };
    store1.upsert_acp_session(&fresh).expect("upsert fresh");
    drop(store1);

    // Reopen to confirm migration is strictly idempotent and both rows persisted cleanly
    let store2 = StateStore::open_file(&db_path).expect("reopen migrated db");
    let reloaded_legacy = store2
        .get_acp_session("legacy-auto-1")
        .expect("reload legacy row")
        .expect("legacy row exists");
    assert!(reloaded_legacy.auto_deliver_artifacts);

    let reloaded_fresh = store2
        .get_acp_session("fresh-auto-2")
        .expect("reload fresh row")
        .expect("fresh row exists");
    assert!(reloaded_fresh.auto_deliver_artifacts);

    // Toggle back off and confirm
    assert!(store2
        .update_acp_session_auto_deliver_artifacts("fresh-auto-2", false, 300)
        .expect("disable auto_deliver_artifacts"));
    let disabled = store2
        .get_acp_session("fresh-auto-2")
        .expect("read disabled")
        .expect("exists");
    assert!(!disabled.auto_deliver_artifacts);

    assert!(!disabled.observer_paused);
    assert!(store2
        .update_acp_session_observer_paused("fresh-auto-2", true, 310)
        .expect("pause observer"));
    let paused = store2
        .get_acp_session("fresh-auto-2")
        .expect("read paused")
        .expect("exists");
    assert!(paused.observer_paused);

    let _ = std::fs::remove_dir_all(&dir);
}
