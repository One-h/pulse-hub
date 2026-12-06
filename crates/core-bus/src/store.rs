use crate::error::BusError;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::path::Path;
use std::sync::{Arc, Mutex};
use widget_pkg::{CanvasLayoutItem, WidgetConfigRecord, WidgetPackage, WidgetStateRecord};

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
            CREATE TABLE IF NOT EXISTS canvas_layout (
                widget_id TEXT PRIMARY KEY,
                x REAL NOT NULL,
                y REAL NOT NULL,
                w INTEGER NOT NULL,
                h INTEGER NOT NULL,
                visible INTEGER NOT NULL DEFAULT 1,
                z_index INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS encrypted_secrets (
                key TEXT PRIMARY KEY,
                nonce BLOB NOT NULL,
                ciphertext BLOB NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )?;
        Ok(())
    }

    pub fn upsert_widget(&self, pkg: &WidgetPackage, now_ms: i64) -> Result<(), BusError> {
        pkg.validate()?;
        let manifest_json = serde_json::to_string(&pkg.manifest)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO widgets (id, manifest_json, logic_js, view_js, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               manifest_json = excluded.manifest_json,
               logic_js = excluded.logic_js,
               view_js = excluded.view_js,
               updated_at = excluded.updated_at",
            params![
                pkg.manifest.id,
                manifest_json,
                pkg.logic_js,
                pkg.view_js,
                now_ms
            ],
        )?;
        Ok(())
    }

    pub fn get_widget(&self, id: &str) -> Result<Option<WidgetPackage>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let row: Option<(String, Option<String>, String)> = conn
            .query_row(
                "SELECT manifest_json, logic_js, view_js FROM widgets WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        match row {
            Some((manifest_json, logic_js, view_js)) => Ok(Some(WidgetPackage {
                manifest: serde_json::from_str(&manifest_json)?,
                logic_js,
                view_js,
            })),
            None => Ok(None),
        }
    }

    pub fn list_widgets(&self) -> Result<Vec<WidgetPackage>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT manifest_json, logic_js, view_js FROM widgets ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;

        let mut out = Vec::new();
        for row in rows {
            let (manifest_json, logic_js, view_js) = row?;
            out.push(WidgetPackage {
                manifest: serde_json::from_str(&manifest_json)?,
                logic_js,
                view_js,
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

    pub fn upsert_layout(&self, item: &CanvasLayoutItem) -> Result<(), BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO canvas_layout (widget_id, x, y, w, h, visible, z_index)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(widget_id) DO UPDATE SET
               x = excluded.x,
               y = excluded.y,
               w = excluded.w,
               h = excluded.h,
               visible = excluded.visible,
               z_index = excluded.z_index",
            params![
                item.widget_id,
                item.x,
                item.y,
                item.w,
                item.h,
                i32::from(item.visible),
                item.z_index
            ],
        )?;
        Ok(())
    }

    pub fn list_layouts(&self) -> Result<Vec<CanvasLayoutItem>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT widget_id, x, y, w, h, visible, z_index FROM canvas_layout ORDER BY z_index ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(CanvasLayoutItem {
                widget_id: r.get(0)?,
                x: r.get(1)?,
                y: r.get(2)?,
                w: r.get(3)?,
                h: r.get(4)?,
                visible: r.get::<_, i32>(5)? != 0,
                z_index: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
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
}
