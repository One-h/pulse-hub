use super::StateStore;
use crate::error::BusError;
use rusqlite::{params, OptionalExtension};
use serde_json::Value;
use std::collections::HashMap;
use widget_pkg::{WidgetConfigRecord, WidgetPackage, WidgetStateRecord};

impl StateStore {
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
        let artifact_id: Option<String> = conn
            .query_row(
                "SELECT manifest_json FROM widgets WHERE id = ?1",
                params![id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|raw| serde_json::from_str::<widget_pkg::WidgetManifest>(&raw).ok())
            .and_then(|m| m.artifact)
            .map(|a| a.artifact_id);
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
        if let Some(aid) = artifact_id {
            conn.execute(
                "DELETE FROM artifact_graph_ops WHERE artifact_id = ?1",
                params![aid],
            )?;
            conn.execute(
                "DELETE FROM artifact_graph_branches WHERE artifact_id = ?1",
                params![aid],
            )?;
        }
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
}
