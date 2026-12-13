pub mod zones;

pub use zones::validate_canvas_zone_color;

use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::canvas::{CanvasInfo, CanvasLayoutItem, CanvasViewport, DEFAULT_CANVAS_ID};
use hub_contracts::desktop::{DesktopSettings, EdgeDirection, ResolvedLocale};
use rusqlite::{params, OptionalExtension};
use std::collections::HashMap;
use widget_pkg::WidgetManifest;

const DESKTOP_SETTINGS_KEY: &str = "desktop_settings";
const ARTIFACT_WIDGET_ID_PREFIX: &str = "com.pulsehub.artifact.";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CanvasDeleteOutcome {
    pub deleted: bool,
    pub deleted_session_ids: Vec<String>,
    pub deleted_artifact_widget_ids: Vec<String>,
}

impl StateStore {
    pub fn list_canvases(&self) -> Result<Vec<CanvasInfo>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn get_canvas(&self, id: &str) -> Result<Option<CanvasInfo>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn create_canvas(&self, id: &str, name: &str) -> Result<CanvasInfo, StoreError> {
        let clean_id = id.trim();
        let clean_name = name.trim();
        if clean_id.is_empty() {
            return Err(StoreError::InvalidCanvas(
                "canvas id cannot be empty".into(),
            ));
        }
        if clean_name.is_empty() {
            return Err(StoreError::InvalidCanvas(
                "canvas name cannot be empty".into(),
            ));
        }

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn rename_canvas(&self, id: &str, name: &str) -> Result<bool, StoreError> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err(StoreError::InvalidCanvas(
                "canvas name cannot be empty".into(),
            ));
        }
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE canvases SET name = ?1 WHERE id = ?2",
            params![clean_name, id],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_canvas(&self, id: &str) -> Result<bool, StoreError> {
        Ok(self.delete_canvas_with_cleanup(id)?.deleted)
    }

    pub fn delete_canvas_with_cleanup(&self, id: &str) -> Result<CanvasDeleteOutcome, StoreError> {
        if id == DEFAULT_CANVAS_ID {
            return Err(StoreError::InvalidCanvas(
                "cannot delete default canvas".into(),
            ));
        }
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;

        let exists = tx
            .query_row("SELECT 1 FROM canvases WHERE id = ?1", params![id], |r| {
                r.get::<_, i32>(0)
            })
            .optional()?
            .is_some();
        if !exists {
            return Ok(CanvasDeleteOutcome::default());
        }

        let deleted_session_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT session_id
                 FROM acp_sessions
                 WHERE canvas_id = ?1 AND session_id != 'acp-drawer'
                 ORDER BY session_id ASC",
            )?;
            let rows = stmt.query_map(params![id], |r| r.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };

