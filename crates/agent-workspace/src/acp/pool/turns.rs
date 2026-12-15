use super::super::prompts::{
    build_acp_context_delta_prompt_for_locale, build_acp_context_prompt_for_session_for_locale,
    build_acp_initial_wire_prompt_for_session_for_locale, build_restored_context_prompt,
    strip_injected_acp_prompt_context, AcpContextDeltaFlags,
};
use super::super::protocol::infer_turn_finished_status;
use super::super::types::{timeline_entry_to_snapshot_record, AcpError, ACP_DRAWER_SESSION_ID};
use super::session::{ManagedAcpSession, QueuedRoutedPrompt, QueuedTurnEntry};
use super::AcpSessionPool;
use core_bus::{AcpRouteDeliverer, AcpRouteDeliveryOutcome, BusError, EventBus};
use hub_contracts::acp::{
    validate_acp_prompt_attachments, AcpDispatchSource, AcpPromptAttachment, AcpSessionStatus,
    AcpTimelineItem, AcpTimelinePage, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
    MAX_ACP_TIMELINE_PAGE_LIMIT,
};
use hub_contracts::ipc::{
    AcpCancelOutcome, AcpEvent, AcpQueuedPromptItem, AcpSendOutcome, AcpSessionTimelineSnapshot,
};
use hub_contracts::notifications::AcpRouteDispatchEvent;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::oneshot;
use tracing::warn;
use uuid::Uuid;

const TURN_SETTLE_DRAIN_TIMEOUT: Duration = Duration::from_millis(1000);
const CANCEL_TURN_SETTLE_DRAIN_TIMEOUT: Duration = Duration::from_millis(200);

