use crate::error::StoreError;
use crate::StateStore;
use rusqlite::{params, OptionalExtension};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolHistoryRawStats {
    pub tool_item_count: u64,
    pub oversized_tool_item_count: u64,
    pub oversized_excess_bytes: u64,
    pub deep_compact_tool_item_count: u64,
    pub deep_estimated_reclaimable_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OversizedToolTimelineRow {
    pub session_id: String,
    pub seq: u64,
    pub item_json: String,
    pub is_archive_or_old: bool,
}

fn wal_sidecar_path(db_path: &Path) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push("-wal");
    PathBuf::from(os)
}

impl StateStore {
    pub fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    /// Return `(db_bytes, wal_bytes)` on disk for file-backed stores, or `(0, 0)` for in-memory stores.
    pub fn db_file_sizes(&self) -> (u64, u64) {
        let Some(ref path) = self.db_path else {
            return (0, 0);
        };
        let db_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let wal_bytes = std::fs::metadata(wal_sidecar_path(path))
            .map(|m| m.len())
            .unwrap_or(0);
        (db_bytes, wal_bytes)
    }

    /// Query raw row counts and reclaimable byte estimates for `acp_timeline_items` rows with
    /// `kind = 'tool'`, covering both oversized (`> oversized_threshold_bytes` total JSON) and deep
    /// archival (`archived` session or `ts < cutoff_ts_ms`, trimming detail to `deep_detail_bytes`
    /// and stripping non-artifact `rawInput`/`rawOutput`).
    pub fn query_tool_timeline_raw_stats(
        &self,
        oversized_threshold_bytes: usize,
        deep_detail_bytes: usize,
        cutoff_ts_ms: i64,
    ) -> Result<ToolHistoryRawStats, StoreError> {
        let oversized_threshold = i64::try_from(oversized_threshold_bytes).unwrap_or(i64::MAX);
        let deep_threshold = i64::try_from(deep_detail_bytes).unwrap_or(i64::MAX);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let (tool_count, oversized_count, excess_bytes, deep_count, deep_bytes): (
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = conn.query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE
                    WHEN json_valid(t.item_json)
                     AND LENGTH(CAST(t.item_json AS BLOB)) > ?1
                    THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE
                    WHEN json_valid(t.item_json)
                     AND LENGTH(CAST(t.item_json AS BLOB)) > ?1
                    THEN MAX(0, LENGTH(CAST(t.item_json AS BLOB)) - ?1)
                    ELSE 0 END), 0),
                COALESCE(SUM(CASE
                    WHEN json_valid(t.item_json) AND (
                        LENGTH(CAST(t.item_json AS BLOB)) > ?1
                        OR (
                            (COALESCE(s.archived, 0) != 0 OR s.archived_at IS NOT NULL OR t.ts < ?3)
                            AND (
                                LENGTH(CAST(COALESCE(json_extract(t.item_json, '$.detail'), '') AS BLOB)) > ?2
                                OR (
                                    json_type(t.item_json, '$.rawInput') NOT IN ('null')
                                    AND (
                                        LENGTH(CAST(json_extract(t.item_json, '$.rawInput') AS BLOB)) > ?2
                                        OR COALESCE(
                                            json_extract(t.item_json, '$.rawInput.widgetId'),
                                            json_extract(t.item_json, '$.rawInput.artifactId'),
                                            json_extract(t.item_json, '$.rawInput.structuredContent.widgetId'),
                                            json_extract(t.item_json, '$.rawInput.structuredContent.artifactId'),
                                            json_extract(t.item_json, '$.rawInput.arguments.widgetId'),
                                            json_extract(t.item_json, '$.rawInput.arguments.artifactId'),
                                            json_extract(t.item_json, '$.rawInput.input.widgetId'),
                                            json_extract(t.item_json, '$.rawInput.input.artifactId'),
                                            json_extract(t.item_json, '$.rawInput.result.widgetId'),
                                            json_extract(t.item_json, '$.rawInput.result.artifactId'),
                                            json_extract(t.item_json, '$.rawInput.output.widgetId'),
                                            json_extract(t.item_json, '$.rawInput.output.artifactId')
                                        ) IS NULL
                                    )
                                )
                                OR (
                                    json_type(t.item_json, '$.rawOutput') NOT IN ('null')
                                    AND (
                                        LENGTH(CAST(json_extract(t.item_json, '$.rawOutput') AS BLOB)) > ?2
                                        OR COALESCE(
                                            json_extract(t.item_json, '$.rawOutput.widgetId'),
                                            json_extract(t.item_json, '$.rawOutput.artifactId'),
                                            json_extract(t.item_json, '$.rawOutput.structuredContent.widgetId'),
                                            json_extract(t.item_json, '$.rawOutput.structuredContent.artifactId'),
                                            json_extract(t.item_json, '$.rawOutput.arguments.widgetId'),
                                            json_extract(t.item_json, '$.rawOutput.arguments.artifactId'),
                                            json_extract(t.item_json, '$.rawOutput.input.widgetId'),
                                            json_extract(t.item_json, '$.rawOutput.input.artifactId'),
                                            json_extract(t.item_json, '$.rawOutput.result.widgetId'),
                                            json_extract(t.item_json, '$.rawOutput.result.artifactId'),
                                            json_extract(t.item_json, '$.rawOutput.output.widgetId'),
                                            json_extract(t.item_json, '$.rawOutput.output.artifactId')
                                        ) IS NULL
                                    )
                                )
                            )
                        )
                    ) THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE
                    WHEN json_valid(t.item_json) AND (
                        COALESCE(s.archived, 0) != 0 OR s.archived_at IS NOT NULL OR t.ts < ?3
                    ) THEN
                        MAX(0, LENGTH(CAST(COALESCE(json_extract(t.item_json, '$.detail'), '') AS BLOB)) - ?2)
                        + CASE
                            WHEN json_type(t.item_json, '$.rawInput') NOT IN ('null') THEN
                                CASE
                                    WHEN COALESCE(
                                        json_extract(t.item_json, '$.rawInput.widgetId'),
                                        json_extract(t.item_json, '$.rawInput.artifactId'),
                                        json_extract(t.item_json, '$.rawInput.structuredContent.widgetId'),
                                        json_extract(t.item_json, '$.rawInput.structuredContent.artifactId'),
                                        json_extract(t.item_json, '$.rawInput.arguments.widgetId'),
                                        json_extract(t.item_json, '$.rawInput.arguments.artifactId'),
                                        json_extract(t.item_json, '$.rawInput.input.widgetId'),
                                        json_extract(t.item_json, '$.rawInput.input.artifactId'),
                                        json_extract(t.item_json, '$.rawInput.result.widgetId'),
                                        json_extract(t.item_json, '$.rawInput.result.artifactId'),
                                        json_extract(t.item_json, '$.rawInput.output.widgetId'),
                                        json_extract(t.item_json, '$.rawInput.output.artifactId')
                                    ) IS NOT NULL
                                    THEN MAX(0, LENGTH(CAST(json_extract(t.item_json, '$.rawInput') AS BLOB)) - ?2)
                                    ELSE LENGTH(CAST(json_extract(t.item_json, '$.rawInput') AS BLOB))
                                END
                            ELSE 0
                        END
                        + CASE
                            WHEN json_type(t.item_json, '$.rawOutput') NOT IN ('null') THEN
                                CASE
                                    WHEN COALESCE(
                                        json_extract(t.item_json, '$.rawOutput.widgetId'),
                                        json_extract(t.item_json, '$.rawOutput.artifactId'),
                                        json_extract(t.item_json, '$.rawOutput.structuredContent.widgetId'),
                                        json_extract(t.item_json, '$.rawOutput.structuredContent.artifactId'),
                                        json_extract(t.item_json, '$.rawOutput.arguments.widgetId'),
                                        json_extract(t.item_json, '$.rawOutput.arguments.artifactId'),
                                        json_extract(t.item_json, '$.rawOutput.input.widgetId'),
                                        json_extract(t.item_json, '$.rawOutput.input.artifactId'),
                                        json_extract(t.item_json, '$.rawOutput.result.widgetId'),
                                        json_extract(t.item_json, '$.rawOutput.result.artifactId'),
                                        json_extract(t.item_json, '$.rawOutput.output.widgetId'),
                                        json_extract(t.item_json, '$.rawOutput.output.artifactId')
                                    ) IS NOT NULL
                                    THEN MAX(0, LENGTH(CAST(json_extract(t.item_json, '$.rawOutput') AS BLOB)) - ?2)
                                    ELSE LENGTH(CAST(json_extract(t.item_json, '$.rawOutput') AS BLOB))
                                END
                            ELSE 0
                        END
                    WHEN json_valid(t.item_json) AND LENGTH(CAST(t.item_json AS BLOB)) > ?1
                    THEN MAX(0, LENGTH(CAST(t.item_json AS BLOB)) - ?1)
                    ELSE 0 END), 0)
             FROM acp_timeline_items t
             LEFT JOIN acp_sessions s ON s.session_id = t.session_id
             WHERE t.kind = 'tool'",
            params![oversized_threshold, deep_threshold, cutoff_ts_ms],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )?;
        Ok(ToolHistoryRawStats {
            tool_item_count: tool_count.max(0) as u64,
            oversized_tool_item_count: oversized_count.max(0) as u64,
            oversized_excess_bytes: excess_bytes.max(0) as u64,
            deep_compact_tool_item_count: deep_count.max(0) as u64,
            deep_estimated_reclaimable_bytes: deep_bytes.max(0) as u64,
        })
    }

    /// Read a keyset-paginated batch of `kind = 'tool'` rows whose serialized JSON exceeds `threshold_bytes`.
    pub fn list_oversized_tool_timeline_rows_batch(
        &self,
        threshold_bytes: usize,
        after_key: Option<(&str, u64)>,
        limit: usize,
    ) -> Result<Vec<OversizedToolTimelineRow>, StoreError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let threshold = i64::try_from(threshold_bytes).unwrap_or(i64::MAX);
        let fetch_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut out = Vec::new();
        match after_key {
            Some((after_session_id, after_seq)) => {
                let after_seq_i64 = i64::try_from(after_seq).unwrap_or(i64::MAX);
                let mut stmt = conn.prepare_cached(
                    "SELECT session_id, seq, item_json
                     FROM acp_timeline_items
                     WHERE kind = 'tool'
                       AND json_valid(item_json)
                       AND LENGTH(CAST(item_json AS BLOB)) > ?1
                       AND (session_id > ?2 OR (session_id = ?2 AND seq > ?3))
                     ORDER BY session_id ASC, seq ASC
                     LIMIT ?4",
                )?;
                let rows = stmt.query_map(
                    params![threshold, after_session_id, after_seq_i64, fetch_limit],
                    |row| {
                        Ok(OversizedToolTimelineRow {
                            session_id: row.get(0)?,
                            seq: row.get::<_, i64>(1)?.max(0) as u64,
                            item_json: row.get(2)?,
                            is_archive_or_old: false,
                        })
                    },
                )?;
                for row in rows {
                    out.push(row?);
                }
            }
            None => {
                let mut stmt = conn.prepare_cached(
                    "SELECT session_id, seq, item_json
                     FROM acp_timeline_items
                     WHERE kind = 'tool'
                       AND json_valid(item_json)
                       AND LENGTH(CAST(item_json AS BLOB)) > ?1
                     ORDER BY session_id ASC, seq ASC
                     LIMIT ?2",
                )?;
                let rows = stmt.query_map(params![threshold, fetch_limit], |row| {
                    Ok(OversizedToolTimelineRow {
                        session_id: row.get(0)?,
                        seq: row.get::<_, i64>(1)?.max(0) as u64,
                        item_json: row.get(2)?,
                        is_archive_or_old: false,
                    })
                })?;
                for row in rows {
                    out.push(row?);
                }
            }
        }
        Ok(out)
    }

    /// Read a keyset-paginated batch of `kind = 'tool'` rows eligible for deep archival compaction
    /// (any oversized row, or any row belonging to an archived session or older than `cutoff_ts_ms`
    /// that still has oversized `detail` or removable/reducible `rawInput`/`rawOutput`).
    pub fn list_deep_compact_tool_timeline_rows_batch(
        &self,
        oversized_threshold_bytes: usize,
        deep_detail_bytes: usize,
        cutoff_ts_ms: i64,
        after_key: Option<(&str, u64)>,
        limit: usize,
    ) -> Result<Vec<OversizedToolTimelineRow>, StoreError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let oversized_threshold = i64::try_from(oversized_threshold_bytes).unwrap_or(i64::MAX);
        let deep_threshold = i64::try_from(deep_detail_bytes).unwrap_or(i64::MAX);
        let fetch_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut out = Vec::new();
        match after_key {
            Some((after_session_id, after_seq)) => {
                let after_seq_i64 = i64::try_from(after_seq).unwrap_or(i64::MAX);
                let mut stmt = conn.prepare_cached(
                    "SELECT
                        t.session_id,
                        t.seq,
                        t.item_json,
                        CASE
                            WHEN COALESCE(s.archived, 0) != 0 OR s.archived_at IS NOT NULL OR t.ts < ?3
                            THEN 1 ELSE 0
                        END
                     FROM acp_timeline_items t
                     LEFT JOIN acp_sessions s ON s.session_id = t.session_id
                     WHERE t.kind = 'tool'
                       AND json_valid(t.item_json)
                       AND (
                           LENGTH(CAST(t.item_json AS BLOB)) > ?1
                           OR (
                               (COALESCE(s.archived, 0) != 0 OR s.archived_at IS NOT NULL OR t.ts < ?3)
                               AND (
                                   LENGTH(CAST(COALESCE(json_extract(t.item_json, '$.detail'), '') AS BLOB)) > ?2
                                   OR (
                                       json_type(t.item_json, '$.rawInput') NOT IN ('null')
                                       AND (
                                           LENGTH(CAST(json_extract(t.item_json, '$.rawInput') AS BLOB)) > ?2
                                           OR COALESCE(
                                               json_extract(t.item_json, '$.rawInput.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.structuredContent.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.structuredContent.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.arguments.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.arguments.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.input.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.input.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.result.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.result.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.output.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.output.artifactId')
                                           ) IS NULL
                                       )
                                   )
                                   OR (
                                       json_type(t.item_json, '$.rawOutput') NOT IN ('null')
                                       AND (
                                           LENGTH(CAST(json_extract(t.item_json, '$.rawOutput') AS BLOB)) > ?2
                                           OR COALESCE(
                                               json_extract(t.item_json, '$.rawOutput.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.structuredContent.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.structuredContent.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.arguments.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.arguments.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.input.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.input.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.result.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.result.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.output.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.output.artifactId')
                                           ) IS NULL
                                       )
                                   )
                               )
                           )
                       )
                       AND (t.session_id > ?4 OR (t.session_id = ?4 AND t.seq > ?5))
                     ORDER BY t.session_id ASC, t.seq ASC
                     LIMIT ?6",
                )?;
                let rows = stmt.query_map(
                    params![
                        oversized_threshold,
                        deep_threshold,
                        cutoff_ts_ms,
                        after_session_id,
                        after_seq_i64,
                        fetch_limit
                    ],
                    |row| {
                        Ok(OversizedToolTimelineRow {
                            session_id: row.get(0)?,
                            seq: row.get::<_, i64>(1)?.max(0) as u64,
                            item_json: row.get(2)?,
                            is_archive_or_old: row.get::<_, i64>(3)? != 0,
                        })
                    },
                )?;
                for row in rows {
                    out.push(row?);
                }
            }
            None => {
                let mut stmt = conn.prepare_cached(
                    "SELECT
                        t.session_id,
                        t.seq,
                        t.item_json,
                        CASE
                            WHEN COALESCE(s.archived, 0) != 0 OR s.archived_at IS NOT NULL OR t.ts < ?3
                            THEN 1 ELSE 0
                        END
                     FROM acp_timeline_items t
                     LEFT JOIN acp_sessions s ON s.session_id = t.session_id
                     WHERE t.kind = 'tool'
                       AND json_valid(t.item_json)
                       AND (
                           LENGTH(CAST(t.item_json AS BLOB)) > ?1
                           OR (
                               (COALESCE(s.archived, 0) != 0 OR s.archived_at IS NOT NULL OR t.ts < ?3)
                               AND (
                                   LENGTH(CAST(COALESCE(json_extract(t.item_json, '$.detail'), '') AS BLOB)) > ?2
                                   OR (
                                       json_type(t.item_json, '$.rawInput') NOT IN ('null')
                                       AND (
                                           LENGTH(CAST(json_extract(t.item_json, '$.rawInput') AS BLOB)) > ?2
                                           OR COALESCE(
                                               json_extract(t.item_json, '$.rawInput.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.structuredContent.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.structuredContent.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.arguments.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.arguments.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.input.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.input.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.result.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.result.artifactId'),
                                               json_extract(t.item_json, '$.rawInput.output.widgetId'),
                                               json_extract(t.item_json, '$.rawInput.output.artifactId')
                                           ) IS NULL
                                       )
                                   )
                                   OR (
                                       json_type(t.item_json, '$.rawOutput') NOT IN ('null')
                                       AND (
                                           LENGTH(CAST(json_extract(t.item_json, '$.rawOutput') AS BLOB)) > ?2
                                           OR COALESCE(
                                               json_extract(t.item_json, '$.rawOutput.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.structuredContent.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.structuredContent.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.arguments.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.arguments.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.input.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.input.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.result.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.result.artifactId'),
                                               json_extract(t.item_json, '$.rawOutput.output.widgetId'),
                                               json_extract(t.item_json, '$.rawOutput.output.artifactId')
                                           ) IS NULL
                                       )
                                   )
                               )
                           )
                       )
                     ORDER BY t.session_id ASC, t.seq ASC
                     LIMIT ?4",
                )?;
                let rows = stmt.query_map(
                    params![
                        oversized_threshold,
                        deep_threshold,
                        cutoff_ts_ms,
                        fetch_limit
                    ],
                    |row| {
                        Ok(OversizedToolTimelineRow {
                            session_id: row.get(0)?,
                            seq: row.get::<_, i64>(1)?.max(0) as u64,
                            item_json: row.get(2)?,
                            is_archive_or_old: row.get::<_, i64>(3)? != 0,
                        })
                    },
                )?;
                for row in rows {
                    out.push(row?);
                }
            }
        }
        Ok(out)
    }

    /// Update `item_json` in place for `kind = 'tool'` rows only inside a single transaction.
    pub fn update_tool_timeline_item_jsons_batch(
        &self,
        updates: &[(String, u64, String)],
    ) -> Result<usize, StoreError> {
        if updates.is_empty() {
            return Ok(0);
        }
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let tx = conn.unchecked_transaction()?;
        let mut updated = 0usize;
        {
            let mut stmt = tx.prepare_cached(
                "UPDATE acp_timeline_items
                 SET item_json = ?1
                 WHERE session_id = ?2 AND seq = ?3 AND kind = 'tool'",
            )?;
            for (session_id, seq, item_json) in updates {
                let seq_i64 = i64::try_from(*seq).unwrap_or(i64::MAX);
                updated += stmt.execute(params![item_json, session_id, seq_i64])?;
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    /// Checkpoint and truncate WAL, run `VACUUM`, then truncate WAL again to return free pages to the OS.
    pub fn checkpoint_and_vacuum(&self) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let _: Option<i64> = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |row| row.get(0))
            .optional()?;
        conn.execute_batch("VACUUM;")?;
        let _: Option<i64> = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |row| row.get(0))
            .optional()?;
        Ok(())
    }
}
