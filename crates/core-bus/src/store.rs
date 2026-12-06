use crate::error::BusError;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use uuid::Uuid;
use widget_pkg::{
    record_recent_cwd_list, remove_recent_cwd_list, AcpModelOption, AcpPermissionMode,
    AcpRouteStatus, AcpRoutingHistoryEntry, AcpSessionCardRecord, AcpSessionStatus,
    AcpTimelineEntry, AcpTimelineItem, CanvasInfo, CanvasLayoutItem, DesktopSettings,
    EdgeDirection, HitlAskCard, HitlAskResult, HitlPresentCard, NotificationHistoryEntry,
    NotificationRule, NotificationSettings, WidgetConfigRecord, WidgetPackage, WidgetStateRecord,
    DEFAULT_CANVAS_ID, MAX_ACP_ROUTING_HISTORY, MAX_NOTIFICATION_HISTORY, MAX_RECENT_ACP_CWDS,
};

const DESKTOP_SETTINGS_KEY: &str = "desktop_settings";
const NOTIFICATION_SETTINGS_KEY: &str = "notification_settings";
const ACP_RECENT_CWDS_KEY: &str = "acp_recent_cwds";

fn acp_route_status_str(status: AcpRouteStatus) -> &'static str {
    match status {
        AcpRouteStatus::Pending => "pending",
        AcpRouteStatus::Delivered => "delivered",
        AcpRouteStatus::DedupSkipped => "dedup_skipped",
        AcpRouteStatus::Failed => "failed",
    }
}

fn parse_acp_route_status(raw: &str) -> AcpRouteStatus {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pending" => AcpRouteStatus::Pending,
        "delivered" => AcpRouteStatus::Delivered,
        "dedup_skipped" => AcpRouteStatus::DedupSkipped,
        _ => AcpRouteStatus::Failed,
    }
}

fn parse_edge_direction(raw: &str) -> Option<EdgeDirection> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "left" => Some(EdgeDirection::Left),
        "right" => Some(EdgeDirection::Right),
        "top" => Some(EdgeDirection::Top),
        "bottom" => Some(EdgeDirection::Bottom),
        _ => None,
    }
}

