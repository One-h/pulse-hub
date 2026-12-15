use super::{
    AcpListForMcpParams, AcpReadForMcpParams, AcpSessionError, AcpSessionService, CardRecordSeed,
    MergedAcpSession,
};
use crate::acp::live_state::AcpLiveSessionMeta;
use crate::acp::prompts::{strip_injected_acp_prompt_context, summarize_acp_preview};
use crate::acp::types::{AcpSessionStatusInfo, ACP_DRAWER_SESSION_ID};
use core_bus::{redact_sensitive_string, sanitize_context_value, EventBus};
use hub_contracts::acp::{
    is_acp_observer_session_id, AcpListResult, AcpMcpSessionSummary, AcpPendingPermissionInfo,
    AcpPermissionOption, AcpReadResult, AcpReadTimelineMessage, AcpSessionCardRecord,
    AcpTimelineEntry, AcpTimelineMessageKind, AcpTimelinePage,
};
use hub_contracts::canvas::{CanvasInfo, DEFAULT_CANVAS_ID};
use hub_contracts::ipc::{AcpObserverSessionStatusSnapshot, AcpSessionTimelineSnapshot};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

impl AcpSessionService {
    /// Single unified merge rule combining persisted SQLite record, live cache (`AcpLiveStore`),
    /// and active pool session state (`AcpSessionPool`).
    pub fn merge_session_state(
        stored: Option<AcpSessionCardRecord>,
        live: Option<AcpLiveSessionMeta>,
        pool: Option<AcpSessionStatusInfo>,
    ) -> Option<MergedAcpSession> {
        let mut connected = false;
        let mut is_drawer;
        let mut rec = match stored {
            Some(existing) => {
                is_drawer = existing.session_id == ACP_DRAWER_SESSION_ID;
                existing
            }
            None => {
                if let Some(ref live_meta) = live {
                    is_drawer = live_meta.is_drawer;
                    connected = live_meta.connected;
                    Self::default_card_record(CardRecordSeed {
                        session_id: live_meta.session_id.clone(),
                        canvas_id: live_meta.canvas_id.clone(),
                        title: live_meta.title.clone(),
                        engine: live_meta.engine.clone(),
                        cwd: live_meta.cwd.clone(),
                        visible: live_meta.visible,
                        created_at: live_meta.created_at,
                        updated_at: live_meta.updated_at,
                    })
                } else if let Some(ref pool_info) = pool {
                    is_drawer = pool_info.session_id == ACP_DRAWER_SESSION_ID;
                    connected = pool_info.connected;
                    let now = EventBus::now_ms();
                    Self::default_card_record(CardRecordSeed {
                        session_id: pool_info.session_id.clone(),
                        canvas_id: DEFAULT_CANVAS_ID.to_string(),
                        title: pool_info.title.clone(),
                        engine: pool_info.engine.clone(),
                        cwd: pool_info.cwd.clone(),
                        visible: !is_drawer,
                        created_at: now,
                        updated_at: now,
                    })
                } else {
                    return None;
                }
            }
        };

        if let Some(live_meta) = live {
            apply_live_meta(&mut rec, live_meta, &mut connected, &mut is_drawer);
        }
        if let Some(pool_info) = pool {
            apply_pool_info(&mut rec, pool_info, &mut connected);
        }

        Some(MergedAcpSession {
            record: rec,
            connected,
            is_drawer,
        })
    }

    async fn merge_with_runtime(
        &self,
        session_id: &str,
        stored: Option<AcpSessionCardRecord>,
    ) -> Option<MergedAcpSession> {
        let live = self.acp_pool.acp_state().get_live_session(session_id);
        let pool = self.acp_pool.session_status(session_id).await;
        Self::merge_session_state(stored, live, pool)
    }

    pub async fn merge_record(&self, rec: AcpSessionCardRecord) -> AcpSessionCardRecord {
        let session_id = rec.session_id.clone();
        self.merge_with_runtime(&session_id, Some(rec))
            .await
            .map(|m| m.record)
            .expect("stored record guarantees merged session")
    }

