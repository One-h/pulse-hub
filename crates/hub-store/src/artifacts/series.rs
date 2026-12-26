use crate::error::StoreError;
use crate::StateStore;
use hub_contracts::series::{
    ArtifactSeriesMetaSummary, ArtifactSeriesMetric, ArtifactSeriesSnapshot,
    MAX_ARTIFACT_SERIES_SNAPSHOTS, MAX_SERIES_BATCH_KEYS,
};
use rusqlite::{params, params_from_iter, OptionalExtension, Row};

fn map_series_snapshot_row(row: &Row<'_>) -> rusqlite::Result<ArtifactSeriesSnapshot> {
    let seq_i64: i64 = row.get(1)?;
    let version_i64: i64 = row.get(5)?;
    let metrics_raw: String = row.get(8)?;
    let metrics: Vec<ArtifactSeriesMetric> = serde_json::from_str(&metrics_raw).unwrap_or_default();
    Ok(ArtifactSeriesSnapshot {
        series_key: row.get(0)?,
        seq: u64::try_from(seq_i64).unwrap_or(0),
        artifact_id: row.get(2)?,
        widget_id: row.get(3)?,
        schedule_id: row.get(4)?,
        version: u32::try_from(version_i64).unwrap_or(1),
        title: row.get(6)?,
        summary: row.get(7)?,
        metrics,
        recorded_at: row.get(9)?,
    })
}

const SELECT_SERIES_COLS: &str = "
    series_key, seq, artifact_id, widget_id, schedule_id, version, title, summary, metrics_json, recorded_at
";

impl StateStore {
    /// Persist one lightweight series snapshot and atomically prune older entries beyond `max_keep`.
    /// Returns `(saved_snapshot, total_remaining_count)`.
    pub fn append_artifact_series_snapshot(
        &self,
        snapshot: &ArtifactSeriesSnapshot,
        max_keep: usize,
    ) -> Result<(ArtifactSeriesSnapshot, usize), StoreError> {
        let keep = max_keep.clamp(1, MAX_ARTIFACT_SERIES_SNAPSHOTS);
        let metrics_json = serde_json::to_string(&snapshot.metrics)?;

        let mut conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let tx = conn.transaction()?;

        let prev_seq_i64: Option<i64> = tx
            .query_row(
                "SELECT seq FROM artifact_series_snapshots
                 WHERE series_key = ?1
                 ORDER BY seq DESC
                 LIMIT 1",
                params![snapshot.series_key],
                |r| r.get(0),
            )
            .optional()?;
        let next_seq = prev_seq_i64
            .and_then(|v| u64::try_from(v).ok())
            .unwrap_or(0)
            .saturating_add(1);
        let seq_i64 = i64::try_from(next_seq).unwrap_or(i64::MAX);

        tx.execute(
            "INSERT INTO artifact_series_snapshots (
                series_key, seq, artifact_id, widget_id, schedule_id,
                version, title, summary, metrics_json, recorded_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                snapshot.series_key,
                seq_i64,
                snapshot.artifact_id,
                snapshot.widget_id,
                snapshot.schedule_id,
                i64::from(snapshot.version),
                snapshot.title,
                snapshot.summary,
                metrics_json,
                snapshot.recorded_at,
            ],
        )?;

        let keep_i64 = i64::try_from(keep).unwrap_or(MAX_ARTIFACT_SERIES_SNAPSHOTS as i64);
        tx.execute(
            "DELETE FROM artifact_series_snapshots
             WHERE series_key = ?1
               AND seq NOT IN (
                   SELECT seq FROM artifact_series_snapshots
                   WHERE series_key = ?1
                   ORDER BY seq DESC
                   LIMIT ?2
               )",
            params![snapshot.series_key, keep_i64],
        )?;

        let total_i64: i64 = tx.query_row(
            "SELECT COUNT(*) FROM artifact_series_snapshots WHERE series_key = ?1",
            params![snapshot.series_key],
            |r| r.get(0),
        )?;

        tx.commit()?;