pub type EncryptedSecretRow = (Vec<u8>, Vec<u8>);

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
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS widgets (
                id TEXT PRIMARY KEY,
                manifest_json TEXT NOT NULL,
                logic_js TEXT,
                view_js TEXT NOT NULL,
                view_html TEXT,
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
                permission_mode TEXT NOT NULL DEFAULT 'ask',
                timeline_json TEXT NOT NULL DEFAULT '[]',
                archived_at INTEGER,
                parent_session_id TEXT,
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
            ",
        )?;

        // Migration-safe upgrade of acp_sessions table for runtime metadata, model/permission, archive, timeline, parentage & pinned fields
        {
            let mut existing_cols = HashSet::new();
            let mut stmt = conn.prepare("PRAGMA table_info(acp_sessions)")?;
            let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in cols {
                existing_cols.insert(col?);
            }
            for (col_name, col_def) in [
                ("remote_session_id", "TEXT"),
                ("model", "TEXT"),
                ("archived", "INTEGER NOT NULL DEFAULT 0"),
                ("pinned", "INTEGER NOT NULL DEFAULT 0"),
                ("model_id", "TEXT"),
                ("available_models_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("model_switch_supported", "INTEGER NOT NULL DEFAULT 1"),
                ("permission_mode", "TEXT NOT NULL DEFAULT 'ask'"),
                ("timeline_json", "TEXT NOT NULL DEFAULT '[]'"),
                ("archived_at", "INTEGER"),
                ("parent_session_id", "TEXT"),
            ] {
                if !existing_cols.contains(col_name) {
                    conn.execute(
                        &format!("ALTER TABLE acp_sessions ADD COLUMN {col_name} {col_def}"),
                        [],
                    )?;
                }
            }
        }

        // Migration-safe upgrade of widgets table to add view_html for html-sandbox packages
        let mut has_view_html = false;
        {
            let mut stmt = conn.prepare("PRAGMA table_info(widgets)")?;
            let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in cols {
                if col? == "view_html" {
                    has_view_html = true;
                }
            }
        }
        if !has_view_html {
            conn.execute("ALTER TABLE widgets ADD COLUMN view_html TEXT", [])?;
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

    pub fn upsert_widget(&self, pkg: &WidgetPackage, now_ms: i64) -> Result<(), BusError> {
        pkg.validate()?;
        let manifest_json = serde_json::to_string(&pkg.manifest)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO widgets (id, manifest_json, logic_js, view_js, view_html, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
               manifest_json = excluded.manifest_json,
               logic_js = excluded.logic_js,
               view_js = excluded.view_js,
               view_html = excluded.view_html,
               updated_at = excluded.updated_at",
            params![
                pkg.manifest.id,
                manifest_json,
                pkg.logic_js,
                pkg.view_js,
                pkg.view_html,
                now_ms
            ],
        )?;
        Ok(())
    }

    pub fn get_widget(&self, id: &str) -> Result<Option<WidgetPackage>, BusError> {
        Ok(self.get_widget_with_updated_at(id)?.map(|(pkg, _)| pkg))
    }

    pub fn get_widget_with_updated_at(
        &self,
        id: &str,
    ) -> Result<Option<(WidgetPackage, i64)>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        type WidgetRow = (String, Option<String>, String, Option<String>, i64);
        let row: Option<WidgetRow> = conn
            .query_row(
                "SELECT manifest_json, logic_js, view_js, view_html, updated_at FROM widgets WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;

        match row {
            Some((manifest_json, logic_js, view_js, view_html, updated_at)) => Ok(Some((
                WidgetPackage {
                    manifest: serde_json::from_str(&manifest_json)?,
                    logic_js,
                    view_js,
                    view_html,
                },
                updated_at,
            ))),
            None => Ok(None),
        }
    }

    pub fn list_widgets(&self) -> Result<Vec<WidgetPackage>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT manifest_json, logic_js, view_js, view_html FROM widgets ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })?;

        let mut out = Vec::new();
        for row in rows {
            let (manifest_json, logic_js, view_js, view_html) = row?;
            out.push(WidgetPackage {
                manifest: serde_json::from_str(&manifest_json)?,
                logic_js,
                view_js,
                view_html,
            });
        }
        Ok(out)
    }

    pub fn delete_widget(&self, id: &str) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM widgets WHERE id = ?1", params![id])?;
        conn.execute(
            "DELETE FROM widget_states WHERE widget_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM widget_configs WHERE widget_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM widget_context_permissions WHERE widget_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM canvas_layout WHERE widget_id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }

    pub fn save_widget_state(
        &self,
        widget_id: &str,
        state: &Value,
        now_ms: i64,
    ) -> Result<(), BusError> {
        let state_json = serde_json::to_string(state)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO widget_states (widget_id, state_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(widget_id) DO UPDATE SET
               state_json = excluded.state_json,
               updated_at = excluded.updated_at",
            params![widget_id, state_json, now_ms],
        )?;
        Ok(())
    }

    pub fn get_widget_state(&self, widget_id: &str) -> Result<Option<WidgetStateRecord>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT state_json, updated_at FROM widget_states WHERE widget_id = ?1",
                params![widget_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((state_json, updated_at)) => Ok(Some(WidgetStateRecord {
                widget_id: widget_id.to_string(),
                state: serde_json::from_str(&state_json)?,
                updated_at,
            })),
            None => Ok(None),
        }
    }

    pub fn save_widget_config(
        &self,
        widget_id: &str,
        config: &Value,
        now_ms: i64,
    ) -> Result<(), BusError> {
        let config_json = serde_json::to_string(config)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO widget_configs (widget_id, config_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(widget_id) DO UPDATE SET
               config_json = excluded.config_json,
               updated_at = excluded.updated_at",
            params![widget_id, config_json, now_ms],
        )?;
        Ok(())
    }

    pub fn get_widget_config(
        &self,
        widget_id: &str,
    ) -> Result<Option<WidgetConfigRecord>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT config_json, updated_at FROM widget_configs WHERE widget_id = ?1",
                params![widget_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((config_json, updated_at)) => Ok(Some(WidgetConfigRecord {
                widget_id: widget_id.to_string(),
                config: serde_json::from_str(&config_json)?,
                updated_at,
            })),
            None => Ok(None),
        }
    }

    pub fn set_widget_ai_readable(
        &self,
        widget_id: &str,
        allow_ai_read: bool,
        now_ms: i64,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO widget_context_permissions (widget_id, allow_ai_read, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(widget_id) DO UPDATE SET
               allow_ai_read = excluded.allow_ai_read,
               updated_at = excluded.updated_at",
            params![widget_id, i32::from(allow_ai_read), now_ms],
        )?;
        Ok(())
    }

    pub fn get_widget_ai_readable(&self, widget_id: &str) -> Result<Option<bool>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<i32> = conn
            .query_row(
                "SELECT allow_ai_read FROM widget_context_permissions WHERE widget_id = ?1",
                params![widget_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(row.map(|flag| flag != 0))
    }

    pub fn list_widget_ai_readable_overrides(&self) -> Result<HashMap<String, bool>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt =
            conn.prepare("SELECT widget_id, allow_ai_read FROM widget_context_permissions")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i32>(1)? != 0))
        })?;
        let mut out = HashMap::new();
        for row in rows {
            let (id, allowed) = row?;
            out.insert(id, allowed);
        }
        Ok(out)
    }

    pub fn list_canvases(&self) -> Result<Vec<CanvasInfo>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn
            .prepare("SELECT id, name, sort_order FROM canvases ORDER BY sort_order ASC, id ASC")?;
        let rows = stmt.query_map([], |r| {
            Ok(CanvasInfo {
                id: r.get(0)?,
                name: r.get(1)?,
                sort_order: r.get(2)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_canvas(&self, id: &str) -> Result<Option<CanvasInfo>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.query_row(
            "SELECT id, name, sort_order FROM canvases WHERE id = ?1",
            params![id],
            |r| {
                Ok(CanvasInfo {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    sort_order: r.get(2)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }
    pub fn create_canvas(&self, id: &str, name: &str) -> Result<CanvasInfo, BusError> {
        let clean_id = id.trim();
        let clean_name = name.trim();
        if clean_id.is_empty() {
            return Err(BusError::InvalidCanvas("canvas id cannot be empty".into()));
        }
        if clean_name.is_empty() {
            return Err(BusError::InvalidCanvas(
                "canvas name cannot be empty".into(),
            ));
        }

        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let next_order: i32 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM canvases",
            [],
            |r| r.get(0),
        )?;
        conn.execute(
            "INSERT INTO canvases (id, name, sort_order) VALUES (?1, ?2, ?3)",
            params![clean_id, clean_name, next_order],
        )?;
        Ok(CanvasInfo {
            id: clean_id.to_string(),
            name: clean_name.to_string(),
            sort_order: next_order,
        })
    }

    pub fn rename_canvas(&self, id: &str, name: &str) -> Result<bool, BusError> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err(BusError::InvalidCanvas(
                "canvas name cannot be empty".into(),
            ));
        }
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE canvases SET name = ?1 WHERE id = ?2",
            params![clean_name, id],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_canvas(&self, id: &str) -> Result<bool, BusError> {
        if id == DEFAULT_CANVAS_ID {
            return Err(BusError::InvalidCanvas(
                "cannot delete default canvas".into(),
            ));
        }
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM canvas_layout WHERE canvas_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM acp_timeline_items
             WHERE session_id IN (SELECT session_id FROM acp_sessions WHERE canvas_id = ?1)",
            params![id],
        )?;
        conn.execute("DELETE FROM acp_sessions WHERE canvas_id = ?1", params![id])?;
        let affected = conn.execute("DELETE FROM canvases WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn upsert_layout(&self, item: &CanvasLayoutItem) -> Result<(), BusError> {
        let canvas_id = if item.canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            item.canvas_id.as_str()
        };
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO canvas_layout (canvas_id, widget_id, x, y, w, h, visible, z_index, pinned)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(canvas_id, widget_id) DO UPDATE SET
               x = excluded.x,
               y = excluded.y,
               w = excluded.w,
               h = excluded.h,
               visible = excluded.visible,
               z_index = excluded.z_index,
               pinned = excluded.pinned",
            params![
                canvas_id,
                item.widget_id,
                item.x,
                item.y,
                item.w,
                item.h,
                i32::from(item.visible),
                item.z_index,
                i32::from(item.pinned)
            ],
        )?;
        Ok(())
    }

    pub fn list_layouts(&self) -> Result<Vec<CanvasLayoutItem>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT canvas_id, widget_id, x, y, w, h, visible, z_index, pinned
             FROM canvas_layout
             ORDER BY canvas_id ASC, z_index ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(CanvasLayoutItem {
                canvas_id: r.get(0)?,
                widget_id: r.get(1)?,
                x: r.get(2)?,
                y: r.get(3)?,
                w: r.get(4)?,
                h: r.get(5)?,
                visible: r.get::<_, i32>(6)? != 0,
                z_index: r.get(7)?,
                pinned: r.get::<_, i32>(8)? != 0,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn list_layouts_for_canvas(
        &self,
        canvas_id: &str,
    ) -> Result<Vec<CanvasLayoutItem>, BusError> {
        let cid = if canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            canvas_id
        };
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT canvas_id, widget_id, x, y, w, h, visible, z_index, pinned
             FROM canvas_layout
             WHERE canvas_id = ?1
             ORDER BY z_index ASC",
        )?;
        let rows = stmt.query_map(params![cid], |r| {
            Ok(CanvasLayoutItem {
                canvas_id: r.get(0)?,
                widget_id: r.get(1)?,
                x: r.get(2)?,
                y: r.get(3)?,
                w: r.get(4)?,
                h: r.get(5)?,
                visible: r.get::<_, i32>(6)? != 0,
                z_index: r.get(7)?,
                pinned: r.get::<_, i32>(8)? != 0,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn remove_layout_from_canvas(
        &self,
        canvas_id: &str,
        widget_id: &str,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "DELETE FROM canvas_layout WHERE canvas_id = ?1 AND widget_id = ?2",
            params![canvas_id, widget_id],
        )?;
        Ok(affected > 0)
    }

    fn row_to_acp_session(r: &rusqlite::Row<'_>) -> rusqlite::Result<AcpSessionCardRecord> {
        let args_raw: String = r.get(5)?;
        let args = serde_json::from_str::<Vec<String>>(&args_raw).unwrap_or_default();
        let status_raw: String = r.get(16)?;
        let status = AcpSessionStatus::parse(&status_raw).unwrap_or_default();
        let model_col: Option<String> = r.get(8)?;
        let model_id_col: Option<String> = r.get(18)?;
        let effective_model_id = model_id_col.or_else(|| model_col.clone());
        let effective_model = model_col.or_else(|| effective_model_id.clone());
        let archived_at: Option<i64> = r.get(23)?;
        let archived = r.get::<_, i32>(9)? != 0 || archived_at.is_some();
        let models_raw: String = r.get(19)?;
        let available_models =
            serde_json::from_str::<Vec<AcpModelOption>>(&models_raw).unwrap_or_default();
        let perm_raw: String = r.get(21)?;
        let permission_mode = AcpPermissionMode::parse(&perm_raw).unwrap_or_default();
        let timeline_raw: String = r.get(22)?;
        let timeline =
            serde_json::from_str::<Vec<AcpTimelineItem>>(&timeline_raw).unwrap_or_default();
        Ok(AcpSessionCardRecord {
            session_id: r.get(0)?,
            canvas_id: r.get(1)?,
            title: r.get(2)?,
            engine: r.get(3)?,
            command: r.get(4)?,
            args,
            cwd: r.get(6)?,
            remote_session_id: r.get(7)?,
            model: effective_model,
            parent_session_id: r.get(27)?,
            archived,
            x: r.get(10)?,
            y: r.get(11)?,
            w: r.get(12)?,
            h: r.get(13)?,
            visible: r.get::<_, i32>(14)? != 0,
            z_index: r.get(15)?,
            status,
            last_error: r.get(17)?,
            model_id: effective_model_id,
            available_models,
            model_switch_supported: r.get::<_, i32>(20)? != 0,
            permission_mode,
            timeline,
            archived_at,
            created_at: r.get(24)?,
            updated_at: r.get(25)?,
            pinned: r.get::<_, i32>(26)? != 0,
        })
    }

    const ACP_SESSION_COLUMNS: &'static str = "session_id, canvas_id, title, engine, command, args_json, cwd, remote_session_id, model, archived, x, y, w, h, visible, z_index, status, last_error, model_id, available_models_json, model_switch_supported, permission_mode, timeline_json, archived_at, created_at, updated_at, pinned, parent_session_id";

    pub fn upsert_acp_session(&self, record: &AcpSessionCardRecord) -> Result<(), BusError> {
        record.validate()?;
        let canvas_id = if record.canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            record.canvas_id.as_str()
        };
        let args_json = serde_json::to_string(&record.args)?;
        let available_models_json = serde_json::to_string(&record.available_models)?;
        let timeline_json = serde_json::to_string(&record.timeline)?;
        let effective_model_id = record.model_id.as_deref().or(record.model.as_deref());
        let effective_model = record.model.as_deref().or(record.model_id.as_deref());
        let effective_archived = record.archived || record.archived_at.is_some();
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO acp_sessions (
                session_id, canvas_id, title, engine, command, args_json, cwd,
                remote_session_id, model, archived,
                x, y, w, h, visible, z_index, status, last_error,
                model_id, available_models_json, model_switch_supported,
                permission_mode, timeline_json, archived_at,
                created_at, updated_at, pinned, parent_session_id
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28)
             ON CONFLICT(session_id) DO UPDATE SET
               canvas_id = excluded.canvas_id,
               title = excluded.title,
               engine = excluded.engine,
               command = excluded.command,
               args_json = excluded.args_json,
               cwd = excluded.cwd,
               remote_session_id = excluded.remote_session_id,
               model = excluded.model,
               parent_session_id = excluded.parent_session_id,
               archived = excluded.archived,
               x = excluded.x,
               y = excluded.y,
               w = excluded.w,
               h = excluded.h,
               visible = excluded.visible,
               z_index = excluded.z_index,
               pinned = excluded.pinned,
               status = excluded.status,
               last_error = excluded.last_error,
               model_id = excluded.model_id,
               available_models_json = excluded.available_models_json,
               model_switch_supported = excluded.model_switch_supported,
               permission_mode = excluded.permission_mode,
               timeline_json = excluded.timeline_json,
               archived_at = excluded.archived_at,
               updated_at = excluded.updated_at",
            params![
                record.session_id,
                canvas_id,
                record.title,
                record.engine,
                record.command,
                args_json,
                record.cwd,
                record.remote_session_id,
                effective_model,
                i32::from(effective_archived),
                record.x,
                record.y,
                record.w,
                record.h,
                i32::from(record.visible),
                record.z_index,
                record.status.as_str(),
                record.last_error,
                effective_model_id,
                available_models_json,
                i32::from(record.model_switch_supported),
                record.permission_mode.as_str(),
                timeline_json,
                record.archived_at,
                record.created_at,
                record.updated_at,
                i32::from(record.pinned),
                record.parent_session_id
            ],
        )?;
        Ok(())
    }

    pub fn get_acp_session(
        &self,
        session_id: &str,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let sql = format!(
            "SELECT {} FROM acp_sessions WHERE session_id = ?1",
            Self::ACP_SESSION_COLUMNS
        );
        conn.query_row(&sql, params![session_id], Self::row_to_acp_session)
            .optional()
            .map_err(Into::into)
    }

    pub fn list_acp_sessions(
        &self,
        canvas_id: Option<&str>,
    ) -> Result<Vec<AcpSessionCardRecord>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut out = Vec::new();
        match canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(cid) => {
                let sql = format!(
                    "SELECT {} FROM acp_sessions WHERE canvas_id = ?1 ORDER BY z_index ASC, created_at ASC",
                    Self::ACP_SESSION_COLUMNS
                );
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt.query_map(params![cid], Self::row_to_acp_session)?;
                for row in rows {
                    out.push(row?);
                }
            }
            None => {
                let sql = format!(
                    "SELECT {} FROM acp_sessions ORDER BY canvas_id ASC, z_index ASC, created_at ASC",
                    Self::ACP_SESSION_COLUMNS
                );
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt.query_map([], Self::row_to_acp_session)?;
                for row in rows {
                    out.push(row?);
                }
            }
        }
        Ok(out)
    }

    pub fn update_acp_session_layout(
        &self,
        layout: &CanvasLayoutItem,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let cid = if layout.canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            layout.canvas_id.as_str()
        };
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET canvas_id = ?1, x = ?2, y = ?3, w = ?4, h = ?5, visible = ?6, z_index = ?7, pinned = ?8, updated_at = ?9
             WHERE session_id = ?10",
            params![
                cid,
                layout.x,
                layout.y,
                layout.w,
                layout.h,
                i32::from(layout.visible),
                layout.z_index,
                i32::from(layout.pinned),
                updated_at,
                layout.widget_id
            ],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_status(
        &self,
        session_id: &str,
        status: AcpSessionStatus,
        last_error: Option<&str>,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET status = ?1, last_error = ?2, updated_at = ?3
             WHERE session_id = ?4",
            params![status.as_str(), last_error, updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_runtime_meta(
        &self,
        session_id: &str,
        remote_session_id: Option<&str>,
        model: Option<&str>,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET remote_session_id = COALESCE(?1, remote_session_id),
                 model = COALESCE(?2, model),
                 model_id = COALESCE(?2, model_id),
                 updated_at = MAX(updated_at, ?3)
             WHERE session_id = ?4",
            params![remote_session_id, model, updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn set_acp_session_archived(
        &self,
        session_id: &str,
        archived: bool,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET archived = ?1,
                 visible = CASE WHEN ?1 = 0 THEN 1 ELSE 0 END,
                 archived_at = CASE WHEN ?1 = 0 THEN NULL ELSE COALESCE(archived_at, ?2) END,
                 updated_at = MAX(updated_at, ?2)
             WHERE session_id = ?3",
            params![i32::from(archived), updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn touch_acp_session_updated_at(
        &self,
        session_id: &str,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET updated_at = MAX(updated_at, ?1)
             WHERE session_id = ?2",
            params![updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn upsert_acp_timeline_entry(
        &self,
        session_id: &str,
        entry: &AcpTimelineEntry,
    ) -> Result<(), BusError> {
        let kind = serde_json::to_string(&entry.kind)?;
        let item_json = serde_json::to_string(entry)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO acp_timeline_items (session_id, seq, item_id, kind, item_json, ts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(session_id, seq) DO UPDATE SET
               item_id = excluded.item_id,
               kind = excluded.kind,
               item_json = excluded.item_json,
               ts = excluded.ts",
            params![
                session_id,
                entry.seq as i64,
                entry.id,
                kind.trim_matches('"'),
                item_json,
                entry.ts
            ],
        )?;
        conn.execute(
            "UPDATE acp_sessions SET updated_at = MAX(updated_at, ?1) WHERE session_id = ?2",
            params![entry.ts, session_id],
        )?;
        Ok(())
    }

    pub fn list_acp_timeline_entries(
        &self,
        session_id: &str,
    ) -> Result<Vec<AcpTimelineEntry>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT item_json
             FROM acp_timeline_items
             WHERE session_id = ?1
             ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map(params![session_id], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row?;
            out.push(serde_json::from_str::<AcpTimelineEntry>(&raw)?);
        }
        Ok(out)
    }

    pub fn clear_acp_timeline(&self, session_id: &str) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "DELETE FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
        )?;
        Ok(affected)
    }

    pub fn delete_acp_session(&self, session_id: &str) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
        )?;
        let affected = conn.execute(
            "DELETE FROM acp_sessions WHERE session_id = ?1",
            params![session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_model(
        &self,
        session_id: &str,
        model_id: Option<&str>,
        available_models: &[AcpModelOption],
        model_switch_supported: bool,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let models_json = serde_json::to_string(available_models)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET model_id = ?1, model = COALESCE(?1, model), available_models_json = ?2, model_switch_supported = ?3, updated_at = ?4
             WHERE session_id = ?5",
            params![
                model_id,
                models_json,
                i32::from(model_switch_supported),
                updated_at,
                session_id
            ],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_permission_mode(
        &self,
        session_id: &str,
        permission_mode: AcpPermissionMode,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET permission_mode = ?1, updated_at = ?2
             WHERE session_id = ?3",
            params![permission_mode.as_str(), updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_remote_id(
        &self,
        session_id: &str,
        remote_session_id: Option<&str>,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET remote_session_id = ?1, updated_at = ?2
             WHERE session_id = ?3",
            params![remote_session_id, updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_timeline(
        &self,
        session_id: &str,
        timeline: &[AcpTimelineItem],
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let timeline_json = serde_json::to_string(timeline)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET timeline_json = ?1, updated_at = ?2
             WHERE session_id = ?3",
            params![timeline_json, updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn archive_acp_session(
        &self,
        session_id: &str,
        timeline: Option<&[AcpTimelineItem]>,
        archived_at: i64,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        let Some(mut record) = self.get_acp_session(session_id)? else {
            return Ok(None);
        };
        record.visible = false;
        record.archived = true;
        record.archived_at = Some(archived_at);
        if matches!(
            record.status,
            AcpSessionStatus::Running | AcpSessionStatus::Waiting
        ) {
            record.status = AcpSessionStatus::Idle;
        }
        if let Some(items) = timeline {
            record.timeline = items.to_vec();
        }
        record.updated_at = archived_at;
        self.upsert_acp_session(&record)?;
        Ok(Some(record))
    }

    pub fn restore_acp_session(
        &self,
        session_id: &str,
        fallback_canvas_id: Option<&str>,
        updated_at: i64,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        let Some(mut record) = self.get_acp_session(session_id)? else {
            return Ok(None);
        };
        let target_canvas = if self.get_canvas(&record.canvas_id)?.is_some() {
            record.canvas_id.clone()
        } else if let Some(fb) = fallback_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            if self.get_canvas(fb)?.is_some() {
                fb.to_string()
            } else {
                DEFAULT_CANVAS_ID.to_string()
            }
        } else {
            DEFAULT_CANVAS_ID.to_string()
        };
        let sibling_sessions = self.list_acp_sessions(Some(&target_canvas))?;
        let next_z = sibling_sessions
            .iter()
            .filter(|s| s.session_id != session_id && s.visible)
            .map(|s| s.z_index)
            .max()
            .unwrap_or(0)
            + 1;
        record.canvas_id = target_canvas;
        record.visible = true;
        record.archived = false;
        record.archived_at = None;
        record.z_index = next_z;
        if matches!(
            record.status,
            AcpSessionStatus::Running | AcpSessionStatus::Waiting
        ) {
            record.status = AcpSessionStatus::Idle;
        }
        record.updated_at = updated_at;
        self.upsert_acp_session(&record)?;
        Ok(Some(record))
    }

    pub fn load_acp_recent_cwds(&self) -> Result<Vec<String>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = ?1",
                params![ACP_RECENT_CWDS_KEY],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(json_str) => {
                Ok(serde_json::from_str::<Vec<String>>(&json_str).unwrap_or_default())
            }
            None => Ok(Vec::new()),
        }
    }

    fn save_acp_recent_cwds(&self, cwds: &[String], now_ms: i64) -> Result<(), BusError> {
        let value_json = serde_json::to_string(cwds)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![ACP_RECENT_CWDS_KEY, value_json, now_ms],
        )?;
        Ok(())
    }

    pub fn record_acp_recent_cwd(&self, cwd: &str, now_ms: i64) -> Result<Vec<String>, BusError> {
        let existing = self.load_acp_recent_cwds()?;
        let next = record_recent_cwd_list(existing, cwd, MAX_RECENT_ACP_CWDS);
        self.save_acp_recent_cwds(&next, now_ms)?;
        Ok(next)
    }

    pub fn remove_acp_recent_cwd(&self, cwd: &str, now_ms: i64) -> Result<Vec<String>, BusError> {
        let existing = self.load_acp_recent_cwds()?;
        let next = remove_recent_cwd_list(existing, cwd);
        self.save_acp_recent_cwds(&next, now_ms)?;
        Ok(next)
    }

    pub fn load_desktop_settings(&self) -> Result<DesktopSettings, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = ?1",
                params![DESKTOP_SETTINGS_KEY],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(json_str) => {
                let parsed: DesktopSettings = serde_json::from_str(&json_str)?;
                Ok(parsed.normalized().unwrap_or_default())
            }
            None => Ok(DesktopSettings::default()),
        }
    }

    pub fn save_desktop_settings(
        &self,
        settings: &DesktopSettings,
        now_ms: i64,
    ) -> Result<DesktopSettings, BusError> {
        let normalized = settings.clone().normalized()?;
        if self.get_canvas(&normalized.active_canvas_id)?.is_none() {
            return Err(BusError::InvalidCanvas(format!(
                "canvas '{}' does not exist",
                normalized.active_canvas_id
            )));
        }
        for dir in EdgeDirection::ALL {
            let cid = &normalized.edge_summon.slot(dir).canvas_id;
            if self.get_canvas(cid)?.is_none() {
                return Err(BusError::InvalidCanvas(format!(
                    "edge '{}' bound canvas '{}' does not exist",
                    dir.as_str(),
                    cid
                )));
            }
        }
        let value_json = serde_json::to_string(&normalized)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![DESKTOP_SETTINGS_KEY, value_json, now_ms],
        )?;
        Ok(normalized)
    }
    pub fn upsert_encrypted_secret(
        &self,
        key: &str,
        nonce: &[u8],
        ciphertext: &[u8],
        now_ms: i64,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO encrypted_secrets (key, nonce, ciphertext, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
               nonce = excluded.nonce,
               ciphertext = excluded.ciphertext,
               updated_at = excluded.updated_at",
            params![key, nonce, ciphertext, now_ms],
        )?;
        Ok(())
    }

    pub fn get_encrypted_secret(&self, key: &str) -> Result<Option<EncryptedSecretRow>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<EncryptedSecretRow> = conn
            .query_row(
                "SELECT nonce, ciphertext FROM encrypted_secrets WHERE key = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row)
    }

    pub fn delete_encrypted_secret(&self, key: &str) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected =
            conn.execute("DELETE FROM encrypted_secrets WHERE key = ?1", params![key])?;
        Ok(affected > 0)
    }

    pub fn list_secret_keys(&self) -> Result<Vec<String>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare("SELECT key FROM encrypted_secrets ORDER BY key ASC")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn list_notification_rules(&self) -> Result<Vec<NotificationRule>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn
            .prepare("SELECT rule_json FROM notification_rules ORDER BY created_at ASC, id ASC")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row?;
            out.push(serde_json::from_str::<NotificationRule>(&raw)?);
        }
        Ok(out)
    }

    pub fn get_notification_rule(&self, id: &str) -> Result<Option<NotificationRule>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT rule_json FROM notification_rules WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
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

    pub fn upsert_notification_rule(
        &self,
        rule: &NotificationRule,
        now_ms: i64,
    ) -> Result<NotificationRule, BusError> {
        let mut normalized = rule.clone().normalized()?;
        if normalized.id.is_empty() {
            normalized.id = format!("rule-{}", &Uuid::new_v4().simple().to_string()[..12]);
        }
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let existing_created: Option<i64> = conn
            .query_row(
                "SELECT created_at FROM notification_rules WHERE id = ?1",
                params![normalized.id],
                |r| r.get(0),
            )
            .optional()?;
        normalized.created_at = existing_created.unwrap_or(if normalized.created_at > 0 {
            normalized.created_at
        } else {
            now_ms
        });
        normalized.updated_at = now_ms;

        let rule_json = serde_json::to_string(&normalized)?;
        conn.execute(
            "INSERT INTO notification_rules (id, name, enabled, topic, rule_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               enabled = excluded.enabled,
               topic = excluded.topic,
               rule_json = excluded.rule_json,
               updated_at = excluded.updated_at",
            params![
                normalized.id,
                normalized.name,
                i32::from(normalized.enabled),
                normalized.topic,
                rule_json,
                normalized.created_at,
                normalized.updated_at
            ],
        )?;
        Ok(normalized)
    }

    pub fn set_notification_rule_enabled(
        &self,
        id: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT rule_json FROM notification_rules WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(json_str) = raw else {
            return Ok(false);
        };
        let mut rule: NotificationRule = serde_json::from_str(&json_str)?;
        rule.enabled = enabled;
        rule.updated_at = now_ms;
        let updated_json = serde_json::to_string(&rule)?;
        let affected = conn.execute(
            "UPDATE notification_rules SET enabled = ?1, rule_json = ?2, updated_at = ?3 WHERE id = ?4",
            params![i32::from(enabled), updated_json, now_ms, id],
        )?;
        Ok(affected > 0)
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

    pub fn delete_notification_rule(&self, id: &str) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM notification_rules WHERE id = ?1", params![id])?;
        let _ = conn.execute(
            "DELETE FROM notification_rule_dedup WHERE rule_id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }

    pub fn is_notification_dedup_active(
        &self,
        rule_id: &str,
        dedup_key: &str,
        now_ms: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let expires_at: Option<i64> = conn
            .query_row(
                "SELECT expires_at FROM notification_rule_dedup WHERE rule_id = ?1 AND dedup_key = ?2",
                params![rule_id, dedup_key],
                |r| r.get(0),
            )
            .optional()?;
        match expires_at {
            Some(exp) if exp > now_ms => Ok(true),
            Some(_) => {
                let _ = conn.execute(
                    "DELETE FROM notification_rule_dedup WHERE rule_id = ?1 AND dedup_key = ?2",
                    params![rule_id, dedup_key],
                );
                Ok(false)
            }
            None => Ok(false),
        }
    }

    pub fn record_notification_dedup_key(
        &self,
        rule_id: &str,
        dedup_key: &str,
        expires_at_ms: i64,
        now_ms: i64,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let _ = conn.execute(
            "DELETE FROM notification_rule_dedup WHERE expires_at <= ?1",
            params![now_ms],
        );
        conn.execute(
            "INSERT INTO notification_rule_dedup (rule_id, dedup_key, expires_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(rule_id, dedup_key) DO UPDATE SET
               expires_at = excluded.expires_at",
            params![rule_id, dedup_key, expires_at_ms],
        )?;
        Ok(())
    }

    pub fn update_notification_rule_last_fired(
        &self,
        id: &str,
        fired_at_ms: i64,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "UPDATE notification_rules SET last_fired_at = ?1 WHERE id = ?2",
            params![fired_at_ms, id],
        )?;
        Ok(())
    }

    pub fn load_notification_rule_last_fired(&self) -> Result<HashMap<String, i64>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, last_fired_at FROM notification_rules WHERE last_fired_at IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        let mut out = HashMap::new();
        for row in rows {
            let (id, ts) = row?;
            out.insert(id, ts);
        }
        Ok(out)
    }

    pub fn load_notification_settings(&self) -> Result<NotificationSettings, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = ?1",
                params![NOTIFICATION_SETTINGS_KEY],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(json_str) => {
                let parsed: NotificationSettings = serde_json::from_str(&json_str)?;
                Ok(parsed.normalized().unwrap_or_default())
            }
            None => Ok(NotificationSettings::default()),
        }
    }

    pub fn save_notification_settings(
        &self,
        settings: &NotificationSettings,
        now_ms: i64,
    ) -> Result<NotificationSettings, BusError> {
        let normalized = settings.clone().normalized()?;
        let value_json = serde_json::to_string(&normalized)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![NOTIFICATION_SETTINGS_KEY, value_json, now_ms],
        )?;
        Ok(normalized)
    }

    pub fn append_notification_history(
        &self,
        entry: &NotificationHistoryEntry,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let edge_str = entry.summon_edge.map(|d| d.as_str().to_string());
        conn.execute(
            "INSERT INTO notification_history (
                id, rule_id, rule_name, topic, title, body,
                highlight_widget_id, summon_edge, payload_preview,
                read, is_test, fired_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                entry.id,
                entry.rule_id,
                entry.rule_name,
                entry.topic,
                entry.title,
                entry.body,
                entry.highlight_widget_id,
                edge_str,
                entry.payload_preview,
                i32::from(entry.read),
                i32::from(entry.is_test),
                entry.fired_at
            ],
        )?;
        conn.execute(
            "DELETE FROM notification_history
             WHERE id NOT IN (
                 SELECT id FROM notification_history
                 ORDER BY fired_at DESC, rowid DESC
                 LIMIT ?1
             )",
            params![MAX_NOTIFICATION_HISTORY as i64],
        )?;
        Ok(())
    }

    pub fn list_notification_history(
        &self,
        limit: usize,
    ) -> Result<Vec<NotificationHistoryEntry>, BusError> {
        let capped = limit.clamp(1, MAX_NOTIFICATION_HISTORY) as i64;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, rule_id, rule_name, topic, title, body,
                    highlight_widget_id, summon_edge, payload_preview,
                    read, is_test, fired_at
             FROM notification_history
             ORDER BY fired_at DESC, rowid DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![capped], |r| {
            let edge_raw: Option<String> = r.get(7)?;
            Ok(NotificationHistoryEntry {
                id: r.get(0)?,
                rule_id: r.get(1)?,
                rule_name: r.get(2)?,
                topic: r.get(3)?,
                title: r.get(4)?,
                body: r.get(5)?,
                highlight_widget_id: r.get(6)?,
                summon_edge: edge_raw.as_deref().and_then(parse_edge_direction),
                payload_preview: r.get(8)?,
                read: r.get::<_, i32>(9)? != 0,
                is_test: r.get::<_, i32>(10)? != 0,
                fired_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn mark_notification_history_read(&self, id: Option<&str>) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = match id {
            Some(entry_id) => conn.execute(
                "UPDATE notification_history SET read = 1 WHERE id = ?1 AND read = 0",
                params![entry_id],
            )?,
            None => conn.execute(
                "UPDATE notification_history SET read = 1 WHERE read = 0",
                [],
            )?,
        };
        Ok(affected)
    }

    pub fn clear_notification_history(&self) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM notification_history", [])?;
        Ok(affected)
    }

    pub fn append_acp_routing_history(
        &self,
        entry: &AcpRoutingHistoryEntry,
    ) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO acp_routing_history (
                id, rule_id, rule_name, topic, source_widget_id,
                target_session_id, target_session_label, dedup_key,
                rendered_prompt_preview, status, error_message, routed_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                entry.id,
                entry.rule_id,
                entry.rule_name,
                entry.topic,
                entry.source_widget_id,
                entry.target_session_id,
                entry.target_session_label,
                entry.dedup_key,
                entry.rendered_prompt_preview,
                acp_route_status_str(entry.status),
                entry.error_message,
                entry.routed_at
            ],
        )?;
        conn.execute(
            "DELETE FROM acp_routing_history
             WHERE id NOT IN (
                 SELECT id FROM acp_routing_history
                 ORDER BY routed_at DESC, rowid DESC
                 LIMIT ?1
             )",
            params![MAX_ACP_ROUTING_HISTORY as i64],
        )?;
        Ok(())
    }

    pub fn update_acp_routing_history_status(
        &self,
        id: &str,
        status: AcpRouteStatus,
        error_message: Option<&str>,
        target_session_label: Option<&str>,
    ) -> Result<Option<AcpRoutingHistoryEntry>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let updated = conn.execute(
            "UPDATE acp_routing_history
             SET status = ?1,
                 error_message = ?2,
                 target_session_label = COALESCE(?3, target_session_label)
             WHERE id = ?4",
            params![
                acp_route_status_str(status),
                error_message,
                target_session_label,
                id
            ],
        )?;
        if updated == 0 {
            return Ok(None);
        }
        conn.query_row(
            "SELECT id, rule_id, rule_name, topic, source_widget_id,
                    target_session_id, target_session_label, dedup_key,
                    rendered_prompt_preview, status, error_message, routed_at
             FROM acp_routing_history
             WHERE id = ?1",
            params![id],
            |r| {
                let status_raw: String = r.get(9)?;
                Ok(AcpRoutingHistoryEntry {
                    id: r.get(0)?,
                    rule_id: r.get(1)?,
                    rule_name: r.get(2)?,
                    topic: r.get(3)?,
                    source_widget_id: r.get(4)?,
                    target_session_id: r.get(5)?,
                    target_session_label: r.get(6)?,
                    dedup_key: r.get(7)?,
                    rendered_prompt_preview: r.get(8)?,
                    status: parse_acp_route_status(&status_raw),
                    error_message: r.get(10)?,
                    routed_at: r.get(11)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_acp_routing_history(
        &self,
        limit: usize,
    ) -> Result<Vec<AcpRoutingHistoryEntry>, BusError> {
        let capped = limit.clamp(1, MAX_ACP_ROUTING_HISTORY) as i64;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, rule_id, rule_name, topic, source_widget_id,
                    target_session_id, target_session_label, dedup_key,
                    rendered_prompt_preview, status, error_message, routed_at
             FROM acp_routing_history
             ORDER BY routed_at DESC, rowid DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![capped], |r| {
            let status_raw: String = r.get(9)?;
            Ok(AcpRoutingHistoryEntry {
                id: r.get(0)?,
                rule_id: r.get(1)?,
                rule_name: r.get(2)?,
                topic: r.get(3)?,
                source_widget_id: r.get(4)?,
                target_session_id: r.get(5)?,
                target_session_label: r.get(6)?,
                dedup_key: r.get(7)?,
                rendered_prompt_preview: r.get(8)?,
                status: parse_acp_route_status(&status_raw),
                error_message: r.get(10)?,
                routed_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn clear_acp_routing_history(&self) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM acp_routing_history", [])?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use widget_pkg::{RendererKind, WidgetManifest, WidgetPermissions, WidgetSize};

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
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        }
    }

    #[test]
    fn migrates_legacy_canvas_layout_without_canvas_id_to_default_canvas() {
        let dir =
            std::env::temp_dir().join(format!("pulse-hub-legacy-migration-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("legacy.sqlite");
        let _ = std::fs::remove_file(&db_path);

        {
            let legacy_conn = Connection::open(&db_path).expect("open legacy db");
            legacy_conn
                .execute_batch(
                    "
                    CREATE TABLE canvas_layout (
                        widget_id TEXT PRIMARY KEY,
                        x REAL NOT NULL,
                        y REAL NOT NULL,
                        w INTEGER NOT NULL,
                        h INTEGER NOT NULL,
                        visible INTEGER NOT NULL DEFAULT 1,
                        z_index INTEGER NOT NULL DEFAULT 0
                    );
                    INSERT INTO canvas_layout (widget_id, x, y, w, h, visible, z_index)
                    VALUES ('com.pulsehub.pulse-radar', 42.0, 84.0, 340, 200, 1, 2);
                    ",
                )
                .expect("seed legacy schema");
        }

        let store = StateStore::open_file(&db_path).expect("open migrated store");
        let layouts = store
            .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
            .expect("list migrated layouts");
        assert_eq!(layouts.len(), 1);
        assert_eq!(layouts[0].canvas_id, DEFAULT_CANVAS_ID);
        assert_eq!(layouts[0].widget_id, "com.pulsehub.pulse-radar");
        assert_eq!(layouts[0].x, 42.0);
        assert_eq!(layouts[0].y, 84.0);
        assert!(!layouts[0].pinned);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_pre_pinned_canvas_layout_and_acp_sessions_and_persists_pinned_across_reopen() {
        let dir =
            std::env::temp_dir().join(format!("pulse-hub-pinned-migration-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("pre-pinned.sqlite");
        let _ = std::fs::remove_file(&db_path);

        {
            let legacy_conn = Connection::open(&db_path).expect("open legacy db");
            legacy_conn
                .execute_batch(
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
                        PRIMARY KEY (canvas_id, widget_id)
                    );
                    INSERT INTO canvas_layout (canvas_id, widget_id, x, y, w, h, visible, z_index)
                    VALUES ('default', 'com.pulsehub.agent-radar', 24.0, 80.0, 440, 480, 1, 3);
                    CREATE TABLE acp_sessions (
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
                    INSERT INTO acp_sessions (
                        session_id, canvas_id, title, engine, command, args_json, cwd,
                        x, y, w, h, visible, z_index, status, last_error, created_at, updated_at
                    ) VALUES (
                        'acp-legacy', 'default', 'Claude · repo', 'claude', NULL, '[]', '/tmp/repo',
                        80.0, 120.0, 360, 280, 1, 1, 'idle', NULL, 1000, 1000
                    );
                    ",
                )
                .expect("seed pre-pinned schema");
        }

        {
            let store = StateStore::open_file(&db_path).expect("open migrated store");
            let layouts = store
                .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
                .expect("list migrated layouts");
            assert_eq!(layouts.len(), 1);
            assert!(!layouts[0].pinned);

            let session = store
                .get_acp_session("acp-legacy")
                .expect("get acp")
                .expect("exists");
            assert!(!session.pinned);

            store
                .upsert_layout(&CanvasLayoutItem {
                    pinned: true,
                    ..layouts[0].clone()
                })
                .expect("pin layout");
            store
                .update_acp_session_layout(
                    &CanvasLayoutItem {
                        canvas_id: DEFAULT_CANVAS_ID.into(),
                        widget_id: "acp-legacy".into(),
                        x: 40.0,
                        y: 90.0,
                        w: 360,
                        h: 280,
                        visible: true,
                        z_index: 2,
                        pinned: true,
                    },
                    2000,
                )
                .expect("pin acp session");
        }

        let reopened = StateStore::open_file(&db_path).expect("reopen migrated store");
        let persisted_layout = reopened
            .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
            .expect("list reopened layouts");
        assert!(persisted_layout[0].pinned);
        assert_eq!(persisted_layout[0].x, 24.0);
        assert_eq!(persisted_layout[0].y, 80.0);

        let persisted_acp = reopened
            .get_acp_session("acp-legacy")
            .expect("get reopened acp")
            .expect("exists");
        assert!(persisted_acp.pinned);
        assert_eq!(persisted_acp.x, 40.0);
        assert_eq!(persisted_acp.y, 90.0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persists_desktop_settings_and_active_canvas_across_reopen() {
        let dir =
            std::env::temp_dir().join(format!("pulse-hub-settings-reopen-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("settings.sqlite");
        let _ = std::fs::remove_file(&db_path);

        {
            let store = StateStore::open_file(&db_path).expect("open store");
            store
                .create_canvas("focus", "专注雷达")
                .expect("create focus canvas");
            store
                .create_canvas("ops", "监控看板")
                .expect("create ops canvas");
            let mut settings = DesktopSettings {
                always_on_top: true,
                frameless_glass: true,
                global_hotkey_enabled: true,
                global_hotkey: "alt+space".into(),
                close_to_tray: true,
                active_canvas_id: "focus".into(),
                ..DesktopSettings::default()
            };
            settings.edge_summon.left.enabled = true;
            settings.edge_summon.left.hotkey = "cmdorctrl+alt+left".into();
            settings.edge_summon.left.canvas_id = "focus".into();
            settings.edge_summon.left.size_percent = 28;
            settings.edge_summon.left.auto_hide_on_blur = false;
            settings.edge_summon.right.enabled = true;
            settings.edge_summon.right.hotkey = "cmdorctrl+alt+right".into();
            settings.edge_summon.right.canvas_id = "ops".into();
            settings.edge_summon.right.size_percent = 40;
            settings.edge_summon.top.auto_adapt_layout = false;
            settings.max_active_html_sandboxes = 6;

            let saved = store
                .save_desktop_settings(&settings, 9999)
                .expect("save settings");
            assert!(saved.always_on_top);
            assert!(saved.frameless_glass);
            assert_eq!(saved.global_hotkey, "Alt+Space");
            assert_eq!(saved.active_canvas_id, "focus");
            assert!(saved.edge_summon.left.enabled);
            assert_eq!(
                saved.edge_summon.left.hotkey,
                "CommandOrControl+Alt+ArrowLeft"
            );
            assert_eq!(saved.edge_summon.left.canvas_id, "focus");
            assert_eq!(saved.edge_summon.left.size_percent, 28);
            assert!(!saved.edge_summon.left.auto_hide_on_blur);
            assert_eq!(saved.edge_summon.right.canvas_id, "ops");
            assert_eq!(saved.edge_summon.right.size_percent, 40);
            assert!(!saved.edge_summon.top.auto_adapt_layout);
        }

        let reopened = StateStore::open_file(&db_path).expect("reopen store");
        let loaded = reopened
            .load_desktop_settings()
            .expect("reload persisted settings");
        assert!(loaded.always_on_top);
        assert!(loaded.frameless_glass);
        assert!(loaded.global_hotkey_enabled);
        assert_eq!(loaded.global_hotkey, "Alt+Space");
        assert!(loaded.close_to_tray);
        assert_eq!(loaded.active_canvas_id, "focus");
        assert!(loaded.edge_summon.left.enabled);
        assert_eq!(
            loaded.edge_summon.left.hotkey,
            "CommandOrControl+Alt+ArrowLeft"
        );
        assert_eq!(loaded.edge_summon.left.canvas_id, "focus");
        assert_eq!(loaded.edge_summon.left.size_percent, 28);
        assert!(!loaded.edge_summon.left.auto_hide_on_blur);
        assert!(loaded.edge_summon.right.enabled);
        assert_eq!(loaded.edge_summon.right.canvas_id, "ops");
        assert_eq!(loaded.edge_summon.right.size_percent, 40);
        assert!(!loaded.edge_summon.top.auto_adapt_layout);
        assert_eq!(loaded.max_active_html_sandboxes, 6);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_canvas_holds_independent_card_sets_and_delete_preserves_widgets() {
        let store = StateStore::open_in_memory().expect("in-memory store");

        // Default canvas is auto-seeded
        let canvases = store.list_canvases().expect("list canvases");
        assert_eq!(canvases.len(), 1);
        assert_eq!(canvases[0].id, DEFAULT_CANVAS_ID);
        assert_eq!(canvases[0].name, "默认画布");

        // Create two custom canvases
        let dev = store
            .create_canvas("dev-ops", "开发监控")
            .expect("create dev canvas");
        let fin = store
            .create_canvas("finance", "行情看板")
            .expect("create finance canvas");
        assert!(dev.sort_order > 0);
        assert!(fin.sort_order > dev.sort_order);

        // Rename custom canvas
        assert!(store.rename_canvas("finance", "资产监控").expect("rename"));
        let canvases = store.list_canvases().expect("list canvases");
        assert_eq!(canvases.len(), 3);
        assert_eq!(canvases[2].name, "资产监控");

        // Install two widgets
        let w1 = sample_widget("com.pulsehub.w1", "Widget 1");
        let w2 = sample_widget("com.pulsehub.w2", "Widget 2");
        store.upsert_widget(&w1, 1000).expect("upsert w1");
        store.upsert_widget(&w2, 1001).expect("upsert w2");

        // Place w1 + w2 on default, only w2 (at different coords) on dev-ops
        store
            .upsert_layout(&CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "com.pulsehub.w1".into(),
                x: 60.0,
                y: 80.0,
                w: 300,
                h: 180,
                visible: true,
                z_index: 1,
                pinned: false,
            })
            .expect("layout default w1");
        store
            .upsert_layout(&CanvasLayoutItem {
                canvas_id: DEFAULT_CANVAS_ID.into(),
                widget_id: "com.pulsehub.w2".into(),
                x: 400.0,
                y: 80.0,
                w: 300,
                h: 180,
                visible: true,
                z_index: 2,
                pinned: false,
            })
            .expect("layout default w2");
        store
            .upsert_layout(&CanvasLayoutItem {
                canvas_id: "dev-ops".into(),
                widget_id: "com.pulsehub.w2".into(),
                x: 120.0,
                y: 140.0,
                w: 360,
                h: 220,
                visible: true,
                z_index: 1,
                pinned: false,
            })
            .expect("layout dev-ops w2");

        let default_layouts = store
            .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
            .expect("default layouts");
        assert_eq!(default_layouts.len(), 2);

        let dev_layouts = store
            .list_layouts_for_canvas("dev-ops")
            .expect("dev layouts");
        assert_eq!(dev_layouts.len(), 1);
        assert_eq!(dev_layouts[0].widget_id, "com.pulsehub.w2");
        assert_eq!(dev_layouts[0].x, 120.0);

        let fin_layouts = store
            .list_layouts_for_canvas("finance")
            .expect("finance layouts");
        assert!(fin_layouts.is_empty());

        // Removing w2 from default canvas does NOT affect dev-ops or widget package
        assert!(store
            .remove_layout_from_canvas(DEFAULT_CANVAS_ID, "com.pulsehub.w2")
            .expect("remove from default"));
        assert_eq!(
            store
                .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
                .expect("default after remove")
                .len(),
            1
        );
        assert_eq!(
            store
                .list_layouts_for_canvas("dev-ops")
                .expect("dev still has w2")
                .len(),
            1
        );
        assert!(store
            .get_widget("com.pulsehub.w2")
            .expect("get w2")
            .is_some());

        // Deleting default canvas is forbidden
        assert!(matches!(
            store.delete_canvas(DEFAULT_CANVAS_ID),
            Err(BusError::InvalidCanvas(_))
        ));

        // Deleting dev-ops cleans its layouts without deleting the widget packages
        assert!(store.delete_canvas("dev-ops").expect("delete dev-ops"));
        assert!(store
            .list_layouts_for_canvas("dev-ops")
            .expect("dev layouts cleared")
            .is_empty());
        assert_eq!(store.list_widgets().expect("widgets intact").len(), 2);
        assert_eq!(
            store
                .list_layouts_for_canvas(DEFAULT_CANVAS_ID)
                .expect("default intact")
                .len(),
            1
        );
    }

    #[test]
    fn migrates_legacy_widgets_table_without_view_html_column() {
        let dir = std::env::temp_dir().join(format!(
            "pulse-hub-legacy-widgets-migration-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("legacy-widgets.sqlite");
        let _ = std::fs::remove_file(&db_path);

        {
            let legacy_conn = Connection::open(&db_path).expect("open legacy db");
            legacy_conn
                .execute_batch(
                    "
                    CREATE TABLE widgets (
                        id TEXT PRIMARY KEY,
                        manifest_json TEXT NOT NULL,
                        logic_js TEXT,
                        view_js TEXT NOT NULL,
                        updated_at INTEGER NOT NULL
                    );
                    ",
                )
                .expect("create legacy widgets table");
        }

        let store = StateStore::open_file(&db_path).expect("open migrated store");
        let html_pkg = WidgetPackage {
            manifest: WidgetManifest {
                schema_version: "1.0".into(),
                id: "com.pulsehub.html-migrated".into(),
                name: "HTML Migrated".into(),
                version: "0.1.0".into(),
                author: "test".into(),
                renderer: RendererKind::HtmlSandbox,
                default_size: WidgetSize { w: 340, h: 220 },
                topics: vec![],
                sources: vec![],
                permissions: WidgetPermissions::default(),
                config_schema: json!({}),
                actions: vec![],
                notification_presets: vec![],
                i18n: None,
                allow_ai_read: true,
                default_pinned: false,
            },
            logic_js: None,
            view_js: String::new(),
            view_html: Some("<div>Migrated HTML Sandbox</div>".into()),
        };
        store
            .upsert_widget(&html_pkg, 4242)
            .expect("upsert html-sandbox package");
        let loaded = store
            .get_widget("com.pulsehub.html-migrated")
            .expect("get widget")
            .expect("exists");
        assert_eq!(loaded, html_pkg);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn acp_session_cards_persist_per_canvas_and_clean_on_canvas_delete() {
        let store = StateStore::open_in_memory().expect("store");
        store.create_canvas("proj-b", "Project B").expect("canvas");

        let card_a = AcpSessionCardRecord {
            session_id: "acp-a".into(),
            canvas_id: DEFAULT_CANVAS_ID.into(),
            title: "Claude · pulse-hub".into(),
            engine: "claude".into(),
            command: None,
            args: vec![],
            cwd: "/tmp/pulse-hub".into(),
            remote_session_id: None,
            model: Some("claude-sonnet-4-5".into()),
            parent_session_id: None,
            archived: false,
            x: 60.0,
            y: 80.0,
            w: 360,
            h: 280,
            visible: true,
            z_index: 1,
            pinned: false,
            status: AcpSessionStatus::Idle,
            last_error: None,
            model_id: None,
            available_models: vec![],
            model_switch_supported: true,
            permission_mode: AcpPermissionMode::Ask,
            timeline: vec![],
            archived_at: None,
            created_at: 1000,
            updated_at: 1000,
        };
        let card_b = AcpSessionCardRecord {
            session_id: "acp-b".into(),
            canvas_id: "proj-b".into(),
            title: "Codex · api".into(),
            engine: "codex".into(),
            command: Some("codex-acp".into()),
            args: vec!["--flag".into()],
            cwd: "/tmp/api".into(),
            remote_session_id: Some("remote-codex-1".into()),
            model: Some("gpt-5-codex".into()),
            parent_session_id: Some("acp-a".into()),
            archived: false,
            x: 120.0,
            y: 140.0,
            w: 380,
            h: 300,
            visible: true,
            z_index: 2,
            pinned: true,
            status: AcpSessionStatus::Waiting,
            last_error: None,
            model_id: Some("gpt-5-codex".into()),
            available_models: vec![],
            model_switch_supported: true,
            permission_mode: AcpPermissionMode::Ask,
            timeline: vec![],
            archived_at: None,
            created_at: 1100,
            updated_at: 1100,
        };

        store.upsert_acp_session(&card_a).expect("upsert a");
        store.upsert_acp_session(&card_b).expect("upsert b");

        assert_eq!(
            store
                .list_acp_sessions(Some(DEFAULT_CANVAS_ID))
                .expect("list default")
                .len(),
            1
        );
        assert_eq!(
            store
                .list_acp_sessions(Some("proj-b"))
                .expect("list proj-b")
                .len(),
            1
        );
        assert_eq!(store.list_acp_sessions(None).expect("list all").len(), 2);

        assert!(store
            .update_acp_session_layout(
                &CanvasLayoutItem {
                    canvas_id: DEFAULT_CANVAS_ID.into(),
                    widget_id: "acp-a".into(),
                    x: 200.0,
                    y: 220.0,
                    w: 400,
                    h: 320,
                    visible: true,
                    z_index: 5,
                    pinned: true,
                },
                2000
            )
            .expect("update layout"));
        let reloaded_a = store
            .get_acp_session("acp-a")
            .expect("get a")
            .expect("exists");
        assert_eq!(reloaded_a.x, 200.0);
        assert_eq!(reloaded_a.w, 400);
        assert_eq!(reloaded_a.z_index, 5);
        assert!(reloaded_a.pinned);

        assert!(store
            .update_acp_session_status("acp-a", AcpSessionStatus::Error, Some("boom"), 2500)
            .expect("update status"));
        let err_a = store
            .get_acp_session("acp-a")
            .expect("get a")
            .expect("exists");
        assert_eq!(err_a.status, AcpSessionStatus::Error);
        assert_eq!(err_a.last_error.as_deref(), Some("boom"));

        assert!(store.delete_canvas("proj-b").expect("delete canvas"));
        assert!(store.get_acp_session("acp-b").expect("get b").is_none());
        assert!(store.get_acp_session("acp-a").expect("get a").is_some());
        assert_eq!(reloaded_a.model.as_deref(), Some("claude-sonnet-4-5"));

        store
            .upsert_acp_timeline_entry(
                "acp-a",
                &AcpTimelineEntry {
                    id: "m-1".into(),
                    seq: 1,
                    kind: widget_pkg::AcpTimelineMessageKind::User,
                    text: Some("hello".into()),
                    tool_call_id: None,
                    title: None,
                    status: None,
                    tool_kind: None,
                    detail: None,
                    raw_input: None,
                    raw_output: None,
                    locations: vec![],
                    request_id: None,
                    options: vec![],
                    decision: None,
                    error_summary: None,
                    prompt_id: Some("p-1".into()),
                    source: Some(widget_pkg::AcpDispatchSource {
                        kind: "mcp_send".into(),
                        session_id: Some("acp-parent".into()),
                        label: None,
                    }),
                    ts: 1000,
                },
            )
            .expect("insert msg");
        store
            .upsert_acp_timeline_entry(
                "acp-a",
                &AcpTimelineEntry {
                    id: "m-2".into(),
                    seq: 2,
                    kind: widget_pkg::AcpTimelineMessageKind::Assistant,
                    text: Some("hi".into()),
                    tool_call_id: None,
                    title: None,
                    status: None,
                    tool_kind: None,
                    detail: None,
                    raw_input: None,
                    raw_output: None,
                    locations: vec![],
                    request_id: None,
                    options: vec![],
                    decision: None,
                    error_summary: None,
                    prompt_id: None,
                    source: None,
                    ts: 1005,
                },
            )
            .expect("insert msg 2");
        let msgs = store.list_acp_timeline_entries("acp-a").expect("list msgs");
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].text.as_deref(), Some("hello"));
        assert_eq!(
            msgs[0]
                .source
                .as_ref()
                .and_then(|s| s.session_id.as_deref()),
            Some("acp-parent")
        );
        assert!(store.delete_acp_session("acp-a").expect("delete acp-a"));
        assert!(store
            .list_acp_timeline_entries("acp-a")
            .expect("list empty")
            .is_empty());
    }

    #[test]
    fn migrates_legacy_acp_sessions_and_persists_archive_restore_and_recent_cwds() {
        let dir =
            std::env::temp_dir().join(format!("pulse-hub-acp-migration-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("legacy-acp.sqlite");
        let _ = std::fs::remove_file(&db_path);

        {
            let legacy_conn = Connection::open(&db_path).expect("open legacy db");
            legacy_conn
                .execute_batch(
                    "
                    CREATE TABLE acp_sessions (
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
                    INSERT INTO acp_sessions (
                        session_id, canvas_id, title, engine, cwd, x, y, w, h, created_at, updated_at
                    ) VALUES ('legacy-1', 'default', 'Claude · app', 'claude', '/tmp/app', 80.0, 120.0, 360, 280, 100, 100);
                    ",
                )
                .expect("seed legacy acp_sessions");
        }

        let store = StateStore::open_file(&db_path).expect("open migrated store");
        let loaded = store
            .get_acp_session("legacy-1")
            .expect("get legacy")
            .expect("legacy exists");
        assert!(loaded.visible);
        assert_eq!(loaded.permission_mode, AcpPermissionMode::Ask);
        assert!(loaded.model_switch_supported);
        assert!(loaded.timeline.is_empty());

        let models = vec![AcpModelOption {
            model_id: "sonnet-4".into(),
            name: "Sonnet 4".into(),
            description: None,
        }];
        assert!(store
            .update_acp_session_model("legacy-1", Some("sonnet-4"), &models, true, 200)
            .expect("update model"));
        assert!(store
            .update_acp_session_permission_mode("legacy-1", AcpPermissionMode::ReadOnly, 210)
            .expect("update perm mode"));
        assert!(store
            .update_acp_session_remote_id("legacy-1", Some("rem-abc"), 220)
            .expect("update remote id"));

        let items = vec![
            AcpTimelineItem::User {
                id: "u-1".into(),
                text: "Check tests".into(),
                ts: 221,
            },
            AcpTimelineItem::Assistant {
                id: "a-1".into(),
                text: "All green".into(),
                ts: 222,
            },
        ];
        let archived = store
            .archive_acp_session("legacy-1", Some(&items), 300)
            .expect("archive")
            .expect("archived row");
        assert!(!archived.visible);
        assert!(archived.archived);
        assert_eq!(archived.archived_at, Some(300));
        assert_eq!(archived.timeline.len(), 2);
        assert_eq!(archived.model_id.as_deref(), Some("sonnet-4"));
        assert_eq!(archived.model.as_deref(), Some("sonnet-4"));
        assert_eq!(archived.permission_mode, AcpPermissionMode::ReadOnly);
        assert_eq!(archived.remote_session_id.as_deref(), Some("rem-abc"));

        let restored = store
            .restore_acp_session("legacy-1", None, 400)
            .expect("restore")
            .expect("restored row");
        assert!(restored.visible);
        assert!(!restored.archived);
        assert_eq!(restored.archived_at, None);
        assert_eq!(restored.x, 80.0);
        assert_eq!(restored.y, 120.0);
        assert_eq!(restored.timeline.len(), 2);

        let cwds1 = store
            .record_acp_recent_cwd("/tmp/repo-a/", 500)
            .expect("record a");
        let cwds2 = store
            .record_acp_recent_cwd("/tmp/repo-b", 501)
            .expect("record b");
        let cwds3 = store
            .record_acp_recent_cwd("/tmp/repo-a", 502)
            .expect("re-record a");
        assert_eq!(cwds1, vec!["/tmp/repo-a"]);
        assert_eq!(cwds2, vec!["/tmp/repo-b", "/tmp/repo-a"]);
        assert_eq!(cwds3, vec!["/tmp/repo-a", "/tmp/repo-b"]);

        let cwds4 = store
            .remove_acp_recent_cwd("/tmp/repo-b", 503)
            .expect("remove b");
        assert_eq!(cwds4, vec!["/tmp/repo-a"]);
        assert_eq!(
            store.load_acp_recent_cwds().expect("reload cwds"),
            vec!["/tmp/repo-a"]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_legacy_acp_sessions_table_and_persists_timeline_items() {
        let dir = std::env::temp_dir().join(format!(
            "pulse-hub-legacy-acp-migration-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("legacy-acp.sqlite");
        let _ = std::fs::remove_file(&db_path);

        {
            let legacy_conn = Connection::open(&db_path).expect("open legacy db");
            legacy_conn
                .execute_batch(
                    "
                    CREATE TABLE acp_sessions (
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
                    INSERT INTO acp_sessions (
                        session_id, canvas_id, title, engine, command, args_json, cwd,
                        x, y, w, h, visible, z_index, status, last_error, created_at, updated_at
                    ) VALUES (
                        'acp-legacy', 'default', 'Claude · legacy', 'claude', NULL, '[]', '/tmp/legacy',
                        60.0, 80.0, 360, 280, 1, 1, 'done', NULL, 1000, 1200
                    );
                    ",
                )
                .expect("seed legacy acp_sessions");
        }

        let store = StateStore::open_file(&db_path).expect("open migrated store");
        let migrated = store
            .get_acp_session("acp-legacy")
            .expect("query migrated")
            .expect("exists");
        assert_eq!(migrated.remote_session_id, None);
        assert_eq!(migrated.model, None);
        assert!(!migrated.archived);

        assert!(store
            .update_acp_session_runtime_meta(
                "acp-legacy",
                Some("remote-99"),
                Some("claude-sonnet"),
                2000
            )
            .expect("update meta"));
        assert!(store
            .set_acp_session_archived("acp-legacy", true, 2100)
            .expect("archive"));
        let updated = store
            .get_acp_session("acp-legacy")
            .expect("get updated")
            .expect("exists");
        assert_eq!(updated.remote_session_id.as_deref(), Some("remote-99"));
        assert_eq!(updated.model.as_deref(), Some("claude-sonnet"));
        assert!(updated.archived);
        assert_eq!(updated.updated_at, 2100);

        let entry = AcpTimelineEntry {
            id: "u-1".into(),
            seq: 1,
            kind: widget_pkg::AcpTimelineMessageKind::User,
            text: Some("Check status".into()),
            tool_call_id: None,
            title: None,
            status: None,
            tool_kind: None,
            detail: None,
            raw_input: None,
            raw_output: None,
            locations: vec![],
            request_id: None,
            options: vec![],
            decision: None,
            error_summary: None,
            prompt_id: None,
            source: None,
            ts: 2200,
        };
        store
            .upsert_acp_timeline_entry("acp-legacy", &entry)
            .expect("upsert timeline");
        let timeline = store
            .list_acp_timeline_entries("acp-legacy")
            .expect("list timeline");
        assert_eq!(timeline, vec![entry]);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
