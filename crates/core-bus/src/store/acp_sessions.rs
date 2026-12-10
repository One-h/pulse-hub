use super::StateStore;
use crate::error::BusError;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;
use widget_pkg::{
    record_recent_cwd_list, remove_recent_cwd_list, AcpModelOption, AcpPermissionMode,
    AcpPromptCapabilities, AcpSessionCardRecord, AcpSessionStatus, AcpThoughtLevelOption,
    AcpTimelineEntry, AcpTimelineItem, AcpTimelinePage, CanvasLayoutItem,
    DEFAULT_ACP_TIMELINE_WINDOW_LIMIT, DEFAULT_CANVAS_ID, MAX_RECENT_ACP_CWDS,
};

const ACP_RECENT_CWDS_KEY: &str = "acp_recent_cwds";

#[derive(Debug, Clone, Default, PartialEq)]
pub struct AcpTimelineSummary {
    pub message_count: usize,
    pub last_ts: Option<i64>,
    pub last_user_entry: Option<AcpTimelineEntry>,
    pub last_assistant_or_error_entry: Option<AcpTimelineEntry>,
}

impl StateStore {
    pub(super) fn migrate_acp_sessions_columns(conn: &Connection) -> Result<(), BusError> {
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
                conn.execute(
                    &format!("ALTER TABLE acp_sessions ADD COLUMN {col_name} {col_def}"),
                    [],
                )?;
            }
        }
        Ok(())
    }

    fn upsert_timeline_entries_conn(
        conn: &Connection,
        session_id: &str,
        entries: &[AcpTimelineEntry],
    ) -> Result<(), BusError> {
        if entries.is_empty() {
            return Ok(());
        }
        let mut stmt = conn.prepare_cached(
            "INSERT INTO acp_timeline_items (session_id, seq, item_id, kind, item_json, ts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(session_id, seq) DO UPDATE SET
               item_id = excluded.item_id,
               kind = excluded.kind,
               item_json = excluded.item_json,
               ts = excluded.ts",
        )?;
        for entry in entries {
            let kind = serde_json::to_string(&entry.kind)?;
            let item_json = serde_json::to_string(entry)?;
            stmt.execute(params![
                session_id,
                entry.seq as i64,
                entry.id,
                kind.trim_matches('"'),
                item_json,
                entry.ts
            ])?;
        }
        Ok(())
    }

    fn migrate_legacy_rows_conn(
        conn: &Connection,
        legacy_rows: Vec<(String, String)>,
    ) -> Result<usize, BusError> {
        if legacy_rows.is_empty() {
            return Ok(0);
        }
        let tx = conn.unchecked_transaction()?;
        let mut migrated = 0usize;
        for (session_id, raw_json) in legacy_rows {
            let has_items: i64 = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM acp_timeline_items WHERE session_id = ?1)",
                params![&session_id],
                |r| r.get(0),
            )?;
            if has_items == 0 {
                if let Ok(items) = serde_json::from_str::<Vec<AcpTimelineItem>>(&raw_json) {
                    if !items.is_empty() {
                        let entries: Vec<AcpTimelineEntry> = items
                            .iter()
                            .enumerate()
                            .map(|(idx, item)| {
                                AcpTimelineEntry::from_timeline_item((idx + 1) as u64, item)
                            })
                            .collect();
                        Self::upsert_timeline_entries_conn(&tx, &session_id, &entries)?;
                    }
                }
                migrated += 1;
            }
            tx.execute(
                "UPDATE acp_sessions SET timeline_json = '[]' WHERE session_id = ?1",
                params![&session_id],
            )?;
        }
        tx.commit()?;
        Ok(migrated)
    }

    pub(super) fn migrate_legacy_acp_timelines(conn: &Connection) -> Result<usize, BusError> {
        let legacy_rows: Vec<(String, String)> = {
            let mut stmt = conn.prepare(
                "SELECT session_id, timeline_json
                 FROM acp_sessions
                 WHERE timeline_json IS NOT NULL
                   AND TRIM(timeline_json) != ''
                   AND TRIM(timeline_json) != '[]'",
            )?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        Self::migrate_legacy_rows_conn(conn, legacy_rows)
    }

    fn ensure_legacy_timeline_migrated_conn(
        conn: &Connection,
        session_id: &str,
    ) -> Result<bool, BusError> {
        let raw_opt: Option<String> = conn
            .query_row(
                "SELECT timeline_json
                 FROM acp_sessions
                 WHERE session_id = ?1
                   AND timeline_json IS NOT NULL
                   AND TRIM(timeline_json) != ''
                   AND TRIM(timeline_json) != '[]'",
                params![session_id],
                |r| r.get(0),
            )
            .optional()?;
        match raw_opt {
            Some(raw) => {
                let count =
                    Self::migrate_legacy_rows_conn(conn, vec![(session_id.to_string(), raw)])?;
                Ok(count > 0)
            }
            None => Ok(false),
        }
    }

    fn ensure_legacy_timelines_migrated_for_canvas_conn(
        conn: &Connection,
        canvas_id: Option<&str>,
    ) -> Result<usize, BusError> {
        let legacy_rows: Vec<(String, String)> =
            match canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
                Some(cid) => {
                    let mut stmt = conn.prepare(
                        "SELECT session_id, timeline_json
                     FROM acp_sessions
                     WHERE canvas_id = ?1
                       AND timeline_json IS NOT NULL
                       AND TRIM(timeline_json) != ''
                       AND TRIM(timeline_json) != '[]'",
                    )?;
                    let rows = stmt.query_map(params![cid], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?;
                    let mut out = Vec::new();
                    for row in rows {
                        out.push(row?);
                    }
                    out
                }
                None => {
                    let mut stmt = conn.prepare(
                        "SELECT session_id, timeline_json
                     FROM acp_sessions
                     WHERE timeline_json IS NOT NULL
                       AND TRIM(timeline_json) != ''
                       AND TRIM(timeline_json) != '[]'",
                    )?;
                    let rows = stmt
                        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
                    let mut out = Vec::new();
                    for row in rows {
                        out.push(row?);
                    }
                    out
                }
            };
        Self::migrate_legacy_rows_conn(conn, legacy_rows)
    }

    fn query_timeline_page_conn(
        conn: &Connection,
        session_id: &str,
        before_seq: Option<u64>,
        limit: usize,
    ) -> Result<AcpTimelinePage, BusError> {
        let total_count_i64: i64 = conn.query_row(
            "SELECT COUNT(*) FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
            |r| r.get(0),
        )?;
        let total_count = total_count_i64.max(0) as usize;
        if total_count == 0 || limit == 0 {
            return Ok(AcpTimelinePage {
                session_id: session_id.to_string(),
                entries: Vec::new(),
                total_count,
                has_more: total_count > 0 && before_seq.is_none(),
                oldest_seq: None,
                newest_seq: None,
            });
        }

        let fetch_limit = (limit.saturating_add(1)).min(i64::MAX as usize) as i64;
        let mut raw_rows: Vec<String> = Vec::with_capacity(limit.min(total_count) + 1);
        match before_seq {
            Some(cursor) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT item_json
                     FROM acp_timeline_items
                     WHERE session_id = ?1 AND seq < ?2
                     ORDER BY seq DESC
                     LIMIT ?3",
                )?;
                let rows = stmt
                    .query_map(params![session_id, cursor as i64, fetch_limit], |r| {
                        r.get::<_, String>(0)
                    })?;
                for row in rows {
                    raw_rows.push(row?);
                }
            }
            None => {
                let mut stmt = conn.prepare_cached(
                    "SELECT item_json
                     FROM acp_timeline_items
                     WHERE session_id = ?1
                     ORDER BY seq DESC
                     LIMIT ?2",
                )?;
                let rows =
                    stmt.query_map(params![session_id, fetch_limit], |r| r.get::<_, String>(0))?;
                for row in rows {
                    raw_rows.push(row?);
                }
            }
        }

        let has_more = raw_rows.len() > limit;
        if has_more {
            raw_rows.truncate(limit);
        }
        raw_rows.reverse();

        let mut entries = Vec::with_capacity(raw_rows.len());
        for raw in raw_rows {
            entries.push(serde_json::from_str::<AcpTimelineEntry>(&raw)?);
        }
        let oldest_seq = entries.first().map(|e| e.seq);
        let newest_seq = entries.last().map(|e| e.seq);

        Ok(AcpTimelinePage {
            session_id: session_id.to_string(),
            entries,
            total_count,
            has_more,
            oldest_seq,
            newest_seq,
        })
    }

    fn attach_timeline_window_conn(
        conn: &Connection,
        rec: &mut AcpSessionCardRecord,
        timeline_limit: usize,
    ) -> Result<(), BusError> {
        if timeline_limit == 0 {
            rec.timeline.clear();
            rec.total_timeline_count = None;
            rec.has_more_history = None;
            rec.oldest_timeline_seq = None;
            return Ok(());
        }
        let page = Self::query_timeline_page_conn(conn, &rec.session_id, None, timeline_limit)?;
        rec.total_timeline_count = Some(page.total_count);
        rec.has_more_history = Some(page.has_more);
        rec.oldest_timeline_seq = page.oldest_seq;
        rec.timeline = page
            .entries
            .into_iter()
            .map(AcpTimelineEntry::into_timeline_item)
            .collect();
        Ok(())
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
        let archived_at: Option<i64> = r.get(22)?;
        let archived = r.get::<_, i32>(9)? != 0 || archived_at.is_some();
        let models_raw: String = r.get(19)?;
        let available_models =
            serde_json::from_str::<Vec<AcpModelOption>>(&models_raw).unwrap_or_default();
        let perm_raw: String = r.get(21)?;
        let permission_mode = AcpPermissionMode::parse(&perm_raw).unwrap_or_default();
        let thought_level: Option<String> = r.get(28)?;
        let thought_levels_raw: String = r.get(29)?;
        let available_thought_levels =
            serde_json::from_str::<Vec<AcpThoughtLevelOption>>(&thought_levels_raw)
                .unwrap_or_default();
        let thought_level_switch_supported = r.get::<_, i32>(30)? != 0;
        let prompt_capabilities: Option<AcpPromptCapabilities> = r
            .get::<_, Option<String>>(31)?
            .and_then(|raw| serde_json::from_str::<AcpPromptCapabilities>(&raw).ok());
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
            system_prompt: r.get(27)?,
            parent_session_id: r.get(26)?,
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
            thought_level,
            available_thought_levels,
            thought_level_switch_supported,
            permission_mode,
            auto_deliver_artifacts: r.get::<_, i32>(32)? != 0,
            observer_paused: r.get::<_, i32>(33)? != 0,
            prompt_capabilities,
            timeline: Vec::new(),
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived_at,
            created_at: r.get(23)?,
            updated_at: r.get(24)?,
            pinned: r.get::<_, i32>(25)? != 0,
        })
    }

    const ACP_SESSION_COLUMNS: &'static str = "session_id, canvas_id, title, engine, command, args_json, cwd, remote_session_id, model, archived, x, y, w, h, visible, z_index, status, last_error, model_id, available_models_json, model_switch_supported, permission_mode, archived_at, created_at, updated_at, pinned, parent_session_id, system_prompt, thought_level, available_thought_levels_json, thought_level_switch_supported, prompt_capabilities_json, auto_deliver_artifacts, observer_paused";

    pub fn upsert_acp_session(&self, record: &AcpSessionCardRecord) -> Result<(), BusError> {
        record.validate()?;
        let canvas_id = if record.canvas_id.trim().is_empty() {
            DEFAULT_CANVAS_ID
        } else {
            record.canvas_id.as_str()
        };
        let args_json = serde_json::to_string(&record.args)?;
        let available_models_json = serde_json::to_string(&record.available_models)?;
        let available_thought_levels_json =
            serde_json::to_string(&record.available_thought_levels)?;
        let prompt_capabilities_json = record
            .prompt_capabilities
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let effective_model_id = record.model_id.as_deref().or(record.model.as_deref());
        let effective_model = record.model.as_deref().or(record.model_id.as_deref());
        let effective_archived = record.archived || record.archived_at.is_some();
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, &record.session_id)?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO acp_sessions (
                session_id, canvas_id, title, engine, command, args_json, cwd,
                remote_session_id, model, archived,
                x, y, w, h, visible, z_index, status, last_error,
                model_id, available_models_json, model_switch_supported,
                permission_mode, timeline_json, archived_at,
                created_at, updated_at, pinned, parent_session_id, system_prompt,
                thought_level, available_thought_levels_json, thought_level_switch_supported,
                prompt_capabilities_json, auto_deliver_artifacts, observer_paused
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, '[]', ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34)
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
               system_prompt = excluded.system_prompt,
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
               thought_level = excluded.thought_level,
               available_thought_levels_json = excluded.available_thought_levels_json,
               thought_level_switch_supported = excluded.thought_level_switch_supported,
               permission_mode = excluded.permission_mode,
               prompt_capabilities_json = excluded.prompt_capabilities_json,
               auto_deliver_artifacts = excluded.auto_deliver_artifacts,
               observer_paused = excluded.observer_paused,
               timeline_json = '[]',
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
                record.archived_at,
                record.created_at,
                record.updated_at,
                i32::from(record.pinned),
                record.parent_session_id,
                record.system_prompt,
                record.thought_level,
                available_thought_levels_json,
                i32::from(record.thought_level_switch_supported),
                prompt_capabilities_json,
                i32::from(record.auto_deliver_artifacts),
                i32::from(record.observer_paused)
            ],
        )?;
        if !record.timeline.is_empty() {
            let has_items: i64 = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM acp_timeline_items WHERE session_id = ?1)",
                params![record.session_id],
                |r| r.get(0),
            )?;
            if has_items == 0 {
                let entries: Vec<AcpTimelineEntry> = record
                    .timeline
                    .iter()
                    .enumerate()
                    .map(|(idx, item)| AcpTimelineEntry::from_timeline_item((idx + 1) as u64, item))
                    .collect();
                Self::upsert_timeline_entries_conn(&tx, &record.session_id, &entries)?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_acp_session(
        &self,
        session_id: &str,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        self.get_acp_session_with_timeline_limit(session_id, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT)
    }

    pub fn get_acp_session_with_timeline_limit(
        &self,
        session_id: &str,
        timeline_limit: usize,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        if timeline_limit > 0 {
            Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        }
        let sql = format!(
            "SELECT {} FROM acp_sessions WHERE session_id = ?1",
            Self::ACP_SESSION_COLUMNS
        );
        let Some(mut rec) = conn
            .query_row(&sql, params![session_id], Self::row_to_acp_session)
            .optional()?
        else {
            return Ok(None);
        };
        Self::attach_timeline_window_conn(&conn, &mut rec, timeline_limit)?;
        Ok(Some(rec))
    }

    pub fn list_acp_sessions(
        &self,
        canvas_id: Option<&str>,
    ) -> Result<Vec<AcpSessionCardRecord>, BusError> {
        self.list_acp_sessions_with_timeline_limit(canvas_id, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT)
    }

    pub fn list_acp_sessions_with_timeline_limit(
        &self,
        canvas_id: Option<&str>,
        timeline_limit: usize,
    ) -> Result<Vec<AcpSessionCardRecord>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        if timeline_limit > 0 {
            Self::ensure_legacy_timelines_migrated_for_canvas_conn(&conn, canvas_id)?;
        }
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
        if timeline_limit > 0 {
            for rec in &mut out {
                Self::attach_timeline_window_conn(&conn, rec, timeline_limit)?;
            }
        }
        Ok(out)
    }

    pub fn update_acp_session_layout(
        &self,
        layout: &CanvasLayoutItem,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        if !layout.x.is_finite() || !layout.y.is_finite() {
            return Err(BusError::InvalidCanvas(
                "ACP session card coordinates must be finite".into(),
            ));
        }
        if layout.w == 0 || layout.h == 0 {
            return Err(BusError::InvalidCanvas(
                "ACP session card dimensions must be > 0".into(),
            ));
        }
        let cid = layout.canvas_id.trim();
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET canvas_id = CASE WHEN ?1 = '' THEN canvas_id ELSE ?1 END,
                 x = ?2,
                 y = ?3,
                 w = ?4,
                 h = ?5,
                 visible = ?6,
                 z_index = ?7,
                 pinned = ?8,
                 updated_at = ?9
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

    pub fn get_acp_session_auto_resume_attempts(&self, session_id: &str) -> Result<u32, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let attempts: Option<i64> = conn
            .query_row(
                "SELECT auto_resume_attempts FROM acp_sessions WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(attempts.unwrap_or(0).max(0) as u32)
    }

    pub fn list_acp_session_auto_resume_attempts(
        &self,
    ) -> Result<std::collections::HashMap<String, u32>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let mut stmt = conn.prepare("SELECT session_id, auto_resume_attempts FROM acp_sessions")?;
        let rows = stmt.query_map([], |r| {
            let sid: String = r.get(0)?;
            let attempts: i64 = r.get(1)?;
            Ok((sid, attempts.max(0) as u32))
        })?;
        let mut out = std::collections::HashMap::new();
        for row in rows {
            let (sid, attempts) = row?;
            out.insert(sid, attempts);
        }
        Ok(out)
    }

    pub fn try_claim_acp_session_auto_resume(
        &self,
        session_id: &str,
        max_attempts: u32,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET auto_resume_attempts = auto_resume_attempts + 1
             WHERE session_id = ?1 AND auto_resume_attempts < ?2",
            params![session_id, i64::from(max_attempts)],
        )?;
        Ok(affected > 0)
    }

    pub fn reset_acp_session_auto_resume_attempts(
        &self,
        session_id: &str,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET auto_resume_attempts = 0
             WHERE session_id = ?1 AND auto_resume_attempts != 0",
            params![session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_canvas(
        &self,
        session_id: &str,
        canvas_id: &str,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let clean = canvas_id.trim();
        if clean.is_empty() {
            return Ok(false);
        }
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET canvas_id = ?1,
                 updated_at = MAX(updated_at, ?2)
             WHERE session_id = ?3",
            params![clean, updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn upsert_acp_timeline_entry(
        &self,
        session_id: &str,
        entry: &AcpTimelineEntry,
    ) -> Result<(), BusError> {
        let _ = self.upsert_acp_timeline_items_batch(
            session_id,
            std::slice::from_ref(entry),
            entry.ts,
        )?;
        Ok(())
    }

    /// Incrementally upsert a batch of new or dirty `AcpTimelineEntry` rows inside a single
    /// SQLite transaction without touching `acp_sessions.timeline_json`.
    pub fn upsert_acp_timeline_items_batch(
        &self,
        session_id: &str,
        entries: &[AcpTimelineEntry],
        updated_at: i64,
    ) -> Result<usize, BusError> {
        if entries.is_empty() {
            return Ok(0);
        }
        let max_ts = entries.iter().map(|e| e.ts).fold(updated_at, i64::max);
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        let tx = conn.unchecked_transaction()?;
        Self::upsert_timeline_entries_conn(&tx, session_id, entries)?;
        tx.execute(
            "UPDATE acp_sessions SET updated_at = MAX(updated_at, ?1) WHERE session_id = ?2",
            params![max_ts, session_id],
        )?;
        tx.commit()?;
        Ok(entries.len())
    }

    pub fn list_acp_timeline_entries(
        &self,
        session_id: &str,
    ) -> Result<Vec<AcpTimelineEntry>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        let mut stmt = conn.prepare_cached(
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

    /// Query a bounded chronological window of timeline entries using `(session_id, seq)` index.
    /// Pass `before_seq = None` for the latest `limit` entries, or `Some(cursor)` to page earlier.
    pub fn list_acp_timeline_page(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        limit: usize,
    ) -> Result<AcpTimelinePage, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        Self::query_timeline_page_conn(&conn, session_id, before_seq, limit)
    }

    pub fn count_acp_timeline_entries(&self, session_id: &str) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn get_acp_session_raw_timeline_json(
        &self,
        session_id: &str,
    ) -> Result<Option<String>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        conn.query_row(
            "SELECT timeline_json FROM acp_sessions WHERE session_id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    /// Query only unresolved permission rows via `(session_id, kind, seq DESC)` index.
    pub fn list_acp_timeline_pending_permissions(
        &self,
        session_id: &str,
    ) -> Result<Vec<AcpTimelineEntry>, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        let mut stmt = conn.prepare_cached(
            "SELECT item_json
             FROM acp_timeline_items
             WHERE session_id = ?1 AND kind = 'permission'
             ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map(params![session_id], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let entry = serde_json::from_str::<AcpTimelineEntry>(&row?)?;
            if entry.decision.is_none() && entry.status.as_deref() != Some("resolved") {
                out.push(entry);
            }
        }
        Ok(out)
    }

    /// Compute session timeline summary (count, latest ts, last user & assistant/error preview)
    /// directly via SQLite indexes without deserializing the full timeline.
    pub fn get_acp_timeline_summary(
        &self,
        session_id: &str,
    ) -> Result<AcpTimelineSummary, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
        let (count_i64, last_ts): (i64, Option<i64>) = conn.query_row(
            "SELECT COUNT(*), MAX(ts) FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let message_count = count_i64.max(0) as usize;
        if message_count == 0 {
            return Ok(AcpTimelineSummary::default());
        }

        let last_user_entry = conn
            .query_row(
                "SELECT item_json
                 FROM acp_timeline_items
                 WHERE session_id = ?1 AND kind = 'user'
                 ORDER BY seq DESC
                 LIMIT 1",
                params![session_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|raw| serde_json::from_str::<AcpTimelineEntry>(&raw))
            .transpose()?;

        let last_assistant = conn
            .query_row(
                "SELECT item_json
                 FROM acp_timeline_items
                 WHERE session_id = ?1 AND kind = 'assistant'
                 ORDER BY seq DESC
                 LIMIT 1",
                params![session_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|raw| serde_json::from_str::<AcpTimelineEntry>(&raw))
            .transpose()?;

        let last_error = conn
            .query_row(
                "SELECT item_json
                 FROM acp_timeline_items
                 WHERE session_id = ?1 AND kind = 'error'
                 ORDER BY seq DESC
                 LIMIT 1",
                params![session_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|raw| serde_json::from_str::<AcpTimelineEntry>(&raw))
            .transpose()?;

        let last_assistant_or_error_entry = match (last_assistant, last_error) {
            (Some(a), Some(e)) => {
                if e.seq > a.seq {
                    Some(e)
                } else {
                    Some(a)
                }
            }
            (Some(a), None) => Some(a),
            (None, Some(e)) => Some(e),
            (None, None) => None,
        };

        Ok(AcpTimelineSummary {
            message_count,
            last_ts,
            last_user_entry,
            last_assistant_or_error_entry,
        })
    }

    pub fn truncate_acp_timeline_after_seq(
        &self,
        session_id: &str,
        max_seq: u64,
        updated_at: i64,
    ) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;
        let affected = tx.execute(
            "DELETE FROM acp_timeline_items WHERE session_id = ?1 AND seq > ?2",
            params![session_id, max_seq as i64],
        )?;
        tx.execute(
            "UPDATE acp_sessions
             SET timeline_json = '[]', updated_at = MAX(updated_at, ?1)
             WHERE session_id = ?2",
            params![updated_at, session_id],
        )?;
        tx.commit()?;
        Ok(affected)
    }

    pub fn clear_acp_timeline(&self, session_id: &str) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;
        let affected = tx.execute(
            "DELETE FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
        )?;
        tx.execute(
            "UPDATE acp_sessions SET timeline_json = '[]' WHERE session_id = ?1",
            params![session_id],
        )?;
        tx.commit()?;
        Ok(affected)
    }

    /// Atomically clear all timeline items and reset runtime state for a session in one transaction.
    pub fn reset_acp_session_timeline_tx(
        &self,
        session_id: &str,
        updated_at: i64,
    ) -> Result<usize, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;
        let affected = tx.execute(
            "DELETE FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
        )?;
        tx.execute(
            "UPDATE acp_sessions
             SET timeline_json = '[]',
                 remote_session_id = NULL,
                 status = 'idle',
                 last_error = NULL,
                 auto_resume_attempts = 0,
                 updated_at = MAX(updated_at, ?1)
             WHERE session_id = ?2",
            params![updated_at, session_id],
        )?;
        tx.commit()?;
        Ok(affected)
    }

    pub fn delete_acp_session(&self, session_id: &str) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM acp_timeline_items WHERE session_id = ?1",
            params![session_id],
        )?;
        let affected = tx.execute(
            "DELETE FROM acp_sessions WHERE session_id = ?1",
            params![session_id],
        )?;
        tx.commit()?;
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

    pub fn update_acp_session_thought_level(
        &self,
        session_id: &str,
        thought_level: Option<&str>,
        available_thought_levels: &[AcpThoughtLevelOption],
        thought_level_switch_supported: bool,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let levels_json = serde_json::to_string(available_thought_levels)?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET thought_level = ?1, available_thought_levels_json = ?2, thought_level_switch_supported = ?3, updated_at = ?4
             WHERE session_id = ?5",
            params![
                thought_level,
                levels_json,
                i32::from(thought_level_switch_supported),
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

    pub fn update_acp_session_auto_deliver_artifacts(
        &self,
        session_id: &str,
        auto_deliver_artifacts: bool,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET auto_deliver_artifacts = ?1, updated_at = MAX(updated_at, ?2)
             WHERE session_id = ?3",
            params![i32::from(auto_deliver_artifacts), updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_observer_paused(
        &self,
        session_id: &str,
        observer_paused: bool,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET observer_paused = ?1, updated_at = MAX(updated_at, ?2)
             WHERE session_id = ?3",
            params![i32::from(observer_paused), updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn update_acp_session_prompt_capabilities(
        &self,
        session_id: &str,
        prompt_capabilities: Option<&AcpPromptCapabilities>,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let caps_json = prompt_capabilities.map(serde_json::to_string).transpose()?;
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET prompt_capabilities_json = ?1, updated_at = ?2
             WHERE session_id = ?3",
            params![caps_json, updated_at, session_id],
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

    pub fn update_acp_session_title(
        &self,
        session_id: &str,
        title: &str,
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE acp_sessions
             SET title = ?1, updated_at = MAX(updated_at, ?2)
             WHERE session_id = ?3",
            params![title, updated_at, session_id],
        )?;
        Ok(affected > 0)
    }

    /// Legacy compatibility entry point: persists into `acp_timeline_items` and keeps
    /// `acp_sessions.timeline_json` empty (`'[]'`).
    pub fn update_acp_session_timeline(
        &self,
        session_id: &str,
        timeline: &[AcpTimelineItem],
        updated_at: i64,
    ) -> Result<bool, BusError> {
        let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;
        let affected = tx.execute(
            "UPDATE acp_sessions
             SET timeline_json = '[]', updated_at = MAX(updated_at, ?1)
             WHERE session_id = ?2",
            params![updated_at, session_id],
        )?;
        if affected > 0 {
            tx.execute(
                "DELETE FROM acp_timeline_items WHERE session_id = ?1",
                params![session_id],
            )?;
            let entries: Vec<AcpTimelineEntry> = timeline
                .iter()
                .enumerate()
                .map(|(idx, item)| AcpTimelineEntry::from_timeline_item((idx + 1) as u64, item))
                .collect();
            Self::upsert_timeline_entries_conn(&tx, session_id, &entries)?;
        }
        tx.commit()?;
        Ok(affected > 0)
    }

    pub fn archive_acp_session(
        &self,
        session_id: &str,
        timeline: Option<&[AcpTimelineItem]>,
        archived_at: i64,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        {
            let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
            Self::ensure_legacy_timeline_migrated_conn(&conn, session_id)?;
            let tx = conn.unchecked_transaction()?;
            let affected = tx.execute(
                "UPDATE acp_sessions
                 SET visible = 0,
                     archived = 1,
                     archived_at = COALESCE(archived_at, ?1),
                     status = CASE WHEN status IN ('running', 'waiting') THEN 'idle' ELSE status END,
                     timeline_json = '[]',
                     updated_at = MAX(updated_at, ?1)
                 WHERE session_id = ?2",
                params![archived_at, session_id],
            )?;
            if affected == 0 {
                return Ok(None);
            }
            if let Some(items) = timeline.filter(|items| !items.is_empty()) {
                let has_items: i64 = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM acp_timeline_items WHERE session_id = ?1)",
                    params![session_id],
                    |r| r.get(0),
                )?;
                if has_items == 0 {
                    let entries: Vec<AcpTimelineEntry> = items
                        .iter()
                        .enumerate()
                        .map(|(idx, item)| {
                            AcpTimelineEntry::from_timeline_item((idx + 1) as u64, item)
                        })
                        .collect();
                    Self::upsert_timeline_entries_conn(&tx, session_id, &entries)?;
                }
            }
            tx.commit()?;
        }
        self.get_acp_session(session_id)
    }

    pub fn restore_acp_session(
        &self,
        session_id: &str,
        fallback_canvas_id: Option<&str>,
        updated_at: i64,
    ) -> Result<Option<AcpSessionCardRecord>, BusError> {
        let Some(existing) = self.get_acp_session_with_timeline_limit(session_id, 0)? else {
            return Ok(None);
        };
        let target_canvas = if self.get_canvas(&existing.canvas_id)?.is_some() {
            existing.canvas_id.clone()
        } else if let Some(fb) = fallback_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            if self.get_canvas(fb)?.is_some() {
                fb.to_string()
            } else {
                DEFAULT_CANVAS_ID.to_string()
            }
        } else {
            DEFAULT_CANVAS_ID.to_string()
        };
        let sibling_sessions =
            self.list_acp_sessions_with_timeline_limit(Some(&target_canvas), 0)?;
        let next_z = sibling_sessions
            .iter()
            .filter(|s| s.session_id != session_id && s.visible)
            .map(|s| s.z_index)
            .max()
            .unwrap_or(0)
            + 1;
        {
            let conn = self.conn.lock().map_err(|_| BusError::LockPoisoned)?;
            conn.execute(
                "UPDATE acp_sessions
                 SET canvas_id = ?1,
                     visible = 1,
                     archived = 0,
                     archived_at = NULL,
                     z_index = ?2,
                     status = CASE WHEN status IN ('running', 'waiting') THEN 'idle' ELSE status END,
                     updated_at = MAX(updated_at, ?3)
                 WHERE session_id = ?4",
                params![target_canvas, next_z, updated_at, session_id],
            )?;
        }
        self.get_acp_session(session_id)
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
}