        // Identify deliverable artifact cards (`com.pulsehub.artifact.*`) that were placed on the
        // deleted canvas and do not appear in any other canvas layout.
        let exclusive_artifacts: Vec<(String, Option<String>)> = {
            let mut stmt = tx.prepare(
                "SELECT w.id, w.manifest_json
                 FROM widgets w
                 WHERE w.id LIKE 'com.pulsehub.artifact.%'
                   AND EXISTS (
                       SELECT 1 FROM canvas_layout cl
                       WHERE cl.canvas_id = ?1 AND cl.widget_id = w.id
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM canvas_layout cl2
                       WHERE cl2.canvas_id != ?1 AND cl2.widget_id = w.id
                   )
                 ORDER BY w.id ASC",
            )?;
            let rows = stmt.query_map(params![id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (widget_id, manifest_json) = row?;
                let artifact_id = serde_json::from_str::<WidgetManifest>(&manifest_json)
                    .ok()
                    .and_then(|m| m.artifact)
                    .map(|a| a.artifact_id)
                    .or_else(|| {
                        widget_id
                            .strip_prefix(ARTIFACT_WIDGET_ID_PREFIX)
                            .map(ToString::to_string)
                    });
                out.push((widget_id, artifact_id));
            }
            out
        };

        tx.execute(
            "DELETE FROM canvas_layout WHERE canvas_id = ?1",
            params![id],
        )?;

        let mut deleted_artifact_widget_ids = Vec::with_capacity(exclusive_artifacts.len());
        for (widget_id, artifact_id) in exclusive_artifacts {
            tx.execute("DELETE FROM widgets WHERE id = ?1", params![widget_id])?;
            tx.execute(
                "DELETE FROM widget_states WHERE widget_id = ?1",
                params![widget_id],
            )?;
            tx.execute(
                "DELETE FROM widget_configs WHERE widget_id = ?1",
                params![widget_id],
            )?;
            tx.execute(
                "DELETE FROM widget_context_permissions WHERE widget_id = ?1",
                params![widget_id],
            )?;
            if let Some(aid) = artifact_id {
                tx.execute(
                    "DELETE FROM artifact_graph_ops WHERE artifact_id = ?1",
                    params![aid],
                )?;
                tx.execute(
                    "DELETE FROM artifact_graph_branches WHERE artifact_id = ?1",
                    params![aid],
                )?;
                tx.execute(
                    "DELETE FROM artifact_rich_steps WHERE artifact_id = ?1",
                    params![aid],
                )?;
            }
            deleted_artifact_widget_ids.push(widget_id);
        }

        tx.execute(
            "DELETE FROM acp_timeline_items
             WHERE session_id IN (
                 SELECT session_id FROM acp_sessions WHERE canvas_id = ?1 AND session_id != 'acp-drawer'
             )",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM acp_sessions WHERE canvas_id = ?1 AND session_id != 'acp-drawer'",
            params![id],
        )?;
        tx.execute(
            "UPDATE acp_sessions SET canvas_id = ?1 WHERE canvas_id = ?2 AND session_id = 'acp-drawer'",
            params![DEFAULT_CANVAS_ID, id],
        )?;
        tx.execute(
            "DELETE FROM canvas_viewports WHERE canvas_id = ?1",
            params![id],
        )?;
        tx.execute("DELETE FROM canvas_zones WHERE canvas_id = ?1", params![id])?;
        let affected = tx.execute("DELETE FROM canvases WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(CanvasDeleteOutcome {
            deleted: affected > 0,
            deleted_session_ids,
            deleted_artifact_widget_ids,
        })
    }

    pub fn upsert_layout(&self, item: &CanvasLayoutItem) -> Result<(), StoreError> {
        let canvas_id = if item.canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            item.canvas_id.as_str()
        };
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn list_layouts(&self) -> Result<Vec<CanvasLayoutItem>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
    ) -> Result<Vec<CanvasLayoutItem>, StoreError> {
        let cid = if canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            canvas_id
        };
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "DELETE FROM canvas_layout WHERE canvas_id = ?1 AND widget_id = ?2",
            params![canvas_id, widget_id],
        )?;
        Ok(affected > 0)
    }

    pub fn load_desktop_settings(&self) -> Result<DesktopSettings, StoreError> {
        self.load_desktop_settings_with(|| ResolvedLocale::EnUs)
    }

    pub fn load_desktop_settings_with<F>(
        &self,
        system_fallback: F,
    ) -> Result<DesktopSettings, StoreError>
    where
        F: FnOnce() -> ResolvedLocale,
    {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
                Ok(parsed.normalized_with(system_fallback).unwrap_or_default())
            }
            None => Ok(DesktopSettings::default()),
        }
    }

    pub fn save_desktop_settings(
        &self,
        settings: &DesktopSettings,
        now_ms: i64,
    ) -> Result<DesktopSettings, StoreError> {
        self.save_desktop_settings_with(settings, now_ms, || ResolvedLocale::EnUs)
    }

    pub fn save_desktop_settings_with<F>(
        &self,
        settings: &DesktopSettings,
        now_ms: i64,
        system_fallback: F,
    ) -> Result<DesktopSettings, StoreError>
    where
        F: FnOnce() -> ResolvedLocale,
    {
        let normalized = settings.clone().normalized_with(system_fallback)?;
        if self.get_canvas(&normalized.active_canvas_id)?.is_none() {
            return Err(StoreError::InvalidCanvas(format!(
                "canvas '{}' does not exist",
                normalized.active_canvas_id
            )));
        }
        for dir in EdgeDirection::ALL {
            let cid = &normalized.edge_summon.slot(dir).canvas_id;
            if self.get_canvas(cid)?.is_none() {
                return Err(StoreError::InvalidCanvas(format!(
                    "edge '{}' bound canvas '{}' does not exist",
                    dir.as_str(),
                    cid
                )));
            }
        }
        let value_json = serde_json::to_string(&normalized)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn get_canvas_viewport(
        &self,
        canvas_id: &str,
    ) -> Result<Option<CanvasViewport>, StoreError> {
        let clean_id = if canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            canvas_id.trim()
        };
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let row: Option<(f64, f64, f64)> = conn
            .query_row(
                "SELECT offset_x, offset_y, scale FROM canvas_viewports WHERE canvas_id = ?1",
                params![clean_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        Ok(row.map(|(offset_x, offset_y, scale)| {
            CanvasViewport {
                offset_x,
                offset_y,
                scale,
            }
            .sanitized()
        }))
    }

    pub fn load_canvas_viewports(&self) -> Result<HashMap<String, CanvasViewport>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt =
            conn.prepare("SELECT canvas_id, offset_x, offset_y, scale FROM canvas_viewports")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                CanvasViewport {
                    offset_x: r.get(1)?,
                    offset_y: r.get(2)?,
                    scale: r.get(3)?,
                }
                .sanitized(),
            ))
        })?;
        let mut out = HashMap::new();
        for row in rows {
            let (canvas_id, viewport) = row?;
            out.insert(canvas_id, viewport);
        }
        Ok(out)
    }

    pub fn save_canvas_viewport(
        &self,
        canvas_id: &str,
        viewport: CanvasViewport,
        now_ms: i64,
    ) -> Result<CanvasViewport, StoreError> {
        let clean_id = if canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            canvas_id.trim()
        };
        if self.get_canvas(clean_id)?.is_none() {
            return Err(StoreError::InvalidCanvas(format!(
                "canvas '{clean_id}' does not exist"
            )));
        }
        let sanitized = viewport.sanitized();
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO canvas_viewports (canvas_id, offset_x, offset_y, scale, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(canvas_id) DO UPDATE SET
               offset_x = excluded.offset_x,
               offset_y = excluded.offset_y,
               scale = excluded.scale,
               updated_at = excluded.updated_at",
            params![
                clean_id,
                sanitized.offset_x,
                sanitized.offset_y,
                sanitized.scale,
                now_ms
            ],
        )?;
        Ok(sanitized)
    }
}
