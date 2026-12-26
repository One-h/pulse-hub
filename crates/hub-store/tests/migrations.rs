use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::graph::DEFAULT_GRAPH_BRANCH_ID;
use hub_store::{StateStore, StoreError, LATEST_SCHEMA_VERSION};
use rusqlite::Connection;
use serde_json::json;
use std::collections::BTreeSet;
use std::path::PathBuf;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &PathBuf {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn read_user_version(db_path: &PathBuf) -> i32 {
    let conn = Connection::open(db_path).expect("open raw sqlite");
    conn.query_row("PRAGMA user_version;", [], |r| r.get(0))
        .expect("query user_version")
}

fn collect_schema_objects(conn: &Connection) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut stmt = conn
        .prepare(
            "SELECT type, name FROM sqlite_master
             WHERE name NOT LIKE 'sqlite_%'
             ORDER BY type, name",
        )
        .expect("prepare sqlite_master query");
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .expect("query sqlite_master");
    let mut tables = BTreeSet::new();
    let mut indexes = BTreeSet::new();
    for row in rows {
        let (kind, name) = row.expect("read sqlite_master row");
        match kind.as_str() {
            "table" => {
                tables.insert(name);
            }
            "index" => {
                indexes.insert(name);
            }
            _ => {}
        }
    }
    (tables, indexes)
}

#[test]
fn fresh_database_sets_user_version_to_baseline_and_creates_all_tables_and_indexes() {
    let temp = TempDirGuard::new("pulse-hub-fresh-mig");
    let db_path = temp.path().join("fresh.sqlite");

    let store = StateStore::open_file(&db_path).expect("open fresh store");
    assert_eq!(LATEST_SCHEMA_VERSION, 5);
    assert_eq!(read_user_version(&db_path), 5);

    let canvases = store.list_canvases().expect("list default canvases");
    assert_eq!(canvases.len(), 1);
    assert_eq!(canvases[0].id, DEFAULT_CANVAS_ID);
    drop(store);

    let conn = Connection::open(&db_path).expect("inspect fresh sqlite");
    let (tables, indexes) = collect_schema_objects(&conn);

    let expected_tables: BTreeSet<String> = [
        "acp_routing_history",
        "acp_sessions",
        "acp_timeline_items",
        "app_settings",
        "artifact_graph_branches",
        "artifact_graph_ops",
        "artifact_rich_steps",
        "artifact_series_snapshots",
        "canvas_layout",
        "canvas_viewports",
        "canvas_zones",
        "canvases",
        "encrypted_secrets",
        "hitl_ask_requests",
        "hitl_present_cards",
        "notification_history",
        "notification_rule_dedup",
        "notification_rules",
        "scheduled_triggers",
        "shared_resolvers",
        "webhook_deliveries",
        "webhook_targets",
        "widget_configs",
        "widget_context_permissions",
        "widget_states",
        "widgets",
    ]
    .into_iter()
    .map(str::to_string)
    .collect();
    assert_eq!(tables, expected_tables);

    let expected_indexes: BTreeSet<String> = [
        "idx_acp_routing_history_routed_at",
        "idx_acp_sessions_canvas",
        "idx_acp_sessions_updated_at",
        "idx_acp_timeline_session_kind_seq",
        "idx_acp_timeline_session_seq",
        "idx_acp_timeline_ts",
        "idx_artifact_graph_branches_artifact",
        "idx_artifact_graph_ops_lookup",
        "idx_artifact_rich_steps_lookup",
        "idx_artifact_series_schedule_recorded",
        "idx_canvas_zones_canvas_id",
        "idx_hitl_ask_created_at",
        "idx_notification_history_fired_at",
        "idx_notification_rule_dedup_expires",
        "idx_scheduled_triggers_enabled_next_fire",
        "idx_shared_resolvers_updated_at",
        "idx_webhook_deliveries_delivered_at",
        "idx_webhook_deliveries_target_id",
        "idx_widgets_updated_at",
    ]
    .into_iter()
    .map(str::to_string)
    .collect();
    assert_eq!(indexes, expected_indexes);

    // Reopening an already-migrated DB is strictly idempotent
    let reopened = StateStore::open_file(&db_path).expect("reopen v5 store");
    assert_eq!(read_user_version(&db_path), 5);
    assert_eq!(reopened.list_canvases().expect("list").len(), 1);
}

