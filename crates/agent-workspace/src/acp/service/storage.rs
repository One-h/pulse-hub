use super::{AcpSessionError, AcpSessionService};
use crate::acp::types::compact_tool_payload_for_storage;
use hub_contracts::acp::{
    truncate_tool_detail_for_storage, AcpTimelineEntry, AcpTimelineMessageKind,
    DEFAULT_TOOL_DETAIL_MAX_BYTES,
};
use hub_contracts::desktop::{StorageCompactResultDto, StorageStatsDto};

const COMPACT_BATCH_SIZE: usize = 200;

fn compact_tool_entry_in_place(entry: &mut AcpTimelineEntry, max_bytes: usize) -> bool {
    if entry.kind != AcpTimelineMessageKind::Tool {
        return false;
    }
    let mut changed = false;

    if let Some(detail) = entry.detail.as_deref() {
        if let Some(trimmed) = truncate_tool_detail_for_storage(detail, max_bytes) {
            entry.detail = Some(trimmed);
            changed = true;
        }
    }

    if let Some(raw_input) = entry.raw_input.take() {
        let (next, was_changed) = compact_tool_payload_for_storage(raw_input, max_bytes);
        entry.raw_input = Some(next);
        changed |= was_changed;
    }

    if let Some(raw_output) = entry.raw_output.take() {
        let (next, was_changed) = compact_tool_payload_for_storage(raw_output, max_bytes);
        entry.raw_output = Some(next);
        changed |= was_changed;
    }

    changed
}

impl AcpSessionService {
    /// Inspect local database + WAL sizes and estimate space reclaimable from oversized `tool` timeline rows.
    pub fn get_storage_stats(&self) -> Result<StorageStatsDto, AcpSessionError> {
        let (db_bytes, wal_bytes) = self.store.db_file_sizes();
        let raw = self
            .store
            .query_tool_timeline_raw_stats(DEFAULT_TOOL_DETAIL_MAX_BYTES)?;
        Ok(StorageStatsDto {
            db_bytes,
            wal_bytes,
            total_bytes: db_bytes.saturating_add(wal_bytes),
            tool_item_count: raw.tool_item_count,
            oversized_tool_item_count: raw.oversized_tool_item_count,
            estimated_reclaimable_bytes: raw.oversized_excess_bytes,
        })
    }

    /// Safely trim oversized historical `tool` timeline payloads in place without deleting sessions or
    /// modifying `user`/`assistant`/`thought`/`permission`/`error` rows, then checkpoint WAL and `VACUUM`.
    pub fn compact_tool_history(&self) -> Result<StorageCompactResultDto, AcpSessionError> {
        let (db_before, wal_before) = self.store.db_file_sizes();
        let before_bytes = db_before.saturating_add(wal_before);

        let mut cursor: Option<(String, u64)> = None;
        let mut trimmed_tool_items: u64 = 0;

        loop {
            let after_ref = cursor.as_ref().map(|(sid, seq)| (sid.as_str(), *seq));
            let rows = self.store.list_oversized_tool_timeline_rows_batch(
                DEFAULT_TOOL_DETAIL_MAX_BYTES,
                after_ref,
                COMPACT_BATCH_SIZE,
            )?;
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
                if !compact_tool_entry_in_place(&mut entry, DEFAULT_TOOL_DETAIL_MAX_BYTES) {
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
        })
    }
}
