use hub_contracts::acp::AcpThoughtLevelOption;
use hub_store::StateStore;

#[test]
fn sqlite_migrates_legacy_acp_sessions_table_and_persists_thought_level() {
    let dir = std::env::temp_dir().join(format!(
        "pulse-hub-thought-level-migration-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let db_path = dir.join("legacy.db");

    // Simulate a legacy database created before thought_level columns existed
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
            VALUES ('legacy-1', 'default', 'Codex · legacy', 'codex', '/tmp', 60, 80, 360, 280, 100, 100);",
        )
        .expect("seed legacy schema");
    }

    // Open twice to confirm ALTER TABLE migration is strictly idempotent
    let store1 = StateStore::open_file(&db_path).expect("migrate legacy db first open");
    let legacy = store1
        .get_acp_session("legacy-1")
        .expect("read legacy row")
        .expect("legacy row exists");
    assert_eq!(legacy.thought_level, None);
    assert!(legacy.available_thought_levels.is_empty());
    assert!(!legacy.thought_level_switch_supported);

    let levels = vec![
        AcpThoughtLevelOption {
            value: "low".into(),
            name: "Low".into(),
            description: None,
        },
        AcpThoughtLevelOption {
            value: "high".into(),
            name: "High".into(),
            description: Some("Deep analysis".into()),
        },
    ];
    assert!(store1
        .update_acp_session_thought_level("legacy-1", Some("high"), &levels, true, 200)
        .expect("persist thought level"));
    drop(store1);

    let store2 = StateStore::open_file(&db_path).expect("reopen migrated db");
    let reloaded = store2
        .get_acp_session("legacy-1")
        .expect("reload migrated row")
        .expect("row exists");
    assert_eq!(reloaded.thought_level.as_deref(), Some("high"));
    assert_eq!(reloaded.available_thought_levels, levels);
    assert!(reloaded.thought_level_switch_supported);

    let _ = std::fs::remove_dir_all(&dir);
}