impl AcpSessionPool {
    pub async fn send_prompt(
        &self,
        session_id: &str,
        text: &str,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpError> {
        self.send_prompt_with_attachments(session_id, text, None, Vec::new(), source)
            .await
    }

    pub async fn send_prompt_with_display(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpError> {
        self.send_prompt_with_attachments(session_id, text, display_text, Vec::new(), source)
            .await
    }

    pub async fn send_prompt_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpError> {
        let clean = text.trim();
        if clean.is_empty() && attachments.is_empty() {
            return Err(AcpError::InvalidParams("prompt cannot be empty".into()));
        }
        if !attachments.is_empty() {
            validate_acp_prompt_attachments(&attachments)
                .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
        }
        let stored_prompt = display_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| strip_injected_acp_prompt_context(clean));
        let display_val = if stored_prompt.is_empty() {
            clean.to_string()
        } else {
            stored_prompt
        };

        let session = self.get_or_load_session(session_id).await?;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);

        let prompt_id = format!("prompt-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let (engine, _, _) = session.snapshot_meta();
        let dispatch_bus_info = source
            .as_ref()
            .map(|src| (src.kind.clone(), src.session_id.clone()));
        let mut ts = session.turn_state.lock().await;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        if ts.active {
            ts.queue.push_back(QueuedTurnEntry {
                id: prompt_id.clone(),
                wire_text: clean.to_string(),
                display_text: display_val,
                source,
                attachments,
            });
            let snapshot: Vec<AcpQueuedPromptItem> = ts
                .queue
                .iter()
                .map(QueuedTurnEntry::to_public_item)
                .collect();
            drop(ts);
            self.emit_event(
                &session.session_id,
                &engine,
                AcpEvent::QueueUpdated {
                    queued_prompts: snapshot,
                },
            );
            if let Some((action, src_sid)) = dispatch_bus_info {
                let canvas_id = session.snapshot_canvas_id();
                self.publish_dispatch_bus_event(
                    &canvas_id,
                    &session.session_id,
                    &action,
                    src_sid.as_deref(),
                );
            }
            return Ok(AcpSendOutcome {
                ok: true,
                session_id: session.session_id.clone(),
                queued: true,
                status: session.current_status(),
                prompt_id,
            });
        }

        session.begin_turn_locked(&mut ts);
        drop(ts);

        let _ = self
            .store
            .reset_acp_session_auto_resume_attempts(&session.session_id);
        self.emit_user_prompt_recorded(
            &session,
            &engine,
            prompt_id.clone(),
            display_val,
            source,
            attachments.clone(),
        );
        Self::sync_status(
            &self.store,
            &self.acp_state,
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Running,
            None,
            true,
        );
        self.notify_observer_turn_started(&session.session_id);
        if let Some((action, src_sid)) = dispatch_bus_info {
            let canvas_id = session.snapshot_canvas_id();
            self.publish_dispatch_bus_event(
                &canvas_id,
                &session.session_id,
                &action,
                src_sid.as_deref(),
            );
        }

        let pool = self.clone();
        let sess_clone = session.clone();
        let text_owned = clean.to_string();
        tokio::spawn(async move {
            pool.run_turn_loop(sess_clone, text_owned, attachments)
                .await;
        });

        Ok(AcpSendOutcome {
            ok: true,
            session_id: session.session_id.clone(),
            queued: false,
            status: AcpSessionStatus::Running,
            prompt_id,
        })
    }

    pub async fn remove_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<bool, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        let (engine, _, _) = session.snapshot_meta();
        let mut ts = session.turn_state.lock().await;
        if index >= ts.queue.len() {
            return Ok(false);
        }
        let removed = ts.queue.remove(index);
        if let Some(ref removed_item) = removed {
            if ts.force_continue_prompt_id.as_deref() == Some(removed_item.id.as_str()) {
                ts.force_continue_prompt_id = None;
            }
        }
        let snapshot: Vec<AcpQueuedPromptItem> = ts
            .queue
            .iter()
            .map(QueuedTurnEntry::to_public_item)
            .collect();
        drop(ts);
        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::QueueUpdated {
                queued_prompts: snapshot,
            },
        );
        Ok(true)
    }

    pub async fn run_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<Option<AcpSendOutcome>, AcpError> {
        self.run_queued_prompt_with_force(session_id, index, false)
            .await
    }

    pub async fn force_run_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<Option<AcpSendOutcome>, AcpError> {
        self.run_queued_prompt_with_force(session_id, index, true)
            .await
    }

    pub async fn run_queued_prompt_with_force(
        &self,
        session_id: &str,
        index: usize,
        force: bool,
    ) -> Result<Option<AcpSendOutcome>, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        let (engine, _, _) = session.snapshot_meta();
        let mut ts = session.turn_state.lock().await;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        if !ts.active {
            if index >= ts.queue.len() {
                return Ok(None);
            }
            let Some(item) = ts.queue.remove(index) else {
                return Ok(None);
            };
            session.begin_turn_locked(&mut ts);
            let snapshot: Vec<AcpQueuedPromptItem> = ts
                .queue
                .iter()
                .map(QueuedTurnEntry::to_public_item)
                .collect();
            drop(ts);

            self.emit_event(
                &session.session_id,
                &engine,
                AcpEvent::QueueUpdated {
                    queued_prompts: snapshot,
                },
            );
            let _ = self
                .store
                .reset_acp_session_auto_resume_attempts(&session.session_id);
            self.emit_user_prompt_recorded(
                &session,
                &engine,
                item.id.clone(),
                item.display_text,
                item.source,
                item.attachments.clone(),
            );
            Self::sync_status(
                &self.store,
                &self.acp_state,
                &self.bus,
                &self.events_tx,
                &self.event_seq,
                &session,
                AcpSessionStatus::Running,
                None,
                true,
            );
            self.notify_observer_turn_started(&session.session_id);

            let pool = self.clone();
            let sess_clone = session.clone();
            let prompt_id = item.id;
            let text_owned = item.wire_text;
            let attachments_owned = item.attachments;
            tokio::spawn(async move {
                pool.run_turn_loop(sess_clone, text_owned, attachments_owned)
                    .await;
            });

            return Ok(Some(AcpSendOutcome {
                ok: true,
                session_id: session.session_id.clone(),
                queued: false,
                status: AcpSessionStatus::Running,
                prompt_id,
            }));
        }

        if !force {
            return Ok(None);
        }

        if let Some(in_flight_id) = ts.force_continue_prompt_id.clone() {
            return Ok(Some(AcpSendOutcome {
                ok: true,
                session_id: session.session_id.clone(),
                queued: false,
                status: session.current_status(),
                prompt_id: in_flight_id,
            }));
        }

        if index >= ts.queue.len() {
            return Ok(None);
        }

        if index > 0 {
            if let Some(promoted) = ts.queue.remove(index) {
                ts.queue.push_front(promoted);
            }
        }
        let Some(prompt_id) = ts.queue.front().map(|e| e.id.clone()) else {
            return Ok(None);
        };
        let cancel_gen = ts.turn_generation;
        ts.force_continue_prompt_id = Some(prompt_id.clone());
        session.turn_cancelled.store(true, Ordering::SeqCst);
        let cancel_sender = session.take_cancel_sender_for_generation(Some(cancel_gen));
        let snapshot: Vec<AcpQueuedPromptItem> = ts
            .queue
            .iter()
            .map(QueuedTurnEntry::to_public_item)
            .collect();
        drop(ts);

        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::QueueUpdated {
                queued_prompts: snapshot,
            },
        );

        if let Some(tx) = cancel_sender {
            let _ = tx.send(());
        }
        if session.active_turn_generation.load(Ordering::SeqCst) == cancel_gen {
            let client_opt = session
                .client
                .lock()
                .await
                .as_ref()
                .map(|h| h.client.clone());
            if let Some(client) = client_opt {
                if session.active_turn_generation.load(Ordering::SeqCst) == cancel_gen {
                    let _ = client.cancel().await;
                }
            }
        }

        Ok(Some(AcpSendOutcome {
            ok: true,
            session_id: session.session_id.clone(),
            queued: false,
            status: AcpSessionStatus::Running,
            prompt_id,
        }))
    }

    pub async fn get_session_timeline(
        &self,
        session_id: &str,
    ) -> Result<AcpSessionTimelineSnapshot, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let page = self
            .acp_state
            .get_timeline_page(&session.session_id, None, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        let items = page
            .entries
            .into_iter()
            .map(timeline_entry_to_snapshot_record)
            .collect();
        let queued_prompts = session
            .turn_state
            .lock()
            .await
            .queue
            .iter()
            .map(QueuedTurnEntry::to_public_item)
            .collect();
        Ok(AcpSessionTimelineSnapshot {
            session_id: session.session_id.clone(),
            status: session.current_status(),
            last_error: session.current_error(),
            items,
            queued_prompts,
            last_seq: session.last_recorded_seq.load(Ordering::SeqCst),
            total_timeline_count: page.total_count,
            has_more_history: page.has_more,
            oldest_timeline_seq: page.oldest_seq,
        })
    }

    pub async fn get_session_timeline_page(
        &self,
        session_id: &str,
        before_seq: Option<u64>,
        limit: Option<usize>,
    ) -> Result<AcpTimelinePage, AcpError> {
        let effective_limit = limit
            .unwrap_or(DEFAULT_ACP_TIMELINE_WINDOW_LIMIT)
            .clamp(1, MAX_ACP_TIMELINE_PAGE_LIMIT);
        self.acp_state
            .get_timeline_page(session_id, before_seq, effective_limit)
            .map_err(|e| AcpError::Rpc(e.to_string()))
    }

    fn is_cancelled_turn_result(res: &Result<Value, AcpError>) -> bool {
        res.as_ref()
            .ok()
            .and_then(|val| val.get("stopReason").and_then(Value::as_str))
            .map(|r| r.trim().to_ascii_lowercase())
            .is_some_and(|r| r == "cancelled" || r == "canceled")
    }

    async fn session_has_pending_permissions(session: &Arc<ManagedAcpSession>) -> bool {
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        match client_opt {
            Some(c) => c.has_pending_permissions().await,
            None => false,
        }
    }

    fn prepare_dispatched_queued_prompt(
        &self,
        session: &Arc<ManagedAcpSession>,
        item: &QueuedTurnEntry,
        queue_snapshot: Vec<AcpQueuedPromptItem>,
    ) {
        let (engine, _, _) = session.snapshot_meta();
        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::QueueUpdated {
                queued_prompts: queue_snapshot,
            },
        );
        let _ = self
            .store
            .reset_acp_session_auto_resume_attempts(&session.session_id);
        self.emit_user_prompt_recorded(
            session,
            &engine,
            item.id.clone(),
            item.display_text.clone(),
            item.source.clone(),
            item.attachments.clone(),
        );
        Self::sync_status(
            &self.store,
            &self.acp_state,
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            session,
            AcpSessionStatus::Running,
            None,
            true,
        );
        self.notify_observer_turn_started(&session.session_id);
    }

    fn spawn_turn_loop(
        &self,
        session: Arc<ManagedAcpSession>,
        initial_text: String,
        initial_attachments: Vec<AcpPromptAttachment>,
    ) {
        let pool = self.clone();
        tokio::spawn(async move {
            pool.run_turn_loop(session, initial_text, initial_attachments)
                .await;
        });
    }

    /// Fallback guard for `Done` sessions: if no turn loop is active (`!ts.active`) after
    /// status settles to `Done`, yet queued prompts remain (without destruction, cancellation,
    /// error, or pending permissions), pop and start the head prompt immediately.
    pub(super) async fn drain_queued_prompt_if_settled_done(
        &self,
        session: &Arc<ManagedAcpSession>,
    ) {
        if session.destroyed.load(Ordering::SeqCst)
            || session.turn_cancelled.load(Ordering::SeqCst)
            || session.current_status() != AcpSessionStatus::Done
        {
            return;
        }
        if Self::session_has_pending_permissions(session).await {
            return;
        }
        let next_dispatch = {
            let mut ts = session.turn_state.lock().await;
            if ts.active
                || session.destroyed.load(Ordering::SeqCst)
                || session.turn_cancelled.load(Ordering::SeqCst)
                || session.current_status() != AcpSessionStatus::Done
            {
                return;
            }
            let Some(item) = ts.queue.pop_front() else {
                return;
            };
            session.begin_turn_locked(&mut ts);
            let snapshot: Vec<AcpQueuedPromptItem> = ts
                .queue
                .iter()
                .map(QueuedTurnEntry::to_public_item)
                .collect();
            (item, snapshot)
        };
        let (item, snapshot) = next_dispatch;
        self.prepare_dispatched_queued_prompt(session, &item, snapshot);
        self.spawn_turn_loop(session.clone(), item.wire_text, item.attachments);
    }

    pub(super) async fn run_turn_loop(
        &self,
        session: Arc<ManagedAcpSession>,
        initial_text: String,
        initial_attachments: Vec<AcpPromptAttachment>,
    ) {
        let mut current_text = initial_text;
        let mut current_attachments = initial_attachments;
        loop {
            let turn_res = self
                .run_single_turn(&session, &current_text, &current_attachments)
                .await;
            let turn_succeeded = turn_res.is_ok();
            let turn_stop_cancelled = Self::is_cancelled_turn_result(&turn_res);
            let has_pending_perm = Self::session_has_pending_permissions(&session).await;

            let next_dispatch = {
                let mut ts = session.turn_state.lock().await;
                let destroyed = session.destroyed.load(Ordering::SeqCst);
                let force_target_id = ts.force_continue_prompt_id.take();
                let was_cancelled =
                    session.turn_cancelled.load(Ordering::SeqCst) || turn_stop_cancelled;
                let status_now = session.current_status();
                let can_continue_normal = turn_succeeded
                    && !destroyed
                    && !was_cancelled
                    && !has_pending_perm
                    && status_now != AcpSessionStatus::Error;

                let candidate = if destroyed {
                    None
                } else if let Some(target_id) = force_target_id {
                    ts.queue
                        .iter()
                        .position(|entry| entry.id == target_id)
                        .and_then(|pos| ts.queue.remove(pos))
                } else if can_continue_normal {
                    ts.queue.pop_front()
                } else {
                    None
                };

                if let Some(next_item) = candidate {
                    session.begin_turn_locked(&mut ts);
                    let snapshot: Vec<AcpQueuedPromptItem> = ts
                        .queue
                        .iter()
                        .map(QueuedTurnEntry::to_public_item)
                        .collect();
                    Some((next_item, snapshot))
                } else {
                    ts.active = false;
                    session.turn_idle_notify.notify_waiters();
                    self.session_settled_notify.notify_waiters();
                    None
                }
            };

            if let Some((next_item, snapshot)) = next_dispatch {
                self.prepare_dispatched_queued_prompt(&session, &next_item, snapshot);
                current_text = next_item.wire_text;
                current_attachments = next_item.attachments;
            } else {
                break;
            }
        }
    }

    async fn run_single_turn(
        &self,
        session: &Arc<ManagedAcpSession>,
        text: &str,
        attachments: &[AcpPromptAttachment],
    ) -> Result<Value, AcpError> {
        let _turn_guard = session.prompt_turn_lock.lock().await;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session.session_id.clone()));
        }
        if session.turn_cancelled.load(Ordering::SeqCst) {
            self.acp_state.flush_session(&session.session_id);
            let (engine, _, _) = session.snapshot_meta();
            self.emit_event_recorded(
                session,
                &engine,
                AcpEvent::TurnFinished {
                    stop_reason: "cancelled".into(),
                },
            );
            Self::sync_status(
                &self.store,
                &self.acp_state,
                &self.bus,
                &self.events_tx,
                &self.event_seq,
                session,
                AcpSessionStatus::Idle,
                None,
                true,
            );
            return Ok(json!({ "stopReason": "cancelled" }));
        }

        if let Ok(mut buf) = session.turn_text.lock() {
            buf.clear();
        }

        let turn_gen = session.active_turn_generation.load(Ordering::SeqCst);
        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        if let Ok(mut g) = session.cancel_tx.lock() {
            *g = Some((turn_gen, cancel_tx));
        }
        if session.turn_cancelled.load(Ordering::SeqCst) {
            let _ = session.take_cancel_sender_for_generation(Some(turn_gen));
            self.acp_state.flush_session(&session.session_id);
            let (engine, _, _) = session.snapshot_meta();
            self.emit_event_recorded(
                session,
                &engine,
                AcpEvent::TurnFinished {
                    stop_reason: "cancelled".into(),
                },
            );
            Self::sync_status(
                &self.store,
                &self.acp_state,
                &self.bus,
                &self.events_tx,
                &self.event_seq,
                session,
                AcpSessionStatus::Idle,
                None,
                true,
            );
            return Ok(json!({ "stopReason": "cancelled" }));
        }

        let client = tokio::select! {
            res = self.ensure_started(session) => match res {
                Ok(c) => c,
                Err(err) => {
                    if let Ok(mut g) = session.cancel_tx.lock() {
                        *g = None;
                    }
                    if session.turn_cancelled.load(Ordering::SeqCst) {
                        self.acp_state.flush_session(&session.session_id);
                        let (engine, _, _) = session.snapshot_meta();
                        self.emit_event_recorded(
                            session,
                            &engine,
                            AcpEvent::TurnFinished {
                                stop_reason: "cancelled".into(),
                            },
                        );
                        Self::sync_status(
                            &self.store,
                            &self.acp_state,
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Idle,
                            None,
                            true,
                        );
                        return Ok(json!({ "stopReason": "cancelled" }));
                    }
                    let msg = err.to_string();
                    self.acp_state.record_error(
                        &session.session_id,
                        &msg,
                        &msg,
                        EventBus::now_ms(),
                    );
                    let (engine, _, _) = session.snapshot_meta();
                    self.emit_event_recorded(
                        session,
                        &engine,
                        AcpEvent::Error {
                            message: msg.clone(),
                        },
                    );
                    Self::sync_status(
                        &self.store,
                        &self.acp_state,
                        &self.bus,
                        &self.events_tx,
                        &self.event_seq,
                        session,
                        AcpSessionStatus::Error,
                        Some(msg),
                        true,
                    );
                    return Err(err);
                }
            },
            _ = &mut cancel_rx => {
                if let Ok(mut g) = session.cancel_tx.lock() {
                    *g = None;
                }
                if let Some(handle) = session.client.lock().await.take() {
                    handle.forwarder.abort();
                    handle.client.detach().await;
                }
                session.set_last_sent_canvas_id(None);
                session.set_last_sent_auto_deliver_artifacts(None);
                session.set_last_sent_locale(None);
                session.set_mcp_delivered_instructions(None);
                let now = EventBus::now_ms();
                self.acp_state.set_connected(
                    &session.session_id,
                    false,
                    now,
                );
                self.acp_state.flush_session(&session.session_id);
                let (engine, _, _) = session.snapshot_meta();
                self.emit_event_recorded(
                    session,
                    &engine,
                    AcpEvent::TurnFinished {
                        stop_reason: "cancelled".into(),
                    },
                );
                Self::sync_status(
                    &self.store,
                    &self.acp_state,
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    session,
                    AcpSessionStatus::Idle,
                    None,
                    true,
                );
                return Ok(json!({ "stopReason": "cancelled" }));
            }
        };

        Self::sync_status(
            &self.store,
            &self.acp_state,
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            session,
            AcpSessionStatus::Running,
            None,
            true,
        );

        let inject_prompt_context = session.needs_prompt_context.swap(false, Ordering::SeqCst);
        let inject_resumed_history = session
            .needs_context_bootstrap
            .swap(false, Ordering::SeqCst);
        let canvas_id = self
            .acp_state
            .get_live_session(&session.session_id)
            .map(|m| m.canvas_id)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| session.snapshot_canvas_id());
        let desktop_settings = self.store.load_desktop_settings().unwrap_or_default();
        let active_canvas_id = {
            let trimmed = desktop_settings.active_canvas_id.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        };
        let resolved_locale = desktop_settings
            .locale
            .resolve_with(|| (self.locale_detector)());
        let tracking_canvas = if session.session_id == ACP_DRAWER_SESSION_ID {
            active_canvas_id.as_deref().unwrap_or(&canvas_id)
        } else {
            &canvas_id
        };
        let prev_sent_canvas = session.snapshot_last_sent_canvas_id();
        let canvas_changed_live = prev_sent_canvas
            .as_deref()
            .is_some_and(|prev| prev != tracking_canvas);
        session.set_last_sent_canvas_id(Some(tracking_canvas.to_string()));

        let auto_deliver_artifacts = session.current_auto_deliver_artifacts();
        let prev_sent_auto_deliver = session.snapshot_last_sent_auto_deliver_artifacts();
        let auto_deliver_changed_live = match prev_sent_auto_deliver {
            Some(prev) => prev != auto_deliver_artifacts,
            None => auto_deliver_artifacts,
        };
        session.set_last_sent_auto_deliver_artifacts(Some(auto_deliver_artifacts));

        let prev_sent_locale = session.snapshot_last_sent_locale();
        let locale_changed_live = prev_sent_locale.is_some_and(|prev| prev != resolved_locale);
        session.set_last_sent_locale(Some(resolved_locale));

        let delta_flags = AcpContextDeltaFlags {
            canvas_changed: canvas_changed_live,
            auto_deliver_changed: auto_deliver_changed_live,
            locale_changed: locale_changed_live,
        };

        let clean_curr = strip_injected_acp_prompt_context(text);
        let prior_opt = if inject_resumed_history {
            let mut prior = session.timeline_snapshot();
            if matches!(
                prior.last(),
                Some(AcpTimelineItem::User { text: last_txt, .. })
                    if strip_injected_acp_prompt_context(last_txt).trim() == clean_curr
            ) {
                prior.pop();
            }
            (!prior.is_empty()).then_some(prior)
        } else {
            None
        };
        let observer_active = self.is_observer_active_for_session(&session.session_id);
        let actual_prompt = if text
            .trim_start()
            .starts_with("[Pulse Hub Target Widget Context]")
        {
            let body = match prior_opt {
                Some(prior) => build_restored_context_prompt(&prior, text),
                None => text.to_string(),
            };
            if inject_prompt_context {
                let ctx_prefix = build_acp_context_prompt_for_session_for_locale(
                    &canvas_id,
                    active_canvas_id.as_deref(),
                    &session.session_id,
                    auto_deliver_artifacts,
                    observer_active,
                    resolved_locale,
                );
                format!("{ctx_prefix}\n\n{body}")
            } else if let Some(delta_prefix) = build_acp_context_delta_prompt_for_locale(
                &canvas_id,
                active_canvas_id.as_deref(),
                &session.session_id,
                auto_deliver_artifacts,
                resolved_locale,
                delta_flags,
            ) {
                format!("{delta_prefix}\n\n{body}")
            } else {
                body
            }
        } else if inject_prompt_context {
            let system_prompt = session.snapshot_system_prompt();
            build_acp_initial_wire_prompt_for_session_for_locale(
                &canvas_id,
                active_canvas_id.as_deref(),
                &session.session_id,
                system_prompt.as_deref(),
                prior_opt.as_deref(),
                &clean_curr,
                auto_deliver_artifacts,
                observer_active,
                resolved_locale,
            )
        } else if let Some(delta_prefix) = build_acp_context_delta_prompt_for_locale(
            &canvas_id,
            active_canvas_id.as_deref(),
            &session.session_id,
            auto_deliver_artifacts,
            resolved_locale,
            delta_flags,
        ) {
            let body = match prior_opt {
                Some(prior) => build_restored_context_prompt(&prior, &clean_curr),
                None => format!("User request: {clean_curr}"),
            };
            format!("{delta_prefix}\n\n{body}")
        } else if let Some(prior) = prior_opt {
            build_restored_context_prompt(&prior, &clean_curr)
        } else {
            clean_curr
        };

        if session.turn_cancelled.load(Ordering::SeqCst) {
            let _ = session.take_cancel_sender_for_generation(Some(turn_gen));
            self.acp_state.flush_session(&session.session_id);
            let (engine, _, _) = session.snapshot_meta();
            self.emit_event_recorded(
                session,
                &engine,
                AcpEvent::TurnFinished {
                    stop_reason: "cancelled".into(),
                },
            );
            Self::sync_status(
                &self.store,
                &self.acp_state,
                &self.bus,
                &self.events_tx,
                &self.event_seq,
                session,
                AcpSessionStatus::Idle,
                None,
                true,
            );
            return Ok(json!({ "stopReason": "cancelled" }));
        }

        let turn_epoch = session.begin_turn_epoch();
        let prompt_fut = client.prompt_with_attachments(&actual_prompt, attachments);
        tokio::pin!(prompt_fut);

        let result = tokio::select! {
            res = &mut prompt_fut => res,
            _ = &mut cancel_rx => {
                match tokio::time::timeout(Duration::from_millis(1200), &mut prompt_fut).await {
                    Ok(res) => res,
                    Err(_) => {
                        if let Some(handle) = session.client.lock().await.take() {
                            handle.forwarder.abort();
                            handle.client.detach().await;
                        }
                        session.abort_turn_epoch(turn_epoch);
                        session.clear_pending_forwarder_epochs();
                        session.set_last_sent_canvas_id(None);
                        session.set_last_sent_auto_deliver_artifacts(None);
                        session.set_last_sent_locale(None);
                        session.set_mcp_delivered_instructions(None);
                        let now = EventBus::now_ms();
                        self.acp_state.set_connected(
                            &session.session_id,
                            false,
                            now,
                        );
                        self.acp_state.flush_session(&session.session_id);
                        let (engine, _, _) = session.snapshot_meta();
                        self.emit_event_recorded(
                            session,
                            &engine,
                            AcpEvent::TurnFinished {
                                stop_reason: "cancelled".into(),
                            },
                        );
                        Self::sync_status(
                            &self.store,
                            &self.acp_state,
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Idle,
                            None,
                            true,
                        );
                        return Ok(json!({ "stopReason": "cancelled" }));
                    }
                }
            }
        };

        let _ = session.take_cancel_sender_for_generation(Some(turn_gen));

        match result {
            Ok(val) => {
                let stop_reason = val
                    .get("stopReason")
                    .and_then(Value::as_str)
                    .unwrap_or("end_turn");
                let is_cancel_stop = {
                    let r = stop_reason.trim().to_ascii_lowercase();
                    r == "cancelled" || r == "canceled"
                };
                let pre_wait_cancelled =
                    session.turn_cancelled.load(Ordering::SeqCst) || is_cancel_stop;
                let drain_timeout = if pre_wait_cancelled {
                    CANCEL_TURN_SETTLE_DRAIN_TIMEOUT
                } else {
                    TURN_SETTLE_DRAIN_TIMEOUT
                };
                let _ =
                    tokio::time::timeout(drain_timeout, session.wait_for_turn_settled(turn_epoch))
                        .await;
                self.acp_state.flush_session(&session.session_id);

                let was_cancelled = session.turn_cancelled.load(Ordering::SeqCst) || is_cancel_stop;
                let has_pending_perm = client.has_pending_permissions().await;

                if was_cancelled {
                    let settled_now = session.settle_turn_fallback(turn_epoch, || {
                        Self::sync_status(
                            &self.store,
                            &self.acp_state,
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Idle,
                            None,
                            true,
                        );
                    });
                    self.notify_observer_event(
                        &session.session_id,
                        &AcpEvent::StatusChanged {
                            status: AcpSessionStatus::Idle,
                            message: None,
                        },
                    );
                    if settled_now {
                        self.session_settled_notify.notify_waiters();
                    }
                } else if has_pending_perm {
                    let settled_now = session.settle_turn_fallback(turn_epoch, || {
                        Self::sync_status(
                            &self.store,
                            &self.acp_state,
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Waiting,
                            None,
                            true,
                        );
                    });
                    self.notify_observer_event(
                        &session.session_id,
                        &AcpEvent::StatusChanged {
                            status: AcpSessionStatus::Waiting,
                            message: None,
                        },
                    );
                    if settled_now {
                        self.session_settled_notify.notify_waiters();
                    }
                } else {
                    let mut notified_status = None;
                    let settled_now = session.settle_turn_fallback(turn_epoch, || {
                        let turn_text = session
                            .turn_text
                            .lock()
                            .map(|mut g| std::mem::take(&mut *g))
                            .unwrap_or_default();
                        let inferred = infer_turn_finished_status(stop_reason, &turn_text);
                        let final_status = if inferred == AcpSessionStatus::Running {
                            AcpSessionStatus::Done
                        } else {
                            inferred
                        };
                        notified_status = Some(final_status);
                        Self::sync_status(
                            &self.store,
                            &self.acp_state,
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            final_status,
                            None,
                            true,
                        );
                        if final_status != AcpSessionStatus::Error {
                            let _ = self
                                .store
                                .reset_acp_session_auto_resume_attempts(&session.session_id);
                        }
                    });
                    if settled_now {
                        self.session_settled_notify.notify_waiters();
                    } else if session.current_status() == AcpSessionStatus::Running {
                        notified_status = Some(AcpSessionStatus::Done);
                        Self::sync_status(
                            &self.store,
                            &self.acp_state,
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Done,
                            None,
                            true,
                        );
                        self.session_settled_notify.notify_waiters();
                    }
                    let terminal = notified_status.unwrap_or_else(|| session.current_status());
                    self.notify_observer_event(
                        &session.session_id,
                        &AcpEvent::StatusChanged {
                            status: terminal,
                            message: None,
                        },
                    );
                }

                Ok(val)
            }
            Err(err) => {
                session.abort_turn_epoch(turn_epoch);
                let was_cancelled = session.turn_cancelled.load(Ordering::SeqCst);
                if was_cancelled {
                    self.acp_state.flush_session(&session.session_id);
                    let (engine, _, _) = session.snapshot_meta();
                    self.emit_event_recorded(
                        session,
                        &engine,
                        AcpEvent::TurnFinished {
                            stop_reason: "cancelled".into(),
                        },
                    );
                    Self::sync_status(
                        &self.store,
                        &self.acp_state,
                        &self.bus,
                        &self.events_tx,
                        &self.event_seq,
                        session,
                        AcpSessionStatus::Idle,
                        None,
                        true,
                    );
                    return Ok(json!({ "stopReason": "cancelled" }));
                }
                let msg = err.to_string();
                self.acp_state
                    .record_error(&session.session_id, &msg, &msg, EventBus::now_ms());
                let (engine, _, _) = session.snapshot_meta();
                self.emit_event_recorded(
                    session,
                    &engine,
                    AcpEvent::Error {
                        message: msg.clone(),
                    },
                );
                Self::sync_status(
                    &self.store,
                    &self.acp_state,
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    session,
                    AcpSessionStatus::Error,
                    Some(msg.clone()),
                    true,
                );
                self.notify_observer_event(
                    &session.session_id,
                    &AcpEvent::StatusChanged {
                        status: AcpSessionStatus::Error,
                        message: Some(msg),
                    },
                );
                Err(err)
            }
        }
    }

    pub async fn prompt_session(&self, session_id: &str, text: &str) -> Result<Value, AcpError> {
        self.prompt_session_internal(session_id, text, None, Vec::new(), None)
            .await
    }

    pub async fn prompt_session_with_display(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
    ) -> Result<Value, AcpError> {
        self.prompt_session_internal(session_id, text, display_text, Vec::new(), None)
            .await
    }

    pub async fn prompt_session_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
    ) -> Result<Value, AcpError> {
        self.prompt_session_internal(session_id, text, display_text, attachments, None)
            .await
    }

    async fn prompt_session_internal(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
        source_label: Option<&str>,
    ) -> Result<Value, AcpError> {
        if text.trim().is_empty() && attachments.is_empty() {
            return Err(AcpError::InvalidParams("prompt cannot be empty".into()));
        }
        if !attachments.is_empty() {
            validate_acp_prompt_attachments(&attachments)
                .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
        }
        let session = self.get_or_load_session(session_id).await?;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        {
            let mut ts = session.turn_state.lock().await;
            session.begin_turn_locked(&mut ts);
        }
        let _ = self
            .store
            .reset_acp_session_auto_resume_attempts(&session.session_id);

        let stored_prompt = display_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| strip_injected_acp_prompt_context(text));
        if !stored_prompt.is_empty() || !attachments.is_empty() {
            let now_ms = EventBus::now_ms();
            let user_seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
            self.acp_state.append_user_prompt_with_attachments(
                &session.session_id,
                &stored_prompt,
                None,
                None,
                attachments.clone(),
                now_ms,
            );
            if let Some(label) = source_label {
                let (engine, _, _) = session.snapshot_meta();
                self.emit_event(
                    &session.session_id,
                    &engine,
                    AcpEvent::UserPrompt {
                        prompt_id: None,
                        text: stored_prompt.clone(),
                        source: None,
                        source_label: Some(label.to_string()),
                        attachments: attachments.clone(),
                    },
                );
            }
            session.record_timeline_item(AcpTimelineItem::User {
                id: format!("{}-user-{user_seq}", session.session_id),
                text: stored_prompt,
                attachments: attachments.clone(),
                ts: now_ms,
            });
        }

        self.notify_observer_turn_started(&session.session_id);
        let res = self.run_single_turn(&session, text, &attachments).await;
        let turn_succeeded = res.is_ok();
        let turn_stop_cancelled = Self::is_cancelled_turn_result(&res);
        let has_pending_perm = Self::session_has_pending_permissions(&session).await;

        let next_dispatch = {
            let mut ts = session.turn_state.lock().await;
            let destroyed = session.destroyed.load(Ordering::SeqCst);
            let force_target_id = ts.force_continue_prompt_id.take();
            let was_cancelled =
                session.turn_cancelled.load(Ordering::SeqCst) || turn_stop_cancelled;
            let status_now = session.current_status();
            let can_continue_normal = turn_succeeded
                && !destroyed
                && !was_cancelled
                && !has_pending_perm
                && status_now != AcpSessionStatus::Error;
            let candidate = if destroyed {
                None
            } else if let Some(target_id) = force_target_id {
                ts.queue
                    .iter()
                    .position(|entry| entry.id == target_id)
                    .and_then(|pos| ts.queue.remove(pos))
            } else if can_continue_normal {
                ts.queue.pop_front()
            } else {
                None
            };
            if let Some(item) = candidate {
                session.begin_turn_locked(&mut ts);
                let snapshot: Vec<AcpQueuedPromptItem> = ts
                    .queue
                    .iter()
                    .map(QueuedTurnEntry::to_public_item)
                    .collect();
                Some((item, snapshot))
            } else {
                ts.active = false;
                session.turn_idle_notify.notify_waiters();
                self.session_settled_notify.notify_waiters();
                None
            }
        };

        if let Some((item, snapshot)) = next_dispatch {
            self.prepare_dispatched_queued_prompt(&session, &item, snapshot);
            let pool = self.clone();
            let sess_clone = session.clone();
            tokio::spawn(async move {
                pool.run_turn_loop(sess_clone, item.wire_text, item.attachments)
                    .await;
            });
        }

        res
    }

    pub async fn cancel_session_with_outcome(
        &self,
        session_id: &str,
    ) -> Result<AcpCancelOutcome, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        let was_active = {
            let mut ts = session.turn_state.lock().await;
            ts.force_continue_prompt_id = None;
            session.current_status() == AcpSessionStatus::Running || ts.active
        };
        session.turn_cancelled.store(true, Ordering::SeqCst);

        let cancel_sender = session.take_cancel_sender_for_generation(None);
        let had_cancel = cancel_sender.is_some() || was_active;

        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        if let Some(client) = client_opt {
            let _ = client.cancel().await;
        }
        if let Some(tx) = cancel_sender {
            let _ = tx.send(());
        }

        if had_cancel {
            let _ = tokio::time::timeout(Duration::from_millis(1600), async {
                loop {
                    let notified = session.turn_idle_notify.notified();
                    tokio::pin!(notified);
                    notified.as_mut().enable();
                    if !session.turn_state.lock().await.active {
                        break;
                    }
                    notified.await;
                }
            })
            .await;

            if session.current_status() != AcpSessionStatus::Idle {
                Self::sync_status(
                    &self.store,
                    &self.acp_state,
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Idle,
                    None,
                    true,
                );
            }
            self.session_settled_notify.notify_waiters();
        }

        Ok(AcpCancelOutcome {
            ok: true,
            session_id: session.session_id.clone(),
            cancelled: had_cancel,
            status: session.current_status(),
        })
    }

    pub async fn cancel_session(&self, session_id: &str) -> Result<bool, AcpError> {
        Ok(self
            .cancel_session_with_outcome(session_id)
            .await?
            .cancelled)
    }

    fn ensure_route_worker(
        &self,
        session: &Arc<ManagedAcpSession>,
    ) -> Result<tokio::sync::mpsc::UnboundedSender<QueuedRoutedPrompt>, BusError> {
        let mut guard = session
            .route_tx
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        if let Some(tx) = guard.as_ref() {
            if !tx.is_closed() {
                return Ok(tx.clone());
            }
        }
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<QueuedRoutedPrompt>();
        let pool = self.clone();
        let session_id = session.session_id.clone();
        tokio::spawn(async move {
            while let Some(item) = rx.recv().await {
                if let Err(err) = pool
                    .prompt_session_internal(
                        &session_id,
                        &item.text,
                        None,
                        Vec::new(),
                        item.source_label.as_deref(),
                    )
                    .await
                {
                    warn!(
                        session_id = %session_id,
                        error = %err,
                        "routed ACP session prompt turn failed"
                    );
                }
            }
        });
        *guard = Some(tx.clone());
        Ok(tx)
    }
}