    pub async fn read_merged(
        &self,
        session_id: &str,
    ) -> Result<Option<MergedAcpSession>, AcpSessionError> {
        let stored = self
            .store
            .get_acp_session_with_timeline_limit(session_id, 0)?;
        Ok(self.merge_with_runtime(session_id, stored).await)
    }

    pub fn get_stored_session(
        &self,
        session_id: &str,
        timeline_limit: usize,
    ) -> Result<Option<AcpSessionCardRecord>, AcpSessionError> {
        Ok(self
            .store
            .get_acp_session_with_timeline_limit(session_id, timeline_limit)?)
    }

    pub fn list_stored_sessions(
        &self,
        canvas_id: Option<&str>,
    ) -> Result<Vec<AcpSessionCardRecord>, AcpSessionError> {
        Ok(self.store.list_acp_sessions(canvas_id)?)
    }

    fn resolve_active_canvas(&self) -> Result<CanvasInfo, AcpSessionError> {
        let store = &self.store;
        let settings = store.load_desktop_settings()?;
        let preferred_id = settings.active_canvas_id.trim();
        if !preferred_id.is_empty() {
            if let Some(canvas) = store.get_canvas(preferred_id)? {
                return Ok(canvas);
            }
        }
        if let Some(default_canvas) = store.get_canvas(DEFAULT_CANVAS_ID)? {
            return Ok(default_canvas);
        }
        Ok(CanvasInfo {
            id: DEFAULT_CANVAS_ID.into(),
            name: "默认画布".into(),
            sort_order: 0,
        })
    }

    pub async fn list_canvas_cards(
        &self,
        canvas_id: Option<&str>,
    ) -> Result<Vec<AcpSessionCardRecord>, AcpSessionError> {
        let mut records = self.store.list_acp_sessions(canvas_id)?;
        records.retain(|rec| {
            rec.session_id != ACP_DRAWER_SESSION_ID && !is_acp_observer_session_id(&rec.session_id)
        });
        let mut merged = Vec::with_capacity(records.len());
        for rec in records {
            merged.push(self.merge_record(rec).await);
        }
        Ok(merged)
    }