#[test]
fn legacy_main_44ce0ae_fixture_migrates_losslessly_and_sets_user_version_1() {
    let fixture_path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/legacy_main_44ce0ae.sqlite");
    assert!(
        fixture_path.exists(),
        "missing legacy fixture at {}",
        fixture_path.display()
    );
    let meta = std::fs::metadata(&fixture_path).expect("stat fixture");
    assert!(
        meta.len() <= 200 * 1024,
        "legacy fixture size {} exceeds 200 KB limit",
        meta.len()
    );

    let temp = TempDirGuard::new("pulse-hub-legacy-44ce0ae");
    let db_path = temp.path().join("legacy_copy.sqlite");
    std::fs::copy(&fixture_path, &db_path).expect("copy fixture");

    assert_eq!(
        read_user_version(&db_path),
        0,
        "fixture created on main@44ce0ae must start at user_version == 0"
    );

    let store = StateStore::open_file(&db_path).expect("migrate legacy main@44ce0ae fixture");
    assert_eq!(read_user_version(&db_path), LATEST_SCHEMA_VERSION);

    // Canvases, layouts, zones, viewports, desktop settings
    let canvases = store.list_canvases().expect("list canvases");
    assert_eq!(
        canvases.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        vec!["default", "work"]
    );
    let default_layouts = store
        .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
        .expect("default layouts");
    assert_eq!(default_layouts.len(), 1);
    assert_eq!(default_layouts[0].widget_id, "com.pulsehub.pulse-radar");
    assert!(default_layouts[0].pinned);

    let work_layouts = store.list_layouts_for_canvas("work").expect("work layouts");
    assert_eq!(work_layouts.len(), 1);
    assert_eq!(work_layouts[0].widget_id, "com.pulsehub.artifact.rich-1");

    let zones = store
        .list_canvas_zones(DEFAULT_CANVAS_ID)
        .expect("list zones");
    assert_eq!(zones.len(), 1);
    assert_eq!(zones[0].id, "zone-legacy-1");
    assert_eq!(zones[0].title, "核心监控区");

    let vp = store
        .get_canvas_viewport("work")
        .expect("get viewport")
        .expect("work viewport exists");
    assert_eq!(vp.offset_x, -120.5);
    assert_eq!(vp.offset_y, 48.0);
    assert_eq!(vp.scale, 1.25);

    let settings = store
        .load_desktop_settings()
        .expect("load desktop settings");
    assert_eq!(settings.active_canvas_id, "work");
    assert!(settings.always_on_top);

    // Widgets, states, configs, context permissions
    let widgets = store.list_widgets().expect("list widgets");
    assert_eq!(widgets.len(), 3);
    let state = store
        .get_widget_state("com.pulsehub.pulse-radar")
        .expect("get widget state")
        .expect("widget state exists");
    assert_eq!(state.state["cpu"], json!(42));
    let config = store
        .get_widget_config("com.pulsehub.pulse-radar")
        .expect("get widget config")
        .expect("widget config exists");
    assert_eq!(config.config["refreshSec"], json!(10));
    assert_eq!(
        store
            .get_widget_ai_readable("com.pulsehub.pulse-radar")
            .expect("get ai readable"),
        Some(false)
    );

    // Secrets (ciphertext preserved)
    assert_eq!(
        store.list_secret_keys().expect("list secret keys"),
        vec!["github_token".to_string()]
    );
    assert!(store
        .get_encrypted_secret("github_token")
        .expect("get encrypted secret")
        .is_some());

    // Shared resolvers
    let resolver = store
        .get_shared_resolver("sso-legacy")
        .expect("get shared resolver")
        .expect("shared resolver exists");
    assert_eq!(resolver.name, "Legacy SSO");

    // Notifications & routing history
    let rule = store
        .get_notification_rule("rule-legacy-1")
        .expect("get rule")
        .expect("rule exists");
    assert_eq!(rule.name, "Legacy CPU Alert");
    let notif_hist = store
        .list_notification_history(10)
        .expect("list notification history");
    assert_eq!(notif_hist.len(), 1);
    assert_eq!(notif_hist[0].id, "notif-legacy-1");
    let route_hist = store
        .list_acp_routing_history(10)
        .expect("list acp routing history");
    assert_eq!(route_hist.len(), 1);
    assert_eq!(route_hist[0].id, "route-legacy-1");

    // HITL ask & present cards
    let ask = store
        .get_hitl_ask_log("hitl-ask-legacy-1")
        .expect("get hitl ask")
        .expect("ask exists");
    assert_eq!(ask.0, "answered");
    assert_eq!(ask.1.expect("result").choice.as_deref(), Some("approve"));
    let present = store
        .list_active_hitl_present_cards()
        .expect("list hitl present");
    assert_eq!(present.len(), 1);
    assert_eq!(present[0].card_id, "hitl-present-legacy-1");

    // ACP sessions, timeline, recent cwds
    let acp = store
        .get_acp_session("acp-1")
        .expect("get acp session")
        .expect("acp session exists");
    assert_eq!(acp.title, "Legacy ACP Session");
    assert_eq!(acp.thought_level.as_deref(), Some("high"));
    assert!(acp.auto_deliver_artifacts);
    assert!(acp.pinned);
    let timeline = store
        .list_acp_timeline_entries("acp-1")
        .expect("list timeline");
    assert_eq!(timeline.len(), 1);
    assert_eq!(timeline[0].id, "msg-1");
    assert_eq!(
        store.load_acp_recent_cwds().expect("recent cwds"),
        vec!["/tmp/legacy-repo".to_string()]
    );

    // Artifact graph & rich history
    let (branches, ops_by_branch) = store
        .list_graph_ops_by_branch("graph-1")
        .expect("list graph ops");
    assert_eq!(branches.len(), 1);
    assert_eq!(branches[0].branch_id, DEFAULT_GRAPH_BRANCH_ID);
    let main_ops = ops_by_branch
        .get(DEFAULT_GRAPH_BRANCH_ID)
        .expect("main branch ops");
    assert_eq!(main_ops.len(), 1);

    let rich_meta = store
        .get_rich_history_meta("rich-1", "com.pulsehub.artifact.rich-1")
        .expect("get rich meta");
    assert_eq!(rich_meta.total_steps, 1);
    let rich_snap = store
        .read_rich_step_snapshot("rich-1", "com.pulsehub.artifact.rich-1", None)
        .expect("read rich snapshot");
    assert_eq!(
        rich_snap.state["blocks"][0]["content"],
        json!("Legacy rich content")
    );

    // Schema matches fresh baseline exactly
    drop(store);
    let migrated_conn = Connection::open(&db_path).expect("open migrated sqlite");
    let (migrated_tables, migrated_indexes) = collect_schema_objects(&migrated_conn);

    let fresh_store = StateStore::open_in_memory().expect("fresh memory store");
    let fresh_db_path = temp.path().join("fresh_ref.sqlite");
    drop(fresh_store);
    let _ = StateStore::open_file(&fresh_db_path).expect("fresh ref");
    let fresh_conn = Connection::open(&fresh_db_path).expect("open fresh ref");
    let (fresh_tables, fresh_indexes) = collect_schema_objects(&fresh_conn);

    assert_eq!(migrated_tables, fresh_tables);
    assert_eq!(migrated_indexes, fresh_indexes);
}

#[test]
fn future_schema_version_fails_with_unsupported_schema_version_error() {
    let temp = TempDirGuard::new("pulse-hub-downgrade-guard");
    let db_path = temp.path().join("future.sqlite");

    {
        let store = StateStore::open_file(&db_path).expect("create initial db");
        store
            .create_canvas("keep", "Keep Data")
            .expect("write data");
    }

    {
        let conn = Connection::open(&db_path).expect("open raw sqlite");
        conn.execute_batch("PRAGMA user_version = 999;")
            .expect("bump user_version to 999");
    }

    let err = match StateStore::open_file(&db_path) {
        Ok(_) => panic!("opening future schema version 999 must fail"),
        Err(err) => err,
    };
    assert!(
        matches!(
            err,
            StoreError::UnsupportedSchemaVersion {
                found: 999,
                supported
            } if supported == LATEST_SCHEMA_VERSION
        ),
        "unexpected error variant: {err:?}"
    );
    assert_eq!(
        read_user_version(&db_path),
        999,
        "failed downgrade check must not overwrite user_version"
    );
}
