use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::rich::{
    validate_rich_step_note, RichArtifactHistoryMeta, RichArtifactStepSnapshot, RichStepMeta,
    MAX_RICH_HISTORY_STEPS,
};
use rusqlite::{params, OptionalExtension};
use serde_json::Value;

impl StateStore {
    pub fn get_latest_rich_step_state(
        &self,
        artifact_id: &str,
    ) -> Result<Option<Value>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let raw_json: Option<String> = conn
            .query_row(
                "SELECT state_json
                 FROM artifact_rich_steps
                 WHERE artifact_id = ?1
                 ORDER BY seq DESC
                 LIMIT 1",
                params![artifact_id],
                |r| r.get(0),
            )
            .optional()?;
        match raw_json {
            Some(raw) => Ok(Some(serde_json::from_str(&raw)?)),
            None => Ok(None),
        }
    }

    pub fn append_rich_step(
        &self,
        artifact_id: &str,
        note: Option<&str>,
        added_block_ids: &[String],
        added_shape_ids: &[String],
        next_state: &Value,
        ts: i64,
    ) -> Result<RichStepMeta, StoreError> {
        let clean_note = validate_rich_step_note(note)?;
        let state_json = serde_json::to_string(next_state)?;
        let added_blocks_json = serde_json::to_string(added_block_ids)?;
        let added_shapes_json = serde_json::to_string(added_shape_ids)?;

        let mut conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let tx = conn.transaction()?;

        let prev_seq_i64: Option<i64> = tx
            .query_row(
                "SELECT seq
                 FROM artifact_rich_steps
                 WHERE artifact_id = ?1
                 ORDER BY seq DESC
                 LIMIT 1",
                params![artifact_id],
                |r| r.get(0),
            )
            .optional()?;

        let prev_seq = prev_seq_i64
            .and_then(|v| u64::try_from(v).ok())
            .unwrap_or(0);
        let next_seq = prev_seq.saturating_add(1);
        let seq_i64 = i64::try_from(next_seq).unwrap_or(i64::MAX);

        tx.execute(
            "INSERT INTO artifact_rich_steps (
                artifact_id, seq, ts, note, added_block_ids_json, added_shape_ids_json, state_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                artifact_id,
                seq_i64,
                ts,
                clean_note,
                added_blocks_json,
                added_shapes_json,
                state_json,
            ],
        )?;

        let max_keep = i64::try_from(MAX_RICH_HISTORY_STEPS).unwrap_or(120);
        tx.execute(
            "DELETE FROM artifact_rich_steps
             WHERE artifact_id = ?1
               AND seq NOT IN (
                   SELECT seq FROM artifact_rich_steps
                   WHERE artifact_id = ?1
                   ORDER BY seq DESC
                   LIMIT ?2
               )",
            params![artifact_id, max_keep],
        )?;

        tx.commit()?;

        Ok(RichStepMeta {
            seq: next_seq,
            ts,
            note: clean_note,
            added_block_ids: added_block_ids.to_vec(),
            added_shape_ids: added_shape_ids.to_vec(),
        })
    }

    pub fn get_rich_history_meta(
        &self,
        artifact_id: &str,
        widget_id: &str,
    ) -> Result<RichArtifactHistoryMeta, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT seq, ts, note, added_block_ids_json, added_shape_ids_json
             FROM artifact_rich_steps
             WHERE artifact_id = ?1
             ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map(params![artifact_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;

        let mut steps = Vec::new();
        for row in rows {
            let (seq_i64, ts, note, added_blocks_raw, added_shapes_raw) = row?;
            let added_block_ids: Vec<String> = serde_json::from_str(&added_blocks_raw)?;
            let added_shape_ids: Vec<String> = serde_json::from_str(&added_shapes_raw)?;
            steps.push(RichStepMeta {
                seq: u64::try_from(seq_i64).unwrap_or(0),
                ts,
                note,
                added_block_ids,
                added_shape_ids,
            });
        }

        let total_steps = steps.len();
        let min_seq = steps.first().map_or(0, |s| s.seq);
        let latest_seq = steps.last().map_or(0, |s| s.seq);

        Ok(RichArtifactHistoryMeta {
            artifact_id: artifact_id.to_string(),
            widget_id: widget_id.to_string(),
            total_steps,
            min_seq,
            latest_seq,
            steps,
        })
    }

    pub fn read_rich_step_snapshot(
        &self,
        artifact_id: &str,
        widget_id: &str,
        up_to_seq: Option<u64>,
    ) -> Result<RichArtifactStepSnapshot, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        type RowTuple = (i64, i64, Option<String>, String, String, String);

        let row: Option<RowTuple> = if let Some(cutoff) = up_to_seq {
            let cutoff_i64 = i64::try_from(cutoff).unwrap_or(i64::MAX);
            conn.query_row(
                "SELECT seq, ts, note, added_block_ids_json, added_shape_ids_json, state_json
                 FROM artifact_rich_steps
                 WHERE artifact_id = ?1 AND seq <= ?2
                 ORDER BY seq DESC
                 LIMIT 1",
                params![artifact_id, cutoff_i64],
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
            .optional()?
        } else {
            conn.query_row(
                "SELECT seq, ts, note, added_block_ids_json, added_shape_ids_json, state_json
                 FROM artifact_rich_steps
                 WHERE artifact_id = ?1
                 ORDER BY seq DESC
                 LIMIT 1",
                params![artifact_id],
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
            .optional()?
        };

        let Some((seq_i64, ts, note, added_blocks_raw, added_shapes_raw, state_raw)) = row else {
            return Err(StoreError::InvalidRichHistory(match up_to_seq {
                Some(seq) => format!(
                    "rich artifact '{artifact_id}' has no step snapshot at or before step {seq}"
                ),
                None => format!("rich artifact '{artifact_id}' has no step history"),
            }));
        };

        let added_block_ids: Vec<String> = serde_json::from_str(&added_blocks_raw)?;
        let added_shape_ids: Vec<String> = serde_json::from_str(&added_shapes_raw)?;
        let state: Value = serde_json::from_str(&state_raw)?;

        Ok(RichArtifactStepSnapshot {
            artifact_id: artifact_id.to_string(),
            widget_id: widget_id.to_string(),
            seq: u64::try_from(seq_i64).unwrap_or(0),
            ts,
            note,
            added_block_ids,
            added_shape_ids,
            state,
        })
    }

    pub fn delete_artifact_rich_history(&self, artifact_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM artifact_rich_steps WHERE artifact_id = ?1",
            params![artifact_id],
        )?;
        Ok(())
    }
}
