use super::{AcpSessionError, AcpSessionService};
use crate::acp::types::{deep_compact_tool_entry_in_place, enforce_tool_entry_storage_budget};
use core_bus::EventBus;
use hub_contracts::acp::{AcpTimelineEntry, AcpTimelineMessageKind, DEFAULT_TOOL_DETAIL_MAX_BYTES};
use hub_contracts::desktop::{
    StorageCompactMode, StorageCompactOptionsDto, StorageCompactResultDto, StorageStatsDto,
    DEFAULT_TOOL_DEEP_COMPACT_DETAIL_MAX_BYTES, DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS,
    MAX_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS,
};

const COMPACT_BATCH_SIZE: usize = 200;
const MS_PER_DAY: i64 = 86_400_000;

fn normalize_archive_older_than_days(raw: Option<u32>) -> u32 {
    raw.unwrap_or(DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS)
        .clamp(1, MAX_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS)
}

fn cutoff_ts_for_days(now_ms: i64, days: u32) -> i64 {
    now_ms.saturating_sub(i64::from(days).saturating_mul(MS_PER_DAY))
}

impl AcpSessionService {
    /// Inspect local database + WAL sizes and estimate space reclaimable under both
    /// standard (`> 16 KB` cap + dedup) and deep archival compaction modes.
    pub fn get_storage_stats(&self) -> Result<StorageStatsDto, AcpSessionError> {
        let (db_bytes, wal_bytes) = self.store.db_file_sizes();
        let archive_older_than_days = DEFAULT_TOOL_DEEP_COMPACT_OLDER_THAN_DAYS;
        let cutoff_ts_ms = cutoff_ts_for_days(EventBus::now_ms(), archive_older_than_days);
        let raw = self.store.query_tool_timeline_raw_stats(
            DEFAULT_TOOL_DETAIL_MAX_BYTES,
            DEFAULT_TOOL_DEEP_COMPACT_DETAIL_MAX_BYTES,
            cutoff_ts_ms,
        )?;
        Ok(StorageStatsDto {
            db_bytes,
            wal_bytes,
            total_bytes: db_bytes.saturating_add(wal_bytes),
            tool_item_count: raw.tool_item_count,
            oversized_tool_item_count: raw.oversized_tool_item_count,
            estimated_reclaimable_bytes: raw.oversized_excess_bytes,
            deep_compact_tool_item_count: raw.deep_compact_tool_item_count,
            deep_estimated_reclaimable_bytes: raw.deep_estimated_reclaimable_bytes,
            archive_older_than_days,
        })
    }

    /// Safely trim oversized historical `tool` timeline payloads in place without deleting sessions or
    /// modifying `user`/`assistant`/`thought`/`permission`/`error` rows, then checkpoint WAL and `VACUUM`.
    pub fn compact_tool_history(&self) -> Result<StorageCompactResultDto, AcpSessionError> {
        self.compact_tool_history_with_options(StorageCompactOptionsDto::default())
    }

    /// Compact historical `tool` timeline rows using either `oversized_only` (default, strict 16 KB cap
    /// plus deduplication) or `deep_archived` (also trims archived sessions and tool logs older than
    /// `archive_older_than_days` down to `<= 1 KB` detail while preserving all dialogs and artifact links).
    pub fn compact_tool_history_with_options(
        &self,
        options: StorageCompactOptionsDto,
    ) -> Result<StorageCompactResultDto, AcpSessionError> {
        let mode = options.mode;
        let days = normalize_archive_older_than_days(options.archive_older_than_days);
        let cutoff_ts_ms = cutoff_ts_for_days(EventBus::now_ms(), days);

        let (db_before, wal_before) = self.store.db_file_sizes();
        let before_bytes = db_before.saturating_add(wal_before);

        let mut cursor: Option<(String, u64)> = None;
        let mut trimmed_tool_items: u64 = 0;

        loop {
            let after_ref = cursor.as_ref().map(|(sid, seq)| (sid.as_str(), *seq));
            let rows = match mode {
                StorageCompactMode::OversizedOnly => {
                    self.store.list_oversized_tool_timeline_rows_batch(
                        DEFAULT_TOOL_DETAIL_MAX_BYTES,
                        after_ref,
                        COMPACT_BATCH_SIZE,
                    )?
                }
                StorageCompactMode::DeepArchived => {
                    self.store.list_deep_compact_tool_timeline_rows_batch(
                        DEFAULT_TOOL_DETAIL_MAX_BYTES,
                        DEFAULT_TOOL_DEEP_COMPACT_DETAIL_MAX_BYTES,
                        cutoff_ts_ms,
                        after_ref,
                        COMPACT_BATCH_SIZE,
                    )?
                }
            };
            if rows.is_empty() {
                break;
            }
            let last = rows.last().map(|r| (r.session_id.clone(), r.seq));
            let mut updates = Vec::new();
            for row in rows {
                let Ok(mut entry) = serde_json::from_str::<AcpTimelineEntry>(&row.item_json) else {
                    continue;
                };
                if entry.kind != AcpTimelineMessageKind::Tool {
                    continue;
                }
                let changed = match mode {
                    StorageCompactMode::DeepArchived if row.is_archive_or_old => {
                        deep_compact_tool_entry_in_place(
                            &mut entry,
                            DEFAULT_TOOL_DEEP_COMPACT_DETAIL_MAX_BYTES,
                            DEFAULT_TOOL_DETAIL_MAX_BYTES,
                        )
                    }
                    _ => {
                        enforce_tool_entry_storage_budget(&mut entry, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                    }
                };
                if !changed {
                    continue;
                }
                let Ok(next_json) = serde_json::to_string(&entry) else {
                    continue;
                };
                if next_json.len() < row.item_json.len() {
                    updates.push((row.session_id, row.seq, next_json));
                }
            }
            if !updates.is_empty() {
                let written = self.store.update_tool_timeline_item_jsons_batch(&updates)?;
                trimmed_tool_items = trimmed_tool_items.saturating_add(written as u64);
            }
            cursor = last;
        }

        self.store.checkpoint_and_vacuum()?;

        let (db_after, wal_after) = self.store.db_file_sizes();
        let after_bytes = db_after.saturating_add(wal_after);
        Ok(StorageCompactResultDto {
            trimmed_tool_items,
            before_bytes,
            after_bytes,
            reclaimed_bytes: before_bytes.saturating_sub(after_bytes),
            mode,
        })
    }
}