    pub async fn list_for_mcp(
        &self,
        params: AcpListForMcpParams,
    ) -> Result<AcpListResult, AcpSessionError> {
        let store = &self.store;
        let requested_canvas_id = params
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(cid) = requested_canvas_id {
            if store.get_canvas(cid)?.is_none() {
                return Err(AcpSessionError::CanvasNotFound(cid.to_string()));
            }
        }
        let exclude_session_id = params
            .exclude_session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let active_canvas = self.resolve_active_canvas()?;
        let canvas_names: HashMap<String, String> = store
            .list_canvases()?
            .into_iter()
            .map(|c| (c.id, c.name))
            .collect();

        let mut stored_by_id: HashMap<String, AcpSessionCardRecord> = HashMap::new();
        for rec in store.list_acp_sessions_with_timeline_limit(None, 0)? {
            if is_acp_observer_session_id(&rec.session_id) {
                continue;
            }
            stored_by_id.insert(rec.session_id.clone(), rec);
        }

        let mut live_by_id: HashMap<String, AcpLiveSessionMeta> = HashMap::new();
        for live in self.acp_pool.acp_state().list_live_sessions() {
            if is_acp_observer_session_id(&live.session_id) {
                continue;
            }
            live_by_id.insert(live.session_id.clone(), live);
        }

        let mut all_ids: HashSet<String> = HashSet::new();
        all_ids.extend(stored_by_id.keys().cloned());
        all_ids.extend(live_by_id.keys().cloned());

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let acp_state = self.acp_pool.acp_state();
        let mut summaries: Vec<AcpMcpSessionSummary> = Vec::new();

        for sid in all_ids {
            if let Some(ex) = exclude_session_id {
                if sid == ex {
                    continue;
                }
            }
            let stored = stored_by_id.remove(&sid);
            let live = live_by_id.remove(&sid);
            let pool = self.acp_pool.session_status(&sid).await;
            let Some(merged) = Self::merge_session_state(stored, live, pool) else {
                continue;
            };
            let item = merged.record;
            if !params.include_archived && item.archived {
                continue;
            }
            if let Some(target_cid) = requested_canvas_id {
                if item.canvas_id != target_cid {
                    continue;
                }
            }

            let summary = acp_state
                .get_timeline_summary(&item.session_id)
                .unwrap_or_default();
            if merged.is_drawer && !merged.connected && summary.message_count == 0 {
                continue;
            }

            let canvas_name = canvas_names
                .get(&item.canvas_id)
                .cloned()
                .unwrap_or_else(|| {
                    if item.canvas_id == active_canvas.id {
                        active_canvas.name.clone()
                    } else {
                        item.canvas_id.clone()
                    }
                });
            let is_current_canvas = item.canvas_id == active_canvas.id;

            let last_user_prompt = summary
                .last_user_entry
                .as_ref()
                .and_then(|e| e.text.as_deref())
                .map(strip_injected_acp_prompt_context)
                .map(|t| redact_sensitive_string(&t, &secret_plaintexts))
                .and_then(|t| summarize_acp_preview(&t, 160));

            let last_assistant_summary = summary
                .last_assistant_or_error_entry
                .as_ref()
                .and_then(|e| match e.kind {
                    AcpTimelineMessageKind::Assistant => e.text.as_deref(),
                    AcpTimelineMessageKind::Error => e
                        .error_summary
                        .as_deref()
                        .or(e.detail.as_deref())
                        .or(e.text.as_deref()),
                    _ => None,
                })
                .map(|t| redact_sensitive_string(t, &secret_plaintexts))
                .and_then(|t| summarize_acp_preview(&t, 200));

            let updated_at = item.updated_at.max(summary.last_ts.unwrap_or(0));

            summaries.push(AcpMcpSessionSummary {
                session_id: item.session_id,
                canvas_id: item.canvas_id,
                canvas_name,
                is_current_canvas,
                title: redact_sensitive_string(&item.title, &secret_plaintexts),
                engine: item.engine,
                model: item.model,
                cwd: redact_sensitive_string(&item.cwd, &secret_plaintexts),
                remote_session_id: item.remote_session_id,
                status: item.status,
                archived: item.archived,
                auto_deliver_artifacts: item.auto_deliver_artifacts,
                last_user_prompt,
                last_assistant_summary,
                message_count: summary.message_count,
                updated_at,
            });
        }

        summaries.sort_by(|a, b| {
            b.is_current_canvas
                .cmp(&a.is_current_canvas)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
                .then_with(|| a.session_id.cmp(&b.session_id))
        });

        Ok(AcpListResult {
            active_canvas_id: active_canvas.id,
            active_canvas_name: active_canvas.name,
            count: summaries.len(),
            sessions: summaries,
        })
    }

