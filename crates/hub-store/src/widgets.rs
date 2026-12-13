use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::bus::{WidgetConfigRecord, WidgetStateRecord};
use hub_contracts::canvas::CanvasLayoutItem;
use rusqlite::{params, OptionalExtension};
use serde_json::Value;
use std::collections::HashMap;
use widget_pkg::WidgetPackage;

const ARTIFACT_WIDGET_ID_PREFIX: &str = "com.pulsehub.artifact.";

fn sync_manifest_archived_at(
    manifest: &mut widget_pkg::WidgetManifest,
    col_archived_at: Option<i64>,
) {
    if let Some(ref mut art) = manifest.artifact {
        if art.archived_at.is_none() && col_archived_at.is_some() {
            art.archived_at = col_archived_at;
        }
    }
}

impl StateStore {
    pub fn upsert_widget(&self, pkg: &WidgetPackage, now_ms: i64) -> Result<(), StoreError> {
        pkg.validate()?;
        let manifest_json = serde_json::to_string(&pkg.manifest)?;
        let archived_at = pkg.manifest.artifact.as_ref().and_then(|a| a.archived_at);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO widgets (id, manifest_json, logic_js, view_js, view_html, archived_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               manifest_json = excluded.manifest_json,
               logic_js = excluded.logic_js,
               view_js = excluded.view_js,
               view_html = excluded.view_html,
               archived_at = excluded.archived_at,
               updated_at = excluded.updated_at",
            params![
                pkg.manifest.id,
                manifest_json,
                pkg.logic_js,
                pkg.view_js,
                pkg.view_html,
                archived_at,
                now_ms
            ],
        )?;
        Ok(())
    }

    pub fn get_widget(&self, id: &str) -> Result<Option<WidgetPackage>, StoreError> {
        Ok(self.get_widget_with_updated_at(id)?.map(|(pkg, _)| pkg))
    }

    pub fn get_widget_with_updated_at(
        &self,
        id: &str,
    ) -> Result<Option<(WidgetPackage, i64)>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        type WidgetRow = (
            String,
            Option<String>,
            String,
            Option<String>,
            Option<i64>,
            i64,
        );
        let row: Option<WidgetRow> = conn
            .query_row(
                "SELECT manifest_json, logic_js, view_js, view_html, archived_at, updated_at FROM widgets WHERE id = ?1",
                params![id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?;

        match row {
            Some((manifest_json, logic_js, view_js, view_html, archived_at, updated_at)) => {
                let mut manifest: widget_pkg::WidgetManifest =
                    serde_json::from_str(&manifest_json)?;
                sync_manifest_archived_at(&mut manifest, archived_at);
                Ok(Some((
                    WidgetPackage {
                        manifest,
                        logic_js,
                        view_js,
                        view_html,
                    },
                    updated_at,
                )))
            }
            None => Ok(None),
        }
    }

    pub fn list_widgets(&self) -> Result<Vec<WidgetPackage>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT manifest_json, logic_js, view_js, view_html, archived_at FROM widgets ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<i64>>(4)?,
            ))
        })?;

        let mut out = Vec::new();
        for row in rows {
            let (manifest_json, logic_js, view_js, view_html, archived_at) = row?;
            let mut manifest: widget_pkg::WidgetManifest = serde_json::from_str(&manifest_json)?;
            sync_manifest_archived_at(&mut manifest, archived_at);
            out.push(WidgetPackage {
                manifest,
                logic_js,
                view_js,
                view_html,
            });
        }
        Ok(out)
    }

    pub fn list_archived_artifacts(&self) -> Result<Vec<WidgetPackage>, StoreError> {
        let mut archived: Vec<WidgetPackage> = self
            .list_widgets()?
            .into_iter()
            .filter(|pkg| {
                pkg.manifest
                    .artifact
                    .as_ref()
                    .is_some_and(|art| art.archived_at.is_some())
            })
            .collect();
        archived.sort_by(|a, b| {
            let a_ts = a
                .manifest
                .artifact
                .as_ref()
                .and_then(|art| art.archived_at)
                .unwrap_or(0);
            let b_ts = b
                .manifest
                .artifact
                .as_ref()
                .and_then(|art| art.archived_at)
                .unwrap_or(0);
            b_ts.cmp(&a_ts)
                .then_with(|| a.manifest.id.cmp(&b.manifest.id))
        });
        Ok(archived)
    }

    pub fn list_artifact_widget_ids_by_source_session(
        &self,
        session_id: &str,
        include_archived: bool,
    ) -> Result<Vec<String>, StoreError> {
        let target = session_id.trim();
        if target.is_empty() {
            return Ok(Vec::new());
        }
        let mut matched: Vec<String> = self
            .list_widgets()?
            .into_iter()
            .filter(|pkg| {
                pkg.manifest.artifact.as_ref().is_some_and(|art| {
                    art.source_session_id.as_deref() == Some(target)
                        && (include_archived || art.archived_at.is_none())
                })
            })
            .map(|pkg| pkg.manifest.id)
            .collect();
        matched.sort();
        Ok(matched)
    }

    pub fn list_layouts_for_widget(
        &self,
        widget_id: &str,
    ) -> Result<Vec<CanvasLayoutItem>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT canvas_id, widget_id, x, y, w, h, visible, z_index, pinned
             FROM canvas_layout
             WHERE widget_id = ?1
             ORDER BY visible DESC, z_index DESC, canvas_id ASC",
        )?;
        let rows = stmt.query_map(params![widget_id], |r| {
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

    pub fn set_widget_layouts_visibility(
        &self,
        widget_id: &str,
        visible: bool,
    ) -> Result<Vec<CanvasLayoutItem>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "UPDATE canvas_layout SET visible = ?1 WHERE widget_id = ?2",
            params![i32::from(visible), widget_id],
        )?;
        let mut stmt = conn.prepare(
            "SELECT canvas_id, widget_id, x, y, w, h, visible, z_index, pinned
             FROM canvas_layout
             WHERE widget_id = ?1
             ORDER BY canvas_id ASC",
        )?;
        let rows = stmt.query_map(params![widget_id], |r| {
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

    pub fn delete_widget(&self, id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let artifact_id: Option<String> = conn
            .query_row(
                "SELECT manifest_json FROM widgets WHERE id = ?1",
                params![id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|raw| serde_json::from_str::<widget_pkg::WidgetManifest>(&raw).ok())
            .and_then(|m| m.artifact)
            .map(|a| a.artifact_id)
            .or_else(|| {
                id.strip_prefix(ARTIFACT_WIDGET_ID_PREFIX)
                    .map(ToString::to_string)
            });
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
            conn.execute(
                "DELETE FROM artifact_rich_steps WHERE artifact_id = ?1",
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
    ) -> Result<(), StoreError> {
        let state_json = serde_json::to_string(state)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn get_widget_state(
        &self,
        widget_id: &str,
    ) -> Result<Option<WidgetStateRecord>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
    ) -> Result<(), StoreError> {
        let config_json = serde_json::to_string(config)?;
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
    ) -> Result<Option<WidgetConfigRecord>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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

    pub fn get_widget_ai_readable(&self, widget_id: &str) -> Result<Option<bool>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let row: Option<i32> = conn
            .query_row(
                "SELECT allow_ai_read FROM widget_context_permissions WHERE widget_id = ?1",
                params![widget_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(row.map(|flag| flag != 0))
    }

    pub fn list_widget_ai_readable_overrides(&self) -> Result<HashMap<String, bool>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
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
