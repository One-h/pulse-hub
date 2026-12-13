use hub_store::{StateStore, SQLITE_BUSY_TIMEOUT_MS};
use rusqlite::Connection;
use serde_json::json;
use std::time::Duration;

fn temp_db_path(label: &str) -> std::path::PathBuf {
    let dir =
        std::env::temp_dir().join(format!("pulse-hub-pragma-{}-{}", label, std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("state.sqlite");
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(dir.join("state.sqlite-wal"));
    let _ = std::fs::remove_file(dir.join("state.sqlite-shm"));
    path
}

#[test]
fn file_backed_store_enables_wal_normal_sync_and_busy_timeout() {
    let db_path = temp_db_path("file");
    let store = StateStore::open_file(&db_path).expect("open file store");

    let pragma = store
        .sqlite_pragma_state()
        .expect("query sqlite pragma state");
    assert_eq!(pragma.journal_mode, "wal");
    // SQLite PRAGMA synchronous = NORMAL maps to integer 1
    assert_eq!(pragma.synchronous, 1);
    assert_eq!(pragma.busy_timeout_ms, SQLITE_BUSY_TIMEOUT_MS);
    assert_eq!(pragma.busy_timeout_ms, 3000);

    // Ensure basic write/read works cleanly under WAL + NORMAL
    store
        .save_widget_state(
            "com.pulsehub.pragma-test",
            &json!({ "ok": true }),
            1_700_000_000,
        )
        .expect("save widget state");
    let loaded = store
        .get_widget_state("com.pulsehub.pragma-test")
        .expect("read widget state")
        .expect("state exists");
    assert_eq!(loaded.state, json!({ "ok": true }));

    if let Some(parent) = db_path.parent() {
        let _ = std::fs::remove_dir_all(parent);
    }
}

#[test]
fn in_memory_store_sets_normal_sync_and_busy_timeout() {
    let store = StateStore::open_in_memory().expect("open in-memory store");
    let pragma = store
        .sqlite_pragma_state()
        .expect("query in-memory sqlite pragma state");
    assert_eq!(pragma.synchronous, 1);
    assert_eq!(pragma.busy_timeout_ms, 3000);
}

#[test]
fn busy_timeout_waits_for_transient_writer_lock_instead_of_failing_immediately() {
    let db_path = temp_db_path("busy");
    let store = StateStore::open_file(&db_path).expect("open file store");

    // Hold a short-lived IMMEDIATE write lock from an external connection and release it after 80ms
    let lock_path = db_path.clone();
    let (tx_locked, rx_locked) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        let conn = Connection::open(&lock_path).expect("open holder conn");
        conn.execute_batch("BEGIN IMMEDIATE;")
            .expect("acquire write lock");
        let _ = tx_locked.send(());
        std::thread::sleep(Duration::from_millis(80));
        conn.execute_batch("COMMIT;").expect("release write lock");
    });

    rx_locked.recv().expect("wait for holder lock");

    // Without busy_timeout=3000 this would immediately fail with SQLITE_BUSY
    store
        .save_widget_state(
            "com.pulsehub.busy-test",
            &json!({ "waited": true }),
            1_700_000_001,
        )
        .expect("store write should wait out brief lock via busy_timeout");

    holder.join().expect("join holder thread");

    let saved = store
        .get_widget_state("com.pulsehub.busy-test")
        .expect("get widget state")
        .expect("saved state present");
    assert_eq!(saved.state, json!({ "waited": true }));

    if let Some(parent) = db_path.parent() {
        let _ = std::fs::remove_dir_all(parent);
    }
}