#[async_trait::async_trait]
impl AcpRouteDeliverer for AcpSessionPool {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError> {
        let target_id = dispatch.target_session_id.trim();
        if target_id.is_empty() {
            return Err(BusError::InvalidCanvas(
                "target ACP session ID cannot be empty".into(),
            ));
        }

        if let Some(record) = self
            .store
            .get_acp_session_with_timeline_limit(target_id, 0)?
        {
            if record.archived || record.archived_at.is_some() || !record.visible {
                return Err(BusError::InvalidCanvas(format!(
                    "ACP session '{target_id}' is archived"
                )));
            }
        }

        let session = self
            .get_or_load_session(target_id)
            .await
            .map_err(|err| BusError::InvalidCanvas(err.to_string()))?;

        if session.destroyed.load(Ordering::SeqCst) {
            return Err(BusError::InvalidCanvas(format!(
                "ACP session '{target_id}' has been destroyed"
            )));
        }
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);

        self.ensure_started(&session)
            .await
            .map_err(|err| BusError::InvalidCanvas(err.to_string()))?;

        let source_label = if widget_pkg::is_artifact_feedback_rule_id(&dispatch.rule_id) {
            let widget_name = dispatch
                .source_widget_id
                .as_deref()
                .and_then(|wid| self.store.get_widget(wid).ok().flatten())
                .map(|pkg| pkg.manifest.name)
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| dispatch.rule_name.clone());
            let locale = self
                .store
                .load_desktop_settings()
                .map(|s| s.locale.resolve_with(|| (self.locale_detector)()))
                .unwrap_or(hub_contracts::desktop::ResolvedLocale::EnUs);
            match locale {
                hub_contracts::desktop::ResolvedLocale::ZhCn => {
                    format!("来自监控卡：{widget_name}")
                }
                hub_contracts::desktop::ResolvedLocale::EnUs => {
                    format!("From Monitor: {widget_name}")
                }
            }
        } else {
            dispatch.rule_name.clone()
        };

        let tx = self.ensure_route_worker(&session)?;
        tx.send(QueuedRoutedPrompt {
            text: dispatch.rendered_prompt.clone(),
            source_label: Some(source_label),
        })
        .map_err(|_| {
            BusError::InvalidCanvas(format!("ACP session '{target_id}' route worker is closed"))
        })?;

        let (_, title, _) = session.snapshot_meta();
        Ok(AcpRouteDeliveryOutcome {
            target_session_label: Some(title),
        })
    }
}
