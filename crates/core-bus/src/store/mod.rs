mod acp_sessions;
mod analytics;
mod artifact_graph;
mod artifact_rich;
mod canvas_zones;
mod canvases;
mod notifications;
mod secrets;
mod shared_resolvers;
mod widgets;
mod workspace_search;

pub use acp_sessions::AcpTimelineSummary;
pub use canvas_zones::validate_canvas_zone_color;
pub use canvases::CanvasDeleteOutcome;
pub use secrets::EncryptedSecretRow;

use crate::error::BusError;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::path::Path;
use std::sync::{Arc, Mutex};
use widget_pkg::{HitlAskCard, HitlAskResult, HitlPresentCard};

pub const SQLITE_BUSY_TIMEOUT_MS: i64 = 3000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SqlitePragmaState {
    pub journal_mode: String,
    pub synchronous: i64,
    pub busy_timeout_ms: i64,
}

#[derive(Clone)]
pub struct StateStore {
    conn: Arc<Mutex<Connection>>,
}

impl StateStore {
    pub fn open_file(path: impl AsRef<Path>) -> Result<Self, BusError> {
        let conn = Connection::open(path)?;
        let store = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        store.init_schema()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, BusError> {
        let conn = Connection::open_in_memory()?;
        let store = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        store.init_schema()?;
        Ok(store)
    }

    fn init_schema(&self) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute_batch(
            "
            PRAGMA busy_timeout = 3000;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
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
            ",
        )?;

        // Migration-safe upgrade of acp_sessions table for runtime metadata, model/thought-level/permission, archive, timeline, parentage & pinned fields
        Self::migrate_acp_sessions_columns(&conn)?;
        // Automatically migrate legacy acp_sessions.timeline_json rows into acp_timeline_items
        Self::migrate_legacy_acp_timelines(&conn)?;

        // Migration-safe upgrade of widgets table to add view_html and archived_at columns
        let mut has_view_html = false;
        let mut has_archived_at = false;
        {
            let mut stmt = conn.prepare("PRAGMA table_info(widgets)")?;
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
            conn.execute("ALTER TABLE widgets ADD COLUMN view_html TEXT", [])?;
        }
        if !has_archived_at {
            conn.execute("ALTER TABLE widgets ADD COLUMN archived_at INTEGER", [])?;
        }

        // Migration-safe creation/upgrade of canvas_layout with composite PRIMARY KEY (canvas_id, widget_id)
        let mut has_table = false;
        let mut has_canvas_id = false;
        let mut has_pinned = false;
        {
            let mut stmt = conn.prepare("PRAGMA table_info(canvas_layout)")?;
            let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in cols {
                has_table = true;
                match col?.as_str() {
                    "canvas_id" => has_canvas_id = true,
                    "pinned" => has_pinned = true,
                    _ => {}
                }
            }
        }

        if !has_table {
            conn.execute_batch(
                "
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
                ",
            )?;
        } else if !has_canvas_id {
            conn.execute_batch(
                "
                BEGIN TRANSACTION;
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
                COMMIT;
                ",
            )?;
        } else if !has_pinned {
            conn.execute(
                "ALTER TABLE canvas_layout ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        Ok(())
    }

    pub fn sqlite_pragma_state(&self) -> Result<SqlitePragmaState, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let journal_mode: String = conn.query_row("PRAGMA journal_mode;", [], |row| row.get(0))?;
        let synchronous: i64 = conn.query_row("PRAGMA synchronous;", [], |row| row.get(0))?;
        let busy_timeout_ms: i64 = conn.query_row("PRAGMA busy_timeout;", [], |row| row.get(0))?;
        Ok(SqlitePragmaState {
            journal_mode: journal_mode.to_ascii_lowercase(),
            synchronous,
            busy_timeout_ms,
        })
    }

    pub fn insert_hitl_ask(
        &self,
        card: &HitlAskCard,
        request_json: &Value,
    ) -> Result<(), BusError> {
        let urgency_json = serde_json::to_string(&card.urgency)?;
        let req_str = serde_json::to_string(request_json)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO hitl_ask_requests (
                request_id, source_agent, title, urgency, timeout_sec,
                request_json, status, response_json, created_at, resolved_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', NULL, ?7, NULL)",
            params![
                card.request_id,
                card.source_agent,
                card.title,
                urgency_json.trim_matches('"'),
                card.timeout_sec,
                req_str,
                card.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn resolve_hitl_ask(
        &self,
        request_id: &str,
        status: &str,
        result: Option<&HitlAskResult>,
        resolved_at: i64,
    ) -> Result<(), BusError> {
        let response_json = match result {
            Some(res) => Some(serde_json::to_string(res)?),
            None => None,
        };
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "UPDATE hitl_ask_requests
             SET status = ?1, response_json = ?2, resolved_at = ?3
             WHERE request_id = ?4",
            params![status, response_json, resolved_at, request_id],
        )?;
        Ok(())
    }

    pub fn cancel_orphaned_hitl_asks(&self, resolved_at: i64) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_ask_requests
             SET status = 'cancelled', resolved_at = ?1
             WHERE status = 'pending'",
            params![resolved_at],
        )?;
        Ok(affected)
    }

    pub fn get_hitl_ask_log(
        &self,
        request_id: &str,
    ) -> Result<Option<(String, Option<HitlAskResult>)>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT status, response_json FROM hitl_ask_requests WHERE request_id = ?1",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((status, resp_str)) => {
                let parsed = match resp_str {
                    Some(raw) => Some(serde_json::from_str::<HitlAskResult>(&raw)?),
                    None => None,
                };
                Ok(Some((status, parsed)))
            }
            None => Ok(None),
        }
    }

    pub fn upsert_hitl_present_card(&self, card: &HitlPresentCard) -> Result<(), BusError> {
        let status_str = serde_json::to_string(&card.status)?;
        let urgency_str = serde_json::to_string(&card.urgency)?;
        let card_json = serde_json::to_string(card)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO hitl_present_cards (
                card_id, source_agent, title, status, urgency,
                dismissible, card_json, dismissed, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)
            ON CONFLICT(card_id) DO UPDATE SET
                source_agent = excluded.source_agent,
                title = excluded.title,
                status = excluded.status,
                urgency = excluded.urgency,
                dismissible = excluded.dismissible,
                card_json = excluded.card_json,
                dismissed = 0,
                updated_at = excluded.updated_at",
            params![
                card.card_id,
                card.source_agent,
                card.title,
                status_str.trim_matches('"'),
                urgency_str.trim_matches('"'),
                i32::from(card.dismissible),
                card_json,
                card.created_at,
                card.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn dismiss_hitl_present_card(
        &self,
        card_id: &str,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_present_cards
             SET dismissed = 1, updated_at = ?1
             WHERE card_id = ?2 AND dismissed = 0",
            params![updated_at, card_id],
        )?;
        Ok(affected > 0)
    }

    pub fn dismiss_completed_hitl_present_cards(&self, updated_at: i64) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_present_cards
             SET dismissed = 1, updated_at = ?1
             WHERE dismissed = 0 AND status != 'running'",
            params![updated_at],
        )?;
        Ok(affected)
    }

    pub fn dismiss_all_hitl_present_cards(&self, updated_at: i64) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE hitl_present_cards
             SET dismissed = 1, updated_at = ?1
             WHERE dismissed = 0",
            params![updated_at],
        )?;
        Ok(affected)
    }

    pub fn list_active_hitl_present_cards(&self) -> Result<Vec<HitlPresentCard>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT card_json FROM hitl_present_cards
             WHERE dismissed = 0
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row?;
            out.push(serde_json::from_str::<HitlPresentCard>(&raw)?);
        }
        Ok(out)
    }
}