    pub async fn read_for_mcp(
        &self,
        params: AcpReadForMcpParams,
    ) -> Result<AcpReadResult, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams(
                "sessionId is required".into(),
            ));
        }
        let limit = params.limit.clamp(1, 200);
        let merged = self
            .read_merged(session_id)
            .await?
            .ok_or_else(|| AcpSessionError::SessionNotFound(session_id.to_string()))?
            .record;

        let store = &self.store;
        let active_canvas = self.resolve_active_canvas()?;
        let canvas_name = store
            .get_canvas(&merged.canvas_id)?
            .map(|c| c.name)
            .unwrap_or_else(|| {
                if merged.canvas_id == active_canvas.id {
                    active_canvas.name.clone()
                } else {
                    merged.canvas_id.clone()
                }
            });
        let is_current_canvas = merged.canvas_id == active_canvas.id;

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let empty_schema = json!({});
        let page =
            self.acp_pool
                .acp_state()
                .get_timeline_page(session_id, params.before_seq, limit)?;
        let total_messages = page.total_count;
        let truncated = page.has_more;

        let pending_entries = self
            .acp_pool
            .acp_state()
            .get_pending_permissions(session_id)?;
        let pending_permissions: Vec<AcpPendingPermissionInfo> = pending_entries
            .iter()
            .map(|entry| AcpPendingPermissionInfo {
                request_id: entry.request_id.clone().unwrap_or_else(|| entry.id.clone()),
                tool_call_id: entry.tool_call_id.clone(),
                title: redact_sensitive_string(
                    entry.title.as_deref().unwrap_or("Permission request"),
                    &secret_plaintexts,
                ),
                tool_kind: entry.tool_kind.clone(),
                raw_input: entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(&empty_schema, val, &secret_plaintexts)),
                options: entry
                    .options
                    .iter()
                    .map(|opt| AcpPermissionOption {
                        option_id: opt.option_id.clone(),
                        name: redact_sensitive_string(&opt.name, &secret_plaintexts),
                        kind: opt.kind.clone(),
                    })
                    .collect(),
                ts: entry.ts,
            })
            .collect();

        let messages: Vec<AcpReadTimelineMessage> = page
            .entries
            .iter()
            .map(|entry| {
                format_acp_read_message(
                    entry,
                    params.include_tool_calls,
                    &empty_schema,
                    &secret_plaintexts,
                )
            })
            .collect();

        let updated_at = merged
            .updated_at
            .max(page.entries.last().map_or(0, |entry| entry.ts));
        let last_error = merged
            .last_error
            .as_deref()
            .map(|err| redact_sensitive_string(err, &secret_plaintexts));

        Ok(AcpReadResult {
            session_id: merged.session_id,
            canvas_id: merged.canvas_id,
            canvas_name,
            is_current_canvas,
            title: redact_sensitive_string(&merged.title, &secret_plaintexts),
            engine: merged.engine,
            model: merged.model,
            cwd: redact_sensitive_string(&merged.cwd, &secret_plaintexts),
            remote_session_id: merged.remote_session_id,
            status: merged.status,
            last_error,
            archived: merged.archived,
            auto_deliver_artifacts: merged.auto_deliver_artifacts,
            include_tool_calls: params.include_tool_calls,
            total_messages,
            truncated,
            pending_permissions,
            messages,
            created_at: merged.created_at,
            updated_at,
        })
    }

    pub async fn get_session_timeline(
        &self,
        session_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSessionTimelineSnapshot, AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        Ok(self.acp_pool.get_session_timeline(session_id).await?)
    }

    pub fn get_timeline(&self, session_id: &str) -> Result<Vec<AcpTimelineEntry>, AcpSessionError> {
        Ok(self.acp_pool.acp_state().get_timeline(session_id)?)
    }

    pub fn get_timeline_page(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        limit: usize,
    ) -> Result<AcpTimelinePage, AcpSessionError> {
        Ok(self
            .acp_pool
            .acp_state()
            .get_timeline_page(session_id, before_seq, limit)?)
    }

    pub fn get_observer_status_snapshot(
        &self,
        session_id: &str,
    ) -> Option<AcpObserverSessionStatusSnapshot> {
        self.acp_pool.get_observer_status_snapshot(session_id)
    }
}

fn assign_non_empty(target: &mut String, candidate: String) {
    if !candidate.trim().is_empty() {
        *target = candidate;
    }
}

