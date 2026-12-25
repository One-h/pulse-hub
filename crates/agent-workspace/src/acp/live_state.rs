use super::types::compact_tool_payload_for_storage;
use core_bus::BusError;
use hub_contracts::acp::{
    truncate_tool_detail_for_storage, AcpDispatchSource, AcpPermissionDecision, AcpPermissionMode,
    AcpPermissionOption, AcpPromptAttachment, AcpSessionStatus, AcpTimelineEntry, AcpTimelineItem,
    AcpTimelineMessageKind, AcpTimelinePage, DEFAULT_TOOL_DETAIL_MAX_BYTES,
};
use hub_store::{AcpTimelineSummary, StateStore};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::RwLock;

const MAX_LIVE_TIMELINE_CACHE_LEN: usize = 200;

#[derive(Debug, Clone)]
pub struct AcpLiveSessionMeta {
    pub session_id: String,
    pub canvas_id: String,
    pub title: String,
    pub engine: String,
    pub model: Option<String>,
    pub permission_mode: AcpPermissionMode,
    pub auto_deliver_artifacts: bool,
    pub observer_paused: bool,
    pub cwd: String,
    pub remote_session_id: Option<String>,
    pub status: AcpSessionStatus,
    pub last_error: Option<String>,
    pub archived: bool,
    pub visible: bool,
    pub connected: bool,
    pub is_drawer: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct AcpToolCallDelta {
    pub tool_call_id: Option<String>,
    pub title: String,
    pub title_explicit: bool,
    pub status: String,
    pub tool_kind: Option<String>,
    pub detail: Option<String>,
    pub raw_input: Option<Value>,
    pub raw_output: Option<Value>,
    pub locations: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct AcpPermissionDelta {
    pub request_id: String,
    pub tool_call_id: Option<String>,
    pub title: String,
    pub tool_kind: Option<String>,
    pub raw_input: Option<Value>,
    pub options: Vec<AcpPermissionOption>,
}

#[derive(Default)]
struct AcpLiveInner {
    sessions: HashMap<String, AcpLiveSessionMeta>,
    timelines: HashMap<String, Vec<AcpTimelineEntry>>,
    dirty_tail: HashMap<String, u64>,
}

pub struct AcpLiveStore {
    store: StateStore,
    inner: RwLock<AcpLiveInner>,
}

fn is_tool_running(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "running" | "in_progress" | "pending" | "started"
    )
}

impl AcpLiveStore {
    pub fn new(store: StateStore) -> Self {
        Self {
            store,
            inner: RwLock::new(AcpLiveInner::default()),
        }
    }

    pub fn register_session(&self, meta: AcpLiveSessionMeta) {
        if let Ok(mut guard) = self.inner.write() {
            match guard.sessions.get_mut(&meta.session_id) {
                Some(existing) => {
                    existing.canvas_id = meta.canvas_id;
                    existing.title = meta.title;
                    existing.engine = meta.engine;
                    existing.cwd = meta.cwd;
                    existing.archived = meta.archived;
                    existing.visible = meta.visible;
                    existing.is_drawer = meta.is_drawer;
                    existing.permission_mode = meta.permission_mode;
                    existing.auto_deliver_artifacts = meta.auto_deliver_artifacts;
                    existing.observer_paused = meta.observer_paused;
                    if meta.remote_session_id.is_some() {
                        existing.remote_session_id = meta.remote_session_id;
                    }
                    if meta.model.is_some() {
                        existing.model = meta.model;
                    }
                    existing.updated_at = existing.updated_at.max(meta.updated_at);
                }
                None => {
                    guard.sessions.insert(meta.session_id.clone(), meta);
                }
            }
        }
    }

    pub fn set_connected(&self, session_id: &str, connected: bool, updated_at: i64) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.connected = connected;
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
    }

