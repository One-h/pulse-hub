use crate::error::StoreError;
use crate::StateStore;
use rusqlite::{params, OptionalExtension};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolHistoryRawStats {
    pub tool_item_count: u64,
    pub oversized_tool_item_count: u64,
    pub oversized_excess_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OversizedToolTimelineRow {
    pub session_id: String,
    pub seq: u64,
    pub item_json: String,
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

    /// Query raw row counts and excess byte length for `acp_timeline_items` rows with `kind = 'tool'`.
    pub fn query_tool_timeline_raw_stats(
        &self,
        threshold_bytes: usize,
    ) -> Result<ToolHistoryRawStats, StoreError> {
        let threshold = i64::try_from(threshold_bytes).unwrap_or(i64::MAX);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let (tool_count, oversized_count, excess_bytes): (i64, i64, i64) = conn.query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE
                    WHEN LENGTH(CAST(item_json AS BLOB)) > ?1 AND json_valid(item_json) AND (
                        LENGTH(CAST(COALESCE(json_extract(item_json, '$.detail'), '') AS BLOB)) > ?1
                        OR LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawInput'), '') AS BLOB)) > ?1
                        OR LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawOutput'), '') AS BLOB)) > ?1
                    ) THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE
                    WHEN LENGTH(CAST(item_json AS BLOB)) > ?1 AND json_valid(item_json) THEN
                        MAX(0, LENGTH(CAST(COALESCE(json_extract(item_json, '$.detail'), '') AS BLOB)) - ?1)
                        + MAX(0, LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawInput'), '') AS BLOB)) - ?1)
                        + MAX(0, LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawOutput'), '') AS BLOB)) - ?1)
                    ELSE 0 END), 0)
             FROM acp_timeline_items
             WHERE kind = 'tool'",
            params![threshold],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        Ok(ToolHistoryRawStats {
            tool_item_count: tool_count.max(0) as u64,
            oversized_tool_item_count: oversized_count.max(0) as u64,
            oversized_excess_bytes: excess_bytes.max(0) as u64,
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
                       AND LENGTH(CAST(item_json AS BLOB)) > ?1
                       AND json_valid(item_json)
                       AND (
                           LENGTH(CAST(COALESCE(json_extract(item_json, '$.detail'), '') AS BLOB)) > ?1
                           OR LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawInput'), '') AS BLOB)) > ?1
                           OR LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawOutput'), '') AS BLOB)) > ?1
                       )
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
                       AND LENGTH(CAST(item_json AS BLOB)) > ?1
                       AND json_valid(item_json)
                       AND (
                           LENGTH(CAST(COALESCE(json_extract(item_json, '$.detail'), '') AS BLOB)) > ?1
                           OR LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawInput'), '') AS BLOB)) > ?1
                           OR LENGTH(CAST(COALESCE(json_extract(item_json, '$.rawOutput'), '') AS BLOB)) > ?1
                       )
                     ORDER BY session_id ASC, seq ASC
                     LIMIT ?2",
                )?;
                let rows = stmt.query_map(params![threshold, fetch_limit], |row| {
                    Ok(OversizedToolTimelineRow {
                        session_id: row.get(0)?,
                        seq: row.get::<_, i64>(1)?.max(0) as u64,
                        item_json: row.get(2)?,
                    })
                })?;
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
