use crate::error::StoreError;
use crate::{StateStore, SQLITE_BUSY_TIMEOUT_MS};
use hub_contracts::blocks::RichBlock;
use hub_contracts::graph::GraphOp;
use rusqlite::{params, Connection, Transaction};
use serde_json::Value;
use std::collections::HashSet;

pub const LATEST_SCHEMA_VERSION: i32 = 5;

type MigrationFn = fn(&Transaction<'_>) -> Result<(), StoreError>;

const MIGRATIONS: &[(i32, MigrationFn)] = &[
    (1, migrate_v1_baseline),
    (2, migrate_v2_normalize_rich_blocks),
    (3, migrate_v3_scheduled_triggers),
    (4, migrate_v4_outbound_webhooks),
    (5, migrate_v5_artifact_series_snapshots),
];

const BASELINE_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS widgets (
    id TEXT PRIMARY KEY,
    manifest_json TEXT NOT NULL,
    logic_js TEXT,
    view_js TEXT NOT NULL,
    view_html TEXT,
    archived_at INTEGER,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_states (
    widget_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_configs (
    widget_id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_context_permissions (
    widget_id TEXT PRIMARY KEY,
    allow_ai_read INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS canvases (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO canvases (id, name, sort_order)
VALUES ('default', '默认画布', 0);
CREATE TABLE IF NOT EXISTS canvas_layout (
    canvas_id TEXT NOT NULL DEFAULT 'default',
    widget_id TEXT NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    w INTEGER NOT NULL,
    h INTEGER NOT NULL,
    visible INTEGER NOT NULL DEFAULT 1,
    z_index INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (canvas_id, widget_id)
);
CREATE TABLE IF NOT EXISTS canvas_viewports (
    canvas_id TEXT PRIMARY KEY,
    offset_x REAL NOT NULL DEFAULT 0,
    offset_y REAL NOT NULL DEFAULT 0,
    scale REAL NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas_zones (
    id TEXT PRIMARY KEY,
    canvas_id TEXT NOT NULL,
    title TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'blue',
    x REAL NOT NULL,
    y REAL NOT NULL,
    w REAL NOT NULL,
    h REAL NOT NULL,
    z_index INTEGER NOT NULL DEFAULT 0,
    collapsed INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_canvas_zones_canvas_id
    ON canvas_zones(canvas_id, z_index ASC);
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS encrypted_secrets (
    key TEXT PRIMARY KEY,
    nonce BLOB NOT NULL,
    ciphertext BLOB NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shared_resolvers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    spec_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shared_resolvers_updated_at
    ON shared_resolvers(updated_at DESC);
CREATE TABLE IF NOT EXISTS notification_rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    topic TEXT NOT NULL,
    rule_json TEXT NOT NULL,
    last_fired_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notification_history (
    id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    rule_name TEXT NOT NULL,
    topic TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    highlight_widget_id TEXT,
    summon_edge TEXT,
    payload_preview TEXT,
    read INTEGER NOT NULL DEFAULT 0,
    is_test INTEGER NOT NULL DEFAULT 0,
    fired_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_history_fired_at
    ON notification_history(fired_at DESC);
CREATE TABLE IF NOT EXISTS notification_rule_dedup (
    rule_id TEXT NOT NULL,
    dedup_key TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (rule_id, dedup_key)
);
CREATE INDEX IF NOT EXISTS idx_notification_rule_dedup_expires
    ON notification_rule_dedup(expires_at);
CREATE TABLE IF NOT EXISTS acp_routing_history (
    id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    rule_name TEXT NOT NULL,
    topic TEXT NOT NULL,
    source_widget_id TEXT,
    target_session_id TEXT NOT NULL,
    target_session_label TEXT,
    dedup_key TEXT,
    rendered_prompt_preview TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    error_message TEXT,
    routed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_routing_history_routed_at
    ON acp_routing_history(routed_at DESC);
CREATE TABLE IF NOT EXISTS hitl_ask_requests (
    request_id TEXT PRIMARY KEY,
    source_agent TEXT NOT NULL,
    title TEXT NOT NULL,
    urgency TEXT NOT NULL,
    timeout_sec REAL NOT NULL,
    request_json TEXT NOT NULL,
    status TEXT NOT NULL,
    response_json TEXT,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS hitl_present_cards (
    card_id TEXT PRIMARY KEY,
    source_agent TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    urgency TEXT NOT NULL,
    dismissible INTEGER NOT NULL DEFAULT 1,
    card_json TEXT NOT NULL,
    dismissed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS acp_sessions (
    session_id TEXT PRIMARY KEY,
    canvas_id TEXT NOT NULL DEFAULT 'default',
    title TEXT NOT NULL,
    engine TEXT NOT NULL,
    command TEXT,
    args_json TEXT NOT NULL DEFAULT '[]',
    cwd TEXT NOT NULL,
    remote_session_id TEXT,
    model TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    x REAL NOT NULL,
    y REAL NOT NULL,
    w INTEGER NOT NULL,
    h INTEGER NOT NULL,
    visible INTEGER NOT NULL DEFAULT 1,
    z_index INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'idle',
    last_error TEXT,
    model_id TEXT,
    available_models_json TEXT NOT NULL DEFAULT '[]',
    model_switch_supported INTEGER NOT NULL DEFAULT 1,
    thought_level TEXT,
    available_thought_levels_json TEXT NOT NULL DEFAULT '[]',
    thought_level_switch_supported INTEGER NOT NULL DEFAULT 0,
    permission_mode TEXT NOT NULL DEFAULT 'ask',
    prompt_capabilities_json TEXT,
    timeline_json TEXT NOT NULL DEFAULT '[]',
    archived_at INTEGER,
    parent_session_id TEXT,
    system_prompt TEXT,
    auto_resume_attempts INTEGER NOT NULL DEFAULT 0,
    auto_deliver_artifacts INTEGER NOT NULL DEFAULT 0,
    observer_paused INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acp_sessions_canvas
    ON acp_sessions(canvas_id);
CREATE TABLE IF NOT EXISTS acp_timeline_items (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    item_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    item_json TEXT NOT NULL,
    ts INTEGER NOT NULL,
    PRIMARY KEY (session_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_acp_timeline_session_seq
    ON acp_timeline_items(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_acp_timeline_session_kind_seq
    ON acp_timeline_items(session_id, kind, seq DESC);
CREATE INDEX IF NOT EXISTS idx_acp_timeline_ts
    ON acp_timeline_items(ts DESC);
CREATE INDEX IF NOT EXISTS idx_acp_sessions_updated_at
    ON acp_sessions(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_hitl_ask_created_at
    ON hitl_ask_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_widgets_updated_at
    ON widgets(updated_at DESC);
CREATE TABLE IF NOT EXISTS artifact_graph_branches (
    artifact_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    title TEXT NOT NULL,
    forked_from_branch TEXT,
    forked_from_seq INTEGER,
    forked_from_node_id TEXT,
    source_session_id TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (artifact_id, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_artifact_graph_branches_artifact
    ON artifact_graph_branches(artifact_id, created_at ASC);
CREATE TABLE IF NOT EXISTS artifact_graph_ops (
    artifact_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    parent_seq INTEGER,
    ts INTEGER NOT NULL,
    session_id TEXT,
    actor TEXT,
    note TEXT,
    op_json TEXT NOT NULL,
    PRIMARY KEY (artifact_id, branch_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_artifact_graph_ops_lookup
    ON artifact_graph_ops(artifact_id, branch_id, seq ASC);
CREATE TABLE IF NOT EXISTS artifact_rich_steps (
    artifact_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    note TEXT,
    added_block_ids_json TEXT NOT NULL DEFAULT '[]',
    added_shape_ids_json TEXT NOT NULL DEFAULT '[]',
    state_json TEXT NOT NULL,
    PRIMARY KEY (artifact_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_artifact_rich_steps_lookup
    ON artifact_rich_steps(artifact_id, seq ASC);
";

pub(crate) fn prepare_and_migrate(conn: &mut Connection) -> Result<(), StoreError> {
    conn.execute_batch(&format!("PRAGMA busy_timeout = {SQLITE_BUSY_TIMEOUT_MS};"))?;
    let current_version: i32 = conn.query_row("PRAGMA user_version;", [], |row| row.get(0))?;
    if !(0..=LATEST_SCHEMA_VERSION).contains(&current_version) {
        return Err(StoreError::UnsupportedSchemaVersion {
            found: current_version,
            supported: LATEST_SCHEMA_VERSION,
        });
    }

    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        ",
    )?;

    if current_version < LATEST_SCHEMA_VERSION {
        let tx = conn.transaction()?;
        for &(version, migrate_fn) in MIGRATIONS {
            if version > current_version {
                migrate_fn(&tx)?;
                tx.pragma_update(None, "user_version", version)?;
            }
        }
        tx.commit()?;
    }

    // Backfill any remaining legacy timeline_json rows (e.g. injected into an already-v1 store)
    StateStore::migrate_legacy_acp_timelines(conn)?;

    Ok(())
}

/// Baseline (`v1`) schema migration.
///
/// - On a fresh database (`user_version == 0` with no pre-existing user tables), creates the full
///   baseline tables, columns, and indexes once.
/// - On an existing legacy database (`user_version == 0` with pre-existing tables), creates any
///   missing tables/indexes and runs the one-time column/layout upgrades losslessly before
///   recording `PRAGMA user_version = 1`.
///
/// Future schema changes must append new versioned migrations (`v2`, `v3`, ...) to `MIGRATIONS`;
/// column-probing (`PRAGMA table_info` / `ADD COLUMN`) is strictly forbidden outside this baseline.
fn migrate_v1_baseline(tx: &Transaction<'_>) -> Result<(), StoreError> {
    let has_existing_tables: bool = tx.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM sqlite_master
            WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        )",
        [],
        |r| r.get(0),
    )?;

    tx.execute_batch(BASELINE_SCHEMA_SQL)?;

    if !has_existing_tables {
        return Ok(());
    }

    // 1. Upgrade legacy acp_sessions columns without losing existing rows
    {
        let mut existing_cols = HashSet::new();
        {
            let mut stmt = tx.prepare("PRAGMA table_info(acp_sessions)")?;
            let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in cols {
                existing_cols.insert(col?);
            }
        }
        for (col_name, col_def) in [
            ("remote_session_id", "TEXT"),
            ("model", "TEXT"),
            ("archived", "INTEGER NOT NULL DEFAULT 0"),
            ("pinned", "INTEGER NOT NULL DEFAULT 0"),
            ("model_id", "TEXT"),
            ("available_models_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("model_switch_supported", "INTEGER NOT NULL DEFAULT 1"),
            ("thought_level", "TEXT"),
            (
                "available_thought_levels_json",
                "TEXT NOT NULL DEFAULT '[]'",
            ),
            (
                "thought_level_switch_supported",
                "INTEGER NOT NULL DEFAULT 0",
            ),
            ("permission_mode", "TEXT NOT NULL DEFAULT 'ask'"),
            ("prompt_capabilities_json", "TEXT"),
            ("timeline_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("archived_at", "INTEGER"),
            ("parent_session_id", "TEXT"),
            ("system_prompt", "TEXT"),
            ("auto_resume_attempts", "INTEGER NOT NULL DEFAULT 0"),
            ("auto_deliver_artifacts", "INTEGER NOT NULL DEFAULT 0"),
            ("observer_paused", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            if !existing_cols.contains(col_name) {
                tx.execute(
                    &format!("ALTER TABLE acp_sessions ADD COLUMN {col_name} {col_def}"),
                    [],
                )?;
            }
        }
    }

    // 2. Migrate legacy acp_sessions.timeline_json rows into acp_timeline_items
    StateStore::migrate_legacy_acp_timelines_in_tx(tx)?;

    // 3. Upgrade legacy widgets table to add view_html and archived_at columns
    {
        let mut has_view_html = false;
        let mut has_archived_at = false;
        {
            let mut stmt = tx.prepare("PRAGMA table_info(widgets)")?;
            let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in cols {
                match col?.as_str() {
                    "view_html" => has_view_html = true,
                    "archived_at" => has_archived_at = true,
                    _ => {}
                }
            }
        }
        if !has_view_html {
            tx.execute("ALTER TABLE widgets ADD COLUMN view_html TEXT", [])?;
        }
        if !has_archived_at {
            tx.execute("ALTER TABLE widgets ADD COLUMN archived_at INTEGER", [])?;
        }
    }

    // 4. Upgrade legacy canvas_layout with composite PRIMARY KEY (canvas_id, widget_id) and pinned
    {
        let mut has_canvas_id = false;
        let mut has_pinned = false;
        {
            let mut stmt = tx.prepare("PRAGMA table_info(canvas_layout)")?;
            let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in cols {
                match col?.as_str() {
                    "canvas_id" => has_canvas_id = true,
                    "pinned" => has_pinned = true,
                    _ => {}
                }
            }
        }

        if !has_canvas_id {
            tx.execute_batch(
                "
                ALTER TABLE canvas_layout RENAME TO canvas_layout_legacy;
                CREATE TABLE canvas_layout (
                    canvas_id TEXT NOT NULL DEFAULT 'default',
                    widget_id TEXT NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    w INTEGER NOT NULL,
                    h INTEGER NOT NULL,
                    visible INTEGER NOT NULL DEFAULT 1,
                    z_index INTEGER NOT NULL DEFAULT 0,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (canvas_id, widget_id)
                );
                INSERT INTO canvas_layout (canvas_id, widget_id, x, y, w, h, visible, z_index, pinned)
                SELECT 'default', widget_id, x, y, w, h, visible, z_index, 0 FROM canvas_layout_legacy;
                DROP TABLE canvas_layout_legacy;
                ",
            )?;
        } else if !has_pinned {
            tx.execute(
                "ALTER TABLE canvas_layout ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
    }

    Ok(())
}

fn normalize_block_array(blocks: &mut [Value]) -> bool {
    let mut changed = false;
    for slot in blocks.iter_mut() {
        let Ok(block) = serde_json::from_value::<RichBlock>(slot.clone()) else {
            continue;
        };
        let Ok(normalized) = serde_json::to_value(&block) else {
            continue;
        };
        if &normalized != slot {
            *slot = normalized;
            changed = true;
        }
    }
    changed
}

fn normalize_state_blocks_value(state: &mut Value) -> bool {
    let Some(obj) = state.as_object_mut() else {
        return false;
    };
    let mut changed = false;
    if let Some(blocks) = obj.get_mut("blocks").and_then(Value::as_array_mut) {
        if normalize_block_array(blocks) {
            changed = true;
        }
    }
    if let Some(graph_nodes) = obj
        .get_mut("graph")
        .and_then(Value::as_object_mut)
        .and_then(|g| g.get_mut("nodes"))
        .and_then(Value::as_array_mut)
    {
        for node in graph_nodes {
            if let Some(blocks) = node
                .as_object_mut()
                .and_then(|n| n.get_mut("blocks"))
                .and_then(Value::as_array_mut)
            {
                if normalize_block_array(blocks) {
                    changed = true;
                }
            }
        }
    }
    changed
}

fn migrate_v2_normalize_rich_blocks(tx: &Transaction<'_>) -> Result<(), StoreError> {
    // 1. Normalize legacy blocks in widget_states (rich cards + graph node snapshots).
    {
        let mut updates: Vec<(String, String)> = Vec::new();
        {
            let mut stmt = tx.prepare("SELECT widget_id, state_json FROM widget_states")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (widget_id, raw_json) = row?;
                let Ok(mut state_val) = serde_json::from_str::<Value>(&raw_json) else {
                    continue;
                };
                if normalize_state_blocks_value(&mut state_val) {
                    updates.push((widget_id, serde_json::to_string(&state_val)?));
                }
            }
        }
        for (widget_id, next_json) in updates {
            tx.execute(
                "UPDATE widget_states SET state_json = ?1 WHERE widget_id = ?2",
                params![next_json, widget_id],
            )?;
        }
    }

    // 2. Normalize legacy blocks in artifact_rich_steps snapshots.
    {
        let mut updates: Vec<(String, i64, String)> = Vec::new();
        {
            let mut stmt =
                tx.prepare("SELECT artifact_id, seq, state_json FROM artifact_rich_steps")?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            for row in rows {
                let (artifact_id, seq, raw_json) = row?;
                let Ok(mut state_val) = serde_json::from_str::<Value>(&raw_json) else {
                    continue;
                };
                if normalize_state_blocks_value(&mut state_val) {
                    updates.push((artifact_id, seq, serde_json::to_string(&state_val)?));
                }
            }
        }
        for (artifact_id, seq, next_json) in updates {
            tx.execute(
                "UPDATE artifact_rich_steps SET state_json = ?1 WHERE artifact_id = ?2 AND seq = ?3",
                params![next_json, artifact_id, seq],
            )?;
        }
    }

    // 3. Normalize legacy blocks in artifact_graph_ops.
    {
        let mut updates: Vec<(String, String, i64, String)> = Vec::new();
        {
            let mut stmt =
                tx.prepare("SELECT artifact_id, branch_id, seq, op_json FROM artifact_graph_ops")?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?;
            for row in rows {
                let (artifact_id, branch_id, seq, raw_json) = row?;
                let Ok(raw_val) = serde_json::from_str::<Value>(&raw_json) else {
                    continue;
                };
                let Ok(op) = serde_json::from_value::<GraphOp>(raw_val.clone()) else {
                    continue;
                };
                let normalized_val = serde_json::to_value(&op)?;
                if normalized_val != raw_val {
                    updates.push((
                        artifact_id,
                        branch_id,
                        seq,
                        serde_json::to_string(&normalized_val)?,
                    ));
                }
            }
        }
        for (artifact_id, branch_id, seq, next_json) in updates {
            tx.execute(
                "UPDATE artifact_graph_ops SET op_json = ?1 WHERE artifact_id = ?2 AND branch_id = ?3 AND seq = ?4",
                params![next_json, artifact_id, branch_id, seq],
            )?;
        }
    }

    Ok(())
}

/// `v3` migration: create the `scheduled_triggers` table for native local wall-clock triggers.
fn migrate_v3_scheduled_triggers(tx: &Transaction<'_>) -> Result<(), StoreError> {
    tx.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS scheduled_triggers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            topic TEXT NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '{}',
            schedule_kind TEXT NOT NULL,
            schedule_expr TEXT NOT NULL DEFAULT '',
            timezone TEXT NOT NULL DEFAULT 'local',
            missed_policy TEXT NOT NULL DEFAULT 'skip',
            last_fired_at INTEGER,
            next_fire_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_scheduled_triggers_enabled_next_fire
            ON scheduled_triggers(enabled, next_fire_at);
        ",
    )?;
    Ok(())
}

/// `v4` migration: create `webhook_targets` and `webhook_deliveries` tables for outbound webhook alerts.
fn migrate_v4_outbound_webhooks(tx: &Transaction<'_>) -> Result<(), StoreError> {
    tx.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS webhook_targets (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            preset TEXT NOT NULL,
            url TEXT NOT NULL,
            headers_json TEXT NOT NULL DEFAULT '{}',
            last_delivery_status TEXT,
            last_delivery_http_status INTEGER,
            last_delivery_error TEXT,
            last_delivery_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS webhook_deliveries (
            id TEXT PRIMARY KEY,
            target_id TEXT NOT NULL,
            target_name TEXT NOT NULL,
            preset TEXT NOT NULL,
            rule_id TEXT,
            rule_name TEXT,
            topic TEXT NOT NULL,
            event_type TEXT NOT NULL,
            title TEXT NOT NULL,
            summary TEXT NOT NULL,
            duration_sec INTEGER,
            status TEXT NOT NULL,
            http_status INTEGER,
            attempts INTEGER NOT NULL DEFAULT 0,
            error_message TEXT,
            is_test INTEGER NOT NULL DEFAULT 0,
            delivered_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_delivered_at
            ON webhook_deliveries(delivered_at DESC);
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_target_id
            ON webhook_deliveries(target_id, delivered_at DESC);
        ",
    )?;
    Ok(())
}

/// `v5` migration: create the lightweight `artifact_series_snapshots` table for time-series deliverables.
fn migrate_v5_artifact_series_snapshots(tx: &Transaction<'_>) -> Result<(), StoreError> {
    tx.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS artifact_series_snapshots (
            series_key TEXT NOT NULL,
            seq INTEGER NOT NULL,
            artifact_id TEXT NOT NULL,
            widget_id TEXT NOT NULL,
            schedule_id TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            title TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            metrics_json TEXT NOT NULL DEFAULT '[]',
            recorded_at INTEGER NOT NULL,
            PRIMARY KEY (series_key, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_artifact_series_schedule_recorded
            ON artifact_series_snapshots(schedule_id, recorded_at DESC)
            WHERE schedule_id IS NOT NULL;
        ",
    )?;
    Ok(())
}