    pub fn update_remote_meta(
        &self,
        session_id: &str,
        remote_session_id: Option<&str>,
        model: Option<&str>,
        updated_at: i64,
    ) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                if let Some(rsid) = remote_session_id.map(str::trim).filter(|s| !s.is_empty()) {
                    meta.remote_session_id = Some(rsid.to_string());
                }
                if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
                    meta.model = Some(m.to_string());
                }
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let clean_rsid = remote_session_id.map(str::trim).filter(|s| !s.is_empty());
        let clean_model = model.map(str::trim).filter(|s| !s.is_empty());
        let _ = self.store.update_acp_session_runtime_meta(
            session_id,
            clean_rsid,
            clean_model,
            updated_at,
        );
    }

    pub fn set_permission_mode(
        &self,
        session_id: &str,
        permission_mode: AcpPermissionMode,
        updated_at: i64,
    ) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.permission_mode = permission_mode;
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let _ =
            self.store
                .update_acp_session_permission_mode(session_id, permission_mode, updated_at);
    }

    pub fn set_auto_deliver_artifacts(
        &self,
        session_id: &str,
        auto_deliver_artifacts: bool,
        updated_at: i64,
    ) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.auto_deliver_artifacts = auto_deliver_artifacts;
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let _ = self.store.update_acp_session_auto_deliver_artifacts(
            session_id,
            auto_deliver_artifacts,
            updated_at,
        );
    }

    pub fn set_observer_paused(&self, session_id: &str, observer_paused: bool, updated_at: i64) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.observer_paused = observer_paused;
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let _ =
            self.store
                .update_acp_session_observer_paused(session_id, observer_paused, updated_at);
    }

    pub fn update_title(&self, session_id: &str, title: &str, updated_at: i64) {
        let clean = title.trim();
        if clean.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.title = clean.to_string();
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let _ = self
            .store
            .update_acp_session_title(session_id, clean, updated_at);
    }

    pub fn set_archived_state(
        &self,
        session_id: &str,
        canvas_id: Option<&str>,
        visible: bool,
        archived: bool,
        updated_at: i64,
    ) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                if let Some(cid) = canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
                    meta.canvas_id = cid.to_string();
                }
                meta.visible = visible;
                meta.archived = archived;
                if archived {
                    meta.connected = false;
                    if matches!(
                        meta.status,
                        AcpSessionStatus::Running | AcpSessionStatus::Waiting
                    ) {
                        meta.status = AcpSessionStatus::Idle;
                    }
                }
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
    }

    pub fn update_status(
        &self,
        session_id: &str,
        status: AcpSessionStatus,
        last_error: Option<&str>,
        updated_at: i64,
    ) {
        let flush_entry = if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.status = status;
                meta.last_error = last_error.map(ToString::to_string);
                meta.updated_at = meta.updated_at.max(updated_at);
            }
            if matches!(
                status,
                AcpSessionStatus::Idle | AcpSessionStatus::Done | AcpSessionStatus::Error
            ) {
                Self::take_dirty_tail_entry(&mut guard, session_id)
            } else {
                None
            }
        } else {
            None
        };

        if let Some(entry) = flush_entry {
            let _ = self.store.upsert_acp_timeline_items_batch(
                session_id,
                std::slice::from_ref(&entry),
                updated_at,
            );
        }
        let _ = self
            .store
            .update_acp_session_status(session_id, status, last_error, updated_at);
    }

    pub fn append_user_prompt(&self, session_id: &str, text: &str, ts: i64) {
        self.append_user_prompt_with_attachments(session_id, text, None, None, Vec::new(), ts);
    }

    pub fn append_user_prompt_with_source(
        &self,
        session_id: &str,
        text: &str,
        prompt_id: Option<&str>,
        source: Option<AcpDispatchSource>,
        ts: i64,
    ) {
        self.append_user_prompt_with_attachments(
            session_id,
            text,
            prompt_id,
            source,
            Vec::new(),
            ts,
        );
    }

    pub fn append_user_prompt_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        prompt_id: Option<&str>,
        source: Option<AcpDispatchSource>,
        attachments: Vec<AcpPromptAttachment>,
        ts: i64,
    ) {
        let clean = text.trim();
        if clean.is_empty() && attachments.is_empty() {
            return;
        }
        let clean_prompt_id = prompt_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let (flushed, entry) = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let flushed = Self::take_dirty_tail_entry(&mut guard, session_id);
            let entries = Self::ensure_loaded_mut(&mut guard, &self.store, session_id);
            if let Some(pid) = clean_prompt_id.as_deref() {
                if entries.iter().any(|e| {
                    e.kind == AcpTimelineMessageKind::User && e.prompt_id.as_deref() == Some(pid)
                }) {
                    if let Some(prev) = flushed {
                        drop(guard);
                        let _ = self.store.upsert_acp_timeline_items_batch(
                            session_id,
                            std::slice::from_ref(&prev),
                            prev.ts,
                        );
                    }
                    return;
                }
            }
            let seq = entries.last().map_or(1, |e| e.seq.saturating_add(1));
            let entry = AcpTimelineEntry {
                id: clean_prompt_id
                    .clone()
                    .unwrap_or_else(|| format!("u-{seq}")),
                seq,
                kind: AcpTimelineMessageKind::User,
                text: Some(clean.to_string()),
                tool_call_id: None,
                title: None,
                status: None,
                tool_kind: None,
                detail: None,
                raw_input: None,
                raw_output: None,
                locations: Vec::new(),
                request_id: None,
                options: Vec::new(),
                decision: None,
                error_summary: None,
                prompt_id: clean_prompt_id,
                source,
                attachments,
                ts,
            };
            entries.push(entry.clone());
            Self::trim_cached_tail(entries, None);
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.updated_at = meta.updated_at.max(ts);
            }
            (flushed, entry)
        };

        let mut batch = Vec::with_capacity(2);
        if let Some(prev) = flushed {
            batch.push(prev);
        }
        batch.push(entry);
        let _ = self
            .store
            .upsert_acp_timeline_items_batch(session_id, &batch, ts);
    }

    pub fn append_thought_chunk(&self, session_id: &str, text: &str, ts: i64) {
        self.append_streaming_chunk(session_id, AcpTimelineMessageKind::Thought, "th", text, ts);
    }

    pub fn append_text_chunk(&self, session_id: &str, text: &str, ts: i64) {
        self.append_streaming_chunk(session_id, AcpTimelineMessageKind::Assistant, "a", text, ts);
    }

    fn append_streaming_chunk(
        &self,
        session_id: &str,
        kind: AcpTimelineMessageKind,
        id_prefix: &str,
        text: &str,
        ts: i64,
    ) {
        if text.is_empty() {
            return;
        }
        let flushed = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let existing_tail_seq = guard
                .timelines
                .get(session_id)
                .and_then(|v| v.last())
                .filter(|last| last.kind == kind)
                .map(|last| last.seq);

            if let Some(tail_seq) = existing_tail_seq {
                if let Some(entries) = guard.timelines.get_mut(session_id) {
                    if let Some(last) = entries.last_mut() {
                        let buf = last.text.get_or_insert_with(String::new);
                        buf.push_str(text);
                        last.ts = ts;
                    }
                }
                guard.dirty_tail.insert(session_id.to_string(), tail_seq);
                if let Some(meta) = guard.sessions.get_mut(session_id) {
                    meta.updated_at = meta.updated_at.max(ts);
                }
                None
            } else {
                let flushed = Self::take_dirty_tail_entry(&mut guard, session_id);
                let entries = Self::ensure_loaded_mut(&mut guard, &self.store, session_id);
                if let Some(last) = entries.last_mut().filter(|e| e.kind == kind) {
                    let seq = last.seq;
                    let buf = last.text.get_or_insert_with(String::new);
                    buf.push_str(text);
                    last.ts = ts;
                    guard.dirty_tail.insert(session_id.to_string(), seq);
                } else {
                    let seq = entries.last().map_or(1, |e| e.seq.saturating_add(1));
                    entries.push(AcpTimelineEntry {
                        id: format!("{id_prefix}-{seq}"),
                        seq,
                        kind,
                        text: Some(text.to_string()),
                        tool_call_id: None,
                        title: None,
                        status: None,
                        tool_kind: None,
                        detail: None,
                        raw_input: None,
                        raw_output: None,
                        locations: Vec::new(),
                        request_id: None,
                        options: Vec::new(),
                        decision: None,
                        error_summary: None,
                        prompt_id: None,
                        source: None,
                        attachments: Vec::new(),
                        ts,
                    });
                    Self::trim_cached_tail(entries, Some(seq));
                    guard.dirty_tail.insert(session_id.to_string(), seq);
                }
                if let Some(meta) = guard.sessions.get_mut(session_id) {
                    meta.updated_at = meta.updated_at.max(ts);
                }
                flushed
            }
        };

        if let Some(prev) = flushed {
            let _ = self.store.upsert_acp_timeline_items_batch(
                session_id,
                std::slice::from_ref(&prev),
                prev.ts,
            );
        }
    }

    pub fn record_tool_call(&self, session_id: &str, delta: AcpToolCallDelta, ts: i64) {
        let (flushed, entry) = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let flushed = Self::take_dirty_tail_entry(&mut guard, session_id);
            let entries = Self::ensure_loaded_mut(&mut guard, &self.store, session_id);

            let mut match_idx: Option<usize> = None;
            for (idx, cur) in entries.iter().enumerate().rev() {
                if cur.kind == AcpTimelineMessageKind::User {
                    break;
                }
                if cur.kind != AcpTimelineMessageKind::Tool {
                    continue;
                }
                if let Some(ref cid) = delta.tool_call_id {
                    if cur.tool_call_id.as_deref() == Some(cid.as_str()) {
                        match_idx = Some(idx);
                        break;
                    }
                } else if cur.title.as_deref() == Some(delta.title.as_str())
                    && cur.status.as_deref().is_some_and(is_tool_running)
                    && idx + 1 == entries.len()
                {
                    match_idx = Some(idx);
                    break;
                }
            }

            let entry = if let Some(idx) = match_idx {
                let existing = &mut entries[idx];
                let should_update_title = (delta.title_explicit && !delta.title.trim().is_empty())
                    || existing
                        .title
                        .as_deref()
                        .is_none_or(|t| t.trim().is_empty());
                if should_update_title {
                    existing.title = Some(delta.title);
                }
                if !delta.status.trim().is_empty() {
                    existing.status = Some(delta.status);
                }
                if delta.tool_kind.is_some() {
                    existing.tool_kind = delta.tool_kind;
                }
                if let Some(d) = delta.detail {
                    existing.detail = Some(
                        truncate_tool_detail_for_storage(&d, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                            .unwrap_or(d),
                    );
                }
                if let Some(raw_in) = delta.raw_input {
                    existing.raw_input = Some(
                        compact_tool_payload_for_storage(raw_in, DEFAULT_TOOL_DETAIL_MAX_BYTES).0,
                    );
                }
                if let Some(raw_out) = delta.raw_output {
                    existing.raw_output = Some(
                        compact_tool_payload_for_storage(raw_out, DEFAULT_TOOL_DETAIL_MAX_BYTES).0,
                    );
                }
                if !delta.locations.is_empty() {
                    existing.locations = delta.locations;
                }
                existing.ts = ts;
                existing.clone()
            } else {
                let seq = entries.last().map_or(1, |e| e.seq.saturating_add(1));
                let bounded_detail = delta.detail.map(|d| {
                    truncate_tool_detail_for_storage(&d, DEFAULT_TOOL_DETAIL_MAX_BYTES).unwrap_or(d)
                });
                let bounded_raw_input = delta.raw_input.map(|raw_in| {
                    compact_tool_payload_for_storage(raw_in, DEFAULT_TOOL_DETAIL_MAX_BYTES).0
                });
                let bounded_raw_output = delta.raw_output.map(|raw_out| {
                    compact_tool_payload_for_storage(raw_out, DEFAULT_TOOL_DETAIL_MAX_BYTES).0
                });
                let created = AcpTimelineEntry {
                    id: format!("tc-{seq}"),
                    seq,
                    kind: AcpTimelineMessageKind::Tool,
                    text: None,
                    tool_call_id: delta.tool_call_id,
                    title: Some(delta.title),
                    status: Some(delta.status),
                    tool_kind: delta.tool_kind,
                    detail: bounded_detail,
                    raw_input: bounded_raw_input,
                    raw_output: bounded_raw_output,
                    locations: delta.locations,
                    request_id: None,
                    options: Vec::new(),
                    decision: None,
                    error_summary: None,
                    prompt_id: None,
                    source: None,
                    attachments: Vec::new(),
                    ts,
                };
                entries.push(created.clone());
                Self::trim_cached_tail(entries, None);
                created
            };

            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.updated_at = meta.updated_at.max(ts);
            }
            (flushed, entry)
        };

        let mut batch = Vec::with_capacity(2);
        if let Some(prev) = flushed {
            batch.push(prev);
        }
        batch.push(entry);
        let _ = self
            .store
            .upsert_acp_timeline_items_batch(session_id, &batch, ts);
    }

    pub fn record_permission_request(&self, session_id: &str, delta: AcpPermissionDelta, ts: i64) {
        let (flushed, entry_opt) = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let flushed = Self::take_dirty_tail_entry(&mut guard, session_id);
            let entries = Self::ensure_loaded_mut(&mut guard, &self.store, session_id);
            let exists = entries.iter().any(|item| {
                item.kind == AcpTimelineMessageKind::Permission
                    && item.request_id.as_deref() == Some(delta.request_id.as_str())
            });
            let created = if exists {
                None
            } else {
                let seq = entries.last().map_or(1, |e| e.seq.saturating_add(1));
                let item = AcpTimelineEntry {
                    id: format!("perm-{seq}"),
                    seq,
                    kind: AcpTimelineMessageKind::Permission,
                    text: None,
                    tool_call_id: delta.tool_call_id,
                    title: Some(delta.title),
                    status: Some("pending".into()),
                    tool_kind: delta.tool_kind,
                    detail: None,
                    raw_input: delta.raw_input,
                    raw_output: None,
                    locations: Vec::new(),
                    request_id: Some(delta.request_id),
                    options: delta.options,
                    decision: None,
                    error_summary: None,
                    prompt_id: None,
                    source: None,
                    attachments: Vec::new(),
                    ts,
                };
                entries.push(item.clone());
                Self::trim_cached_tail(entries, None);
                Some(item)
            };
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.updated_at = meta.updated_at.max(ts);
            }
            (flushed, created)
        };

        let mut batch = Vec::with_capacity(2);
        if let Some(prev) = flushed {
            batch.push(prev);
        }
        if let Some(entry) = entry_opt {
            batch.push(entry);
        }
        if !batch.is_empty() {
            let _ = self
                .store
                .upsert_acp_timeline_items_batch(session_id, &batch, ts);
        }
    }

    pub fn record_permission_resolved(
        &self,
        session_id: &str,
        request_id: &str,
        decision: AcpPermissionDecision,
        ts: i64,
    ) {
        let mut updated = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let entries = Self::ensure_loaded_mut(&mut guard, &self.store, session_id);
            let mut found = None;
            for item in entries.iter_mut() {
                if item.kind == AcpTimelineMessageKind::Permission
                    && item.request_id.as_deref() == Some(request_id)
                {
                    item.decision = Some(decision);
                    item.status = Some("resolved".into());
                    item.ts = ts;
                    found = Some(item.clone());
                    break;
                }
            }
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.updated_at = meta.updated_at.max(ts);
            }
            found
        };

        if updated.is_none() {
            if let Ok(pending) = self.store.list_acp_timeline_pending_permissions(session_id) {
                if let Some(mut item) = pending
                    .into_iter()
                    .find(|e| e.request_id.as_deref() == Some(request_id))
                {
                    item.decision = Some(decision);
                    item.status = Some("resolved".into());
                    item.ts = ts;
                    updated = Some(item);
                }
            }
        }

        if let Some(entry) = updated {
            let _ = self.store.upsert_acp_timeline_items_batch(
                session_id,
                std::slice::from_ref(&entry),
                ts,
            );
        }
    }

    pub fn record_error(&self, session_id: &str, summary: &str, detail: &str, ts: i64) {
        let (flushed, entry) = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            let flushed = Self::take_dirty_tail_entry(&mut guard, session_id);
            let entries = Self::ensure_loaded_mut(&mut guard, &self.store, session_id);
            let seq = entries.last().map_or(1, |e| e.seq.saturating_add(1));
            let entry = AcpTimelineEntry {
                id: format!("err-{seq}"),
                seq,
                kind: AcpTimelineMessageKind::Error,
                text: Some(detail.to_string()),
                tool_call_id: None,
                title: None,
                status: Some("error".into()),
                tool_kind: None,
                detail: Some(detail.to_string()),
                raw_input: None,
                raw_output: None,
                locations: Vec::new(),
                request_id: None,
                options: Vec::new(),
                decision: None,
                error_summary: Some(summary.to_string()),
                prompt_id: None,
                source: None,
                attachments: Vec::new(),
                ts,
            };
            entries.push(entry.clone());
            Self::trim_cached_tail(entries, None);
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.updated_at = meta.updated_at.max(ts);
            }
            (flushed, entry)
        };

        let mut batch = Vec::with_capacity(2);
        if let Some(prev) = flushed {
            batch.push(prev);
        }
        batch.push(entry);
        let _ = self
            .store
            .upsert_acp_timeline_items_batch(session_id, &batch, ts);
    }

    pub fn flush_session(&self, session_id: &str) {
        let entry_opt = {
            let Ok(mut guard) = self.inner.write() else {
                return;
            };
            Self::take_dirty_tail_entry(&mut guard, session_id)
        };
        if let Some(entry) = entry_opt {
            let _ = self.store.upsert_acp_timeline_items_batch(
                session_id,
                std::slice::from_ref(&entry),
                entry.ts,
            );
        }
    }

    /// Incrementally sync an external `AcpTimelineItem` slice into `acp_timeline_items`,
    /// writing only new or changed entries and truncating any removed trailing rows.
    pub fn sync_timeline_items(
        &self,
        session_id: &str,
        items: &[AcpTimelineItem],
        updated_at: i64,
    ) -> Result<usize, BusError> {
        self.flush_session(session_id);
        let existing = self.store.list_acp_timeline_entries(session_id)?;
        let prev_max_seq = existing.last().map(|e| e.seq).unwrap_or(0);
        let existing_by_seq: HashMap<u64, &AcpTimelineEntry> =
            existing.iter().map(|e| (e.seq, e)).collect();

        let mut desired = Vec::with_capacity(items.len());
        let mut dirty = Vec::new();
        for (idx, item) in items.iter().enumerate() {
            let seq = (idx + 1) as u64;
            let mut candidate = AcpTimelineEntry::from_timeline_item(seq, item);
            if candidate.kind == AcpTimelineMessageKind::Tool {
                if let Some(d) = candidate.detail.take() {
                    candidate.detail = Some(
                        truncate_tool_detail_for_storage(&d, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                            .unwrap_or(d),
                    );
                }
            }
            let normalized_item = candidate.to_timeline_item();
            let is_unchanged = existing_by_seq
                .get(&seq)
                .is_some_and(|prev| prev.to_timeline_item() == normalized_item);
            if !is_unchanged {
                dirty.push(candidate.clone());
            }
            desired.push(candidate);
        }

        let written = if !dirty.is_empty() {
            self.store
                .upsert_acp_timeline_items_batch(session_id, &dirty, updated_at)?
        } else {
            0
        };
        let new_max_seq = desired.len() as u64;
        if prev_max_seq > new_max_seq {
            let _ =
                self.store
                    .truncate_acp_timeline_after_seq(session_id, new_max_seq, updated_at)?;
        }

        if let Ok(mut guard) = self.inner.write() {
            guard.dirty_tail.remove(session_id);
            let tail_start = desired.len().saturating_sub(MAX_LIVE_TIMELINE_CACHE_LEN);
            guard
                .timelines
                .insert(session_id.to_string(), desired[tail_start..].to_vec());
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        Ok(written)
    }

    pub fn reset_session_timeline(&self, session_id: &str, updated_at: i64) {
        if let Ok(mut guard) = self.inner.write() {
            guard.timelines.insert(session_id.to_string(), Vec::new());
            guard.dirty_tail.remove(session_id);
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.remote_session_id = None;
                meta.status = AcpSessionStatus::Idle;
                meta.last_error = None;
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let _ = self
            .store
            .reset_acp_session_timeline_tx(session_id, updated_at);
    }

    pub fn set_canvas_id(&self, session_id: &str, canvas_id: &str, updated_at: i64) {
        let clean = canvas_id.trim();
        if clean.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                meta.canvas_id = clean.to_string();
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
        let _ = self
            .store
            .update_acp_session_canvas(session_id, clean, updated_at);
    }

    pub fn clear_session_runtime_meta(
        &self,
        session_id: &str,
        clear_remote_id: bool,
        clear_model: bool,
        updated_at: i64,
    ) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(meta) = guard.sessions.get_mut(session_id) {
                if clear_remote_id {
                    meta.remote_session_id = None;
                }
                if clear_model {
                    meta.model = None;
                }
                meta.updated_at = meta.updated_at.max(updated_at);
            }
        }
    }

    pub fn remove_session(&self, session_id: &str) {
        if let Ok(mut guard) = self.inner.write() {
            guard.sessions.remove(session_id);
            guard.timelines.remove(session_id);
            guard.dirty_tail.remove(session_id);
        }
    }

    pub fn get_timeline(&self, session_id: &str) -> Result<Vec<AcpTimelineEntry>, BusError> {
        self.flush_session(session_id);
        Ok(self.store.list_acp_timeline_entries(session_id)?)
    }

    /// Return timeline entries with `seq >= min_seq` from the live in-memory tail when cached
    /// (falling back to SQLite when not yet loaded), preserving in-flight streaming tail updates
    /// without forcing a SQLite write on every incremental observer check.
    pub fn get_live_timeline_since(
        &self,
        session_id: &str,
        min_seq: u64,
    ) -> Result<Vec<AcpTimelineEntry>, BusError> {
        if let Ok(guard) = self.inner.read() {
            if let Some(entries) = guard.timelines.get(session_id) {
                let first_seq = entries.first().map(|e| e.seq).unwrap_or(u64::MAX);
                if min_seq >= first_seq || entries.len() < MAX_LIVE_TIMELINE_CACHE_LEN {
                    return Ok(entries
                        .iter()
                        .filter(|e| e.seq >= min_seq)
                        .cloned()
                        .collect());
                }
            }
        }
        self.flush_session(session_id);
        let all = self.store.list_acp_timeline_entries(session_id)?;
        Ok(all.into_iter().filter(|e| e.seq >= min_seq).collect())
    }

    pub fn get_timeline_page(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        limit: usize,
    ) -> Result<AcpTimelinePage, BusError> {
        self.flush_session(session_id);
        Ok(self
            .store
            .list_acp_timeline_page(session_id, before_seq, limit)?)
    }

    pub fn get_pending_permissions(
        &self,
        session_id: &str,
    ) -> Result<Vec<AcpTimelineEntry>, BusError> {
        Ok(self
            .store
            .list_acp_timeline_pending_permissions(session_id)?)
    }

    pub fn get_timeline_summary(&self, session_id: &str) -> Result<AcpTimelineSummary, BusError> {
        self.flush_session(session_id);
        Ok(self.store.get_acp_timeline_summary(session_id)?)
    }

    pub fn list_live_sessions(&self) -> Vec<AcpLiveSessionMeta> {
        self.inner
            .read()
            .map(|guard| guard.sessions.values().cloned().collect())
            .unwrap_or_default()
    }

    pub fn get_live_session(&self, session_id: &str) -> Option<AcpLiveSessionMeta> {
        self.inner
            .read()
            .ok()
            .and_then(|guard| guard.sessions.get(session_id).cloned())
    }

    fn trim_cached_tail(entries: &mut Vec<AcpTimelineEntry>, protected_seq: Option<u64>) {
        if entries.len() <= MAX_LIVE_TIMELINE_CACHE_LEN + 32 {
            return;
        }
        let target_drain = entries.len().saturating_sub(MAX_LIVE_TIMELINE_CACHE_LEN);
        let safe_drain = match protected_seq {
            Some(seq) => entries
                .iter()
                .position(|e| e.seq == seq)
                .map_or(target_drain, |pos| target_drain.min(pos)),
            None => target_drain,
        };
        if safe_drain > 0 {
            entries.drain(..safe_drain);
        }
    }

    fn ensure_loaded_mut<'a>(
        inner: &'a mut AcpLiveInner,
        store: &StateStore,
        session_id: &str,
    ) -> &'a mut Vec<AcpTimelineEntry> {
        if !inner.timelines.contains_key(session_id) {
            let loaded = store
                .list_acp_timeline_page(session_id, None, MAX_LIVE_TIMELINE_CACHE_LEN)
                .map(|page| page.entries)
                .unwrap_or_default();
            inner.timelines.insert(session_id.to_string(), loaded);
        }
        inner.timelines.entry(session_id.to_string()).or_default()
    }

    fn take_dirty_tail_entry(
        inner: &mut AcpLiveInner,
        session_id: &str,
    ) -> Option<AcpTimelineEntry> {
        let seq = inner.dirty_tail.remove(session_id)?;
        inner
            .timelines
            .get(session_id)
            .and_then(|entries| entries.iter().find(|e| e.seq == seq))
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hub_contracts::acp::{AcpPermissionDecision, AcpPermissionOption, AcpSessionCardRecord};
    use serde_json::json;

    #[test]
    fn acp_live_store_merges_streams_tools_permissions_and_flushes() {
        let store = StateStore::open_in_memory().expect("open store");
        store
            .create_canvas("c1", "Main Canvas")
            .expect("create canvas");
        store
            .upsert_acp_session(&AcpSessionCardRecord {
                session_id: "sess-1".into(),
                canvas_id: "c1".into(),
                title: "Session 1".into(),
                engine: "codex".into(),
                command: None,
                args: Vec::new(),
                cwd: "/tmp/repo".into(),
                remote_session_id: None,
                model: None,
                system_prompt: None,
                parent_session_id: None,
                archived: false,
                x: 0.0,
                y: 0.0,
                w: 480,
                h: 360,
                visible: true,
                z_index: 1,
                pinned: false,
                status: AcpSessionStatus::Running,
                last_error: None,
                model_id: None,
                available_models: vec![],
                model_switch_supported: true,
                thought_level: None,
                available_thought_levels: vec![],
                thought_level_switch_supported: false,
                permission_mode: AcpPermissionMode::Ask,
                auto_deliver_artifacts: false,
                observer_paused: false,
                prompt_capabilities: None,
                timeline: vec![],
                total_timeline_count: None,
                has_more_history: None,
                oldest_timeline_seq: None,
                archived_at: None,
                created_at: 100,
                updated_at: 100,
            })
            .expect("upsert session");

        let live = AcpLiveStore::new(store.clone());
        live.register_session(AcpLiveSessionMeta {
            session_id: "sess-1".into(),
            canvas_id: "c1".into(),
            title: "Session 1".into(),
            engine: "codex".into(),
            model: None,
            permission_mode: AcpPermissionMode::Ask,
            auto_deliver_artifacts: false,
            observer_paused: false,
            cwd: "/tmp/repo".into(),
            remote_session_id: None,
            status: AcpSessionStatus::Running,
            last_error: None,
            archived: false,
            visible: true,
            connected: true,
            is_drawer: false,
            created_at: 100,
            updated_at: 100,
        });

        live.append_user_prompt("sess-1", "Check git status", 200);
        live.append_thought_chunk("sess-1", "Thinking ", 210);
        live.append_thought_chunk("sess-1", "first...", 220);
        live.record_tool_call(
            "sess-1",
            AcpToolCallDelta {
                tool_call_id: Some("tc-1".into()),
                title: "Run shell".into(),
                title_explicit: true,
                status: "running".into(),
                tool_kind: Some("execute".into()),
                detail: Some("git status".into()),
                raw_input: Some(json!({ "cmd": "git status" })),
                raw_output: None,
                locations: vec!["src/main.rs".into()],
            },
            230,
        );
        // Subsequent tool_call_update without explicit title should keep "Run shell" and merge raw_output.
        live.record_tool_call(
            "sess-1",
            AcpToolCallDelta {
                tool_call_id: Some("tc-1".into()),
                title: "tc-1".into(),
                title_explicit: false,
                status: "completed".into(),
                tool_kind: None,
                detail: None,
                raw_input: None,
                raw_output: Some(json!({ "stdout": "clean" })),
                locations: Vec::new(),
            },
            240,
        );
        live.record_permission_request(
            "sess-1",
            AcpPermissionDelta {
                request_id: "perm-1".into(),
                tool_call_id: Some("tc-2".into()),
                title: "Write file".into(),
                tool_kind: Some("edit".into()),
                raw_input: Some(json!({ "path": "README.md" })),
                options: vec![AcpPermissionOption {
                    option_id: "allow".into(),
                    name: "Allow once".into(),
                    kind: "allow_once".into(),
                }],
            },
            250,
        );
        live.record_permission_resolved("sess-1", "perm-1", AcpPermissionDecision::AllowOnce, 260);
        live.append_text_chunk("sess-1", "Working ", 270);
        live.append_text_chunk("sess-1", "tree clean.", 280);
        live.flush_session("sess-1");

        let timeline = live.get_timeline("sess-1").expect("live timeline");
        assert_eq!(timeline.len(), 5);
        assert_eq!(timeline[0].kind, AcpTimelineMessageKind::User);
        assert_eq!(timeline[0].text.as_deref(), Some("Check git status"));
        assert_eq!(timeline[1].kind, AcpTimelineMessageKind::Thought);
        assert_eq!(timeline[1].text.as_deref(), Some("Thinking first..."));
        assert_eq!(timeline[2].kind, AcpTimelineMessageKind::Tool);
        assert_eq!(timeline[2].title.as_deref(), Some("Run shell"));
        assert_eq!(timeline[2].status.as_deref(), Some("completed"));
        assert_eq!(timeline[2].raw_input, Some(json!({ "cmd": "git status" })));
        assert_eq!(timeline[2].raw_output, Some(json!({ "stdout": "clean" })));
        assert_eq!(timeline[2].locations, vec!["src/main.rs".to_string()]);
        assert_eq!(timeline[3].kind, AcpTimelineMessageKind::Permission);
        assert_eq!(timeline[3].status.as_deref(), Some("resolved"));
        assert_eq!(timeline[3].decision, Some(AcpPermissionDecision::AllowOnce));
        assert_eq!(timeline[4].kind, AcpTimelineMessageKind::Assistant);
        assert_eq!(timeline[4].text.as_deref(), Some("Working tree clean."));

        let persisted = store
            .list_acp_timeline_entries("sess-1")
            .expect("persisted timeline");
        assert_eq!(persisted.len(), 5);
        assert_eq!(persisted[4].text.as_deref(), Some("Working tree clean."));
    }
}