        let mut saved = snapshot.clone();
        saved.seq = next_seq;
        Ok((saved, usize::try_from(total_i64).unwrap_or(0)))
    }

    /// Fetch the most recent `limit` snapshots for `series_key` ordered chronologically (ASC by `seq`),
    /// along with the total retained snapshot count.
    pub fn list_artifact_series_snapshots(
        &self,
        series_key: &str,
        limit: usize,
    ) -> Result<(Vec<ArtifactSeriesSnapshot>, usize), StoreError> {
        let clamped_limit = limit.clamp(1, MAX_ARTIFACT_SERIES_SNAPSHOTS);
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;

        let total_i64: i64 = conn.query_row(
            "SELECT COUNT(*) FROM artifact_series_snapshots WHERE series_key = ?1",
            params![series_key],
            |r| r.get(0),
        )?;
        let total = usize::try_from(total_i64).unwrap_or(0);
        if total == 0 {
            return Ok((Vec::new(), 0));
        }

        let sql = format!(
            "SELECT {SELECT_SERIES_COLS}
             FROM artifact_series_snapshots
             WHERE series_key = ?1
             ORDER BY seq DESC
             LIMIT ?2"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![series_key, i64::try_from(clamped_limit).unwrap_or(60)],
            map_series_snapshot_row,
        )?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out.reverse();
        Ok((out, total))
    }

    /// Single-query batch lookup returning snapshot counts and recency timestamps for up to
    /// [`MAX_SERIES_BATCH_KEYS`] series keys (avoids N+1 header queries).
    pub fn batch_artifact_series_meta(
        &self,
        series_keys: &[String],
    ) -> Result<Vec<ArtifactSeriesMetaSummary>, StoreError> {
        if series_keys.is_empty() {
            return Ok(Vec::new());
        }
        let mut dedup: Vec<String> =
            Vec::with_capacity(series_keys.len().min(MAX_SERIES_BATCH_KEYS));
        for raw in series_keys {
            let clean = raw.trim();
            if clean.is_empty() || dedup.iter().any(|s| s == clean) {
                continue;
            }
            dedup.push(clean.to_string());
            if dedup.len() >= MAX_SERIES_BATCH_KEYS {
                break;
            }
        }
        if dedup.is_empty() {
            return Ok(Vec::new());
        }

        let placeholders = std::iter::repeat_n("?", dedup.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT series_key, COUNT(*), MAX(recorded_at)
             FROM artifact_series_snapshots
             WHERE series_key IN ({placeholders})
             GROUP BY series_key"
        );
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(dedup.iter()), |r| {
            let count_i64: i64 = r.get(1)?;
            Ok(ArtifactSeriesMetaSummary {
                series_key: r.get(0)?,
                snapshot_count: usize::try_from(count_i64).unwrap_or(0),
                latest_recorded_at: r.get(2)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Fetch the most recent snapshot matching either an explicit `series_key` or a `schedule_id`.
    pub fn get_latest_series_snapshot_for_schedule(
        &self,
        schedule_id: &str,
        series_key: Option<&str>,
    ) -> Result<Option<ArtifactSeriesSnapshot>, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        if let Some(key) = series_key.map(str::trim).filter(|s| !s.is_empty()) {
            let sql = format!(
                "SELECT {SELECT_SERIES_COLS}
                 FROM artifact_series_snapshots
                 WHERE series_key = ?1
                 ORDER BY seq DESC
                 LIMIT 1"
            );
            return conn
                .query_row(&sql, params![key], map_series_snapshot_row)
                .optional()
                .map_err(Into::into);
        }
        let clean_sched = schedule_id.trim();
        if clean_sched.is_empty() {
            return Ok(None);
        }
        let sql = format!(
            "SELECT {SELECT_SERIES_COLS}
             FROM artifact_series_snapshots
             WHERE schedule_id = ?1
             ORDER BY recorded_at DESC, seq DESC
             LIMIT 1"
        );
        conn.query_row(&sql, params![clean_sched], map_series_snapshot_row)
            .optional()
            .map_err(Into::into)
    }

    /// Delete all snapshots associated with a `series_key`.
    pub fn delete_artifact_series_snapshots(&self, series_key: &str) -> Result<usize, StoreError> {
        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;
        let affected = conn.execute(
            "DELETE FROM artifact_series_snapshots WHERE series_key = ?1",
            params![series_key],
        )?;
        Ok(affected)
    }
}