fn apply_live_meta(
    rec: &mut AcpSessionCardRecord,
    live_meta: AcpLiveSessionMeta,
    connected: &mut bool,
    is_drawer: &mut bool,
) {
    assign_non_empty(&mut rec.canvas_id, live_meta.canvas_id);
    assign_non_empty(&mut rec.title, live_meta.title);
    assign_non_empty(&mut rec.engine, live_meta.engine);
    assign_non_empty(&mut rec.cwd, live_meta.cwd);
    rec.status = live_meta.status;
    rec.last_error = live_meta.last_error;
    if live_meta.remote_session_id.is_some() {
        rec.remote_session_id = live_meta.remote_session_id;
    }
    if live_meta.model.is_some() {
        rec.model = live_meta.model.clone();
        if rec.model_id.is_none() {
            rec.model_id = live_meta.model;
        }
    }
    rec.permission_mode = live_meta.permission_mode;
    rec.auto_deliver_artifacts = live_meta.auto_deliver_artifacts;
    rec.observer_paused = live_meta.observer_paused;
    rec.archived = live_meta.archived;
    rec.updated_at = rec.updated_at.max(live_meta.updated_at);
    *connected = live_meta.connected;
    *is_drawer = live_meta.is_drawer;
}

fn apply_pool_info(
    rec: &mut AcpSessionCardRecord,
    pool_info: AcpSessionStatusInfo,
    connected: &mut bool,
) {
    rec.status = pool_info.status;
    rec.last_error = pool_info.last_error;
    assign_non_empty(&mut rec.title, pool_info.title);
    assign_non_empty(&mut rec.engine, pool_info.engine);
    assign_non_empty(&mut rec.cwd, pool_info.cwd);
    if pool_info.model_id.is_some() {
        rec.model = pool_info.model_id.clone();
        rec.model_id = pool_info.model_id;
    }
    if !pool_info.available_models.is_empty() {
        rec.available_models = pool_info.available_models;
    }
    if let Some(sup) = pool_info.model_switch_supported {
        rec.model_switch_supported = sup;
    }
    if pool_info.thought_level.is_some() {
        rec.thought_level = pool_info.thought_level;
    }
    if !pool_info.available_thought_levels.is_empty() {
        rec.available_thought_levels = pool_info.available_thought_levels;
    }
    if let Some(sup) = pool_info.thought_level_switch_supported {
        rec.thought_level_switch_supported = sup;
    }
    rec.permission_mode = pool_info.permission_mode;
    rec.auto_deliver_artifacts = pool_info.auto_deliver_artifacts;
    rec.observer_paused = pool_info.observer_paused;
    if pool_info.remote_session_id.is_some() {
        rec.remote_session_id = pool_info.remote_session_id;
    }
    if pool_info.prompt_capabilities.is_some() {
        rec.prompt_capabilities = pool_info.prompt_capabilities;
    }
    *connected = pool_info.connected;
}

fn format_tool_single_line_summary(
    title: &str,
    status: &str,
    tool_kind: Option<&str>,
    detail: Option<&str>,
    secret_plaintexts: &[String],
) -> String {
    let prefix = tool_kind
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("tool");
    let clean_title = redact_sensitive_string(title.trim(), secret_plaintexts);
    let clean_status = if status.trim().is_empty() {
        "running"
    } else {
        status.trim()
    };
    let mut base = format!("[{prefix}] {clean_title} ({clean_status})");
    if let Some(d) = detail.map(|s| redact_sensitive_string(s, secret_plaintexts)) {
        if let Some(one_line) = summarize_acp_preview(&d, 100) {
            base.push_str(" — ");
            base.push_str(&one_line);
        }
    }
    base
}

