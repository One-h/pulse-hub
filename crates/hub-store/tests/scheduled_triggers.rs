use hub_contracts::schedules::{MissedPolicy, ScheduleKind, ScheduledTrigger};
use hub_store::{StateStore, LATEST_SCHEMA_VERSION};
use rusqlite::Connection;
use serde_json::json;
use std::path::PathBuf;
use uuid::Uuid;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self) -> &PathBuf {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn read_user_version(db_path: &PathBuf) -> i32 {
    let conn = Connection::open(db_path).expect("open sqlite for pragma");
    conn.query_row("PRAGMA user_version;", [], |r| r.get(0))
        .expect("read user_version")
}

#[test]
fn v2_database_upgrades_to_v3_and_persists_scheduled_triggers_crud() {
    let temp = TempDirGuard::new("pulse-hub-sched-store");
    let db_path = temp.path().join("sched.sqlite");

    // Seed an existing v2 DB (without scheduled_triggers table) and rewind user_version to 2.
    {
        let store = StateStore::open_file(&db_path).expect("open fresh store");
        drop(store);
        let conn = Connection::open(&db_path).expect("open sqlite");
        conn.execute_batch(
            "
            DROP TABLE IF EXISTS scheduled_triggers;
            PRAGMA user_version = 2;
            ",
        )
        .expect("rewind to v2");
    }
    assert_eq!(read_user_version(&db_path), 2);

    // Opening runs v3+ migrations automatically and idempotently.
    let store = StateStore::open_file(&db_path).expect("upgrade v2 -> latest");
    let schema_version = read_user_version(&db_path);
    assert!(schema_version >= 3);
    assert_eq!(schema_version, LATEST_SCHEMA_VERSION);
    assert!(store.list_scheduled_triggers().unwrap().is_empty());

    let input = ScheduledTrigger {
        id: "daily-brief".into(),
        name: "Morning Digest".into(),
        enabled: true,
        topic: "schedule.daily-brief".into(),
        payload_json: json!({ "repo": "pulse-hub" }),
        schedule_kind: ScheduleKind::WeekdaysTime,
        schedule_expr: "09:00".into(),
        timezone: "+08:00".into(),
        missed_policy: MissedPolicy::FireOnceOnWake,
        last_fired_at: None,
        next_fire_at: Some(1_798_160_400_000),
        created_at: 0,
        updated_at: 0,
    };
    let saved = store
        .upsert_scheduled_trigger(&input, 1_798_100_000_000)
        .expect("upsert trigger");
    assert_eq!(saved.id, "daily-brief");
    assert_eq!(saved.next_fire_at, Some(1_798_160_400_000));
    assert_eq!(saved.created_at, 1_798_100_000_000);

    let updated_runtime = store
        .update_scheduled_trigger_runtime(
            "daily-brief",
            Some(1_798_160_400_500),
            Some(1_798_246_800_000),
            1_798_160_400_500,
        )
        .expect("update runtime");
    assert!(updated_runtime);

    drop(store);

    // Reopen and verify persistence
    let reopened = StateStore::open_file(&db_path).expect("reopen migrated store");
    assert_eq!(read_user_version(&db_path), LATEST_SCHEMA_VERSION);
    let fetched = reopened
        .get_scheduled_trigger("daily-brief")
        .expect("get trigger")
        .expect("exists");
    assert_eq!(fetched.name, "Morning Digest");
    assert_eq!(fetched.schedule_kind, ScheduleKind::WeekdaysTime);
    assert_eq!(fetched.missed_policy, MissedPolicy::FireOnceOnWake);
    assert_eq!(fetched.last_fired_at, Some(1_798_160_400_500));
    assert_eq!(fetched.next_fire_at, Some(1_798_246_800_000));
    assert_eq!(fetched.payload_json, json!({ "repo": "pulse-hub" }));

    assert!(reopened
        .set_scheduled_trigger_enabled("daily-brief", false, None, 1_798_160_500_000)
        .expect("disable"));
    let disabled = reopened
        .get_scheduled_trigger("daily-brief")
        .unwrap()
        .unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.next_fire_at, None);

    assert!(reopened
        .delete_scheduled_trigger("daily-brief")
        .expect("delete"));
    assert!(reopened.list_scheduled_triggers().unwrap().is_empty());
}