fn format_acp_read_message(
    entry: &AcpTimelineEntry,
    include_tool_calls: bool,
    empty_schema: &Value,
    secret_plaintexts: &[String],
) -> AcpReadTimelineMessage {
    let role = match entry.kind {
        AcpTimelineMessageKind::User => "user",
        AcpTimelineMessageKind::Assistant => "assistant",
        AcpTimelineMessageKind::Thought => "thought",
        AcpTimelineMessageKind::Tool => "tool",
        AcpTimelineMessageKind::Permission => "permission",
        AcpTimelineMessageKind::Error => "error",
    }
    .to_string();

    let mut msg = AcpReadTimelineMessage {
        id: entry.id.clone(),
        seq: entry.seq,
        kind: entry.kind,
        role,
        text: None,
        tool_call_id: None,
        tool_kind: None,
        title: None,
        status: None,
        summary: None,
        input: None,
        output: None,
        detail: None,
        locations: Vec::new(),
        request_id: None,
        decision: None,
        options: Vec::new(),
        source: None,
        attachments: Vec::new(),
        ts: entry.ts,
    };

    match entry.kind {
        AcpTimelineMessageKind::User => {
            msg.text = entry
                .text
                .as_deref()
                .map(strip_injected_acp_prompt_context)
                .map(|t| redact_sensitive_string(&t, secret_plaintexts));
            msg.source = entry.source.clone();
            msg.attachments = entry.attachments.clone();
        }
        AcpTimelineMessageKind::Assistant | AcpTimelineMessageKind::Thought => {
            msg.text = entry
                .text
                .as_deref()
                .map(|t| redact_sensitive_string(t, secret_plaintexts));
        }
        AcpTimelineMessageKind::Tool => {
            let title_raw = entry.title.as_deref().unwrap_or("tool");
            let status_raw = entry.status.as_deref().unwrap_or("running");
            msg.tool_call_id = entry.tool_call_id.clone();
            msg.tool_kind = entry.tool_kind.clone();
            msg.title = Some(redact_sensitive_string(title_raw, secret_plaintexts));
            msg.status = Some(status_raw.to_string());
            msg.summary = Some(format_tool_single_line_summary(
                title_raw,
                status_raw,
                entry.tool_kind.as_deref(),
                entry.detail.as_deref(),
                secret_plaintexts,
            ));
            if include_tool_calls {
                msg.input = entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts));
                msg.output = entry
                    .raw_output
                    .as_ref()
                    .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts));
                msg.detail = entry
                    .detail
                    .as_deref()
                    .map(|d| redact_sensitive_string(d, secret_plaintexts));
                msg.locations = entry
                    .locations
                    .iter()
                    .map(|l| redact_sensitive_string(l, secret_plaintexts))
                    .collect();
            }
        }
        AcpTimelineMessageKind::Permission => {
            let clean_title = redact_sensitive_string(
                entry.title.as_deref().unwrap_or("Permission request"),
                secret_plaintexts,
            );
            let status_str = entry
                .status
                .clone()
                .unwrap_or_else(|| "pending".to_string());
            msg.tool_call_id = entry.tool_call_id.clone();
            msg.tool_kind = entry.tool_kind.clone();
            msg.summary = Some(match entry.decision {
                Some(decision) => {
                    let dec_str = serde_json::to_value(decision)
                        .ok()
                        .and_then(|v| v.as_str().map(ToString::to_string))
                        .unwrap_or_else(|| "resolved".into());
                    format!("[permission] {clean_title} ({dec_str})")
                }
                None => format!("[permission] {clean_title} (pending)"),
            });
            msg.title = Some(clean_title);
            msg.status = Some(status_str);
            if include_tool_calls {
                msg.input = entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts));
            }
            msg.request_id = entry.request_id.clone();
            msg.decision = entry.decision;
            if entry.decision.is_none() || include_tool_calls {
                msg.options = entry
                    .options
                    .iter()
                    .map(|opt| AcpPermissionOption {
                        option_id: opt.option_id.clone(),
                        name: redact_sensitive_string(&opt.name, secret_plaintexts),
                        kind: opt.kind.clone(),
                    })
                    .collect();
            }
        }
        AcpTimelineMessageKind::Error => {
            msg.summary = entry
                .error_summary
                .as_deref()
                .or(entry.text.as_deref())
                .map(|s| redact_sensitive_string(s, secret_plaintexts))
                .and_then(|s| summarize_acp_preview(&s, 200));
            msg.text = entry
                .text
                .as_deref()
                .map(|t| redact_sensitive_string(t, secret_plaintexts));
            msg.status = entry.status.clone();
            if include_tool_calls {
                msg.detail = entry
                    .detail
                    .as_deref()
                    .map(|d| redact_sensitive_string(d, secret_plaintexts));
            }
        }
    }
    msg
}
