use super::super::protocol::{
    apply_event_to_timeline, push_timeline_item, sanitize_acp_session_title,
};
use super::super::session::AcpSessionClient;
use super::super::types::{derive_default_acp_title, AcpSessionSpec, AcpSessionStatusInfo};
use hub_contracts::acp::{
    AcpDispatchSource, AcpModelOption, AcpPermissionMode, AcpPromptAttachment,
    AcpPromptCapabilities, AcpSessionStatus, AcpThoughtLevelOption, AcpTimelineItem,
};
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::ipc::{AcpEvent, AcpQueuedPromptItem};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;
use tokio::sync::{oneshot, Mutex, Notify};
use tokio::task::JoinHandle;

pub(super) struct QueuedTurnEntry {
    pub(super) id: String,
    pub(super) wire_text: String,
    pub(super) display_text: String,
    pub(super) source: Option<AcpDispatchSource>,
    pub(super) attachments: Vec<AcpPromptAttachment>,
}

impl QueuedTurnEntry {
    pub(super) fn to_public_item(&self) -> AcpQueuedPromptItem {
        AcpQueuedPromptItem {
            id: self.id.clone(),
            text: self.display_text.clone(),
            source: self.source.clone(),
            attachments: self.attachments.clone(),
        }
    }
}

pub(super) struct ActiveClientHandle {
    pub(super) client: Arc<AcpSessionClient>,
    pub(super) forwarder: JoinHandle<()>,
}

#[derive(Default)]
pub(super) struct SessionTurnState {
    pub(super) active: bool,
    pub(super) queue: VecDeque<QueuedTurnEntry>,
    pub(super) turn_generation: u64,
    pub(super) force_continue_prompt_id: Option<String>,
}

#[derive(Default)]
pub(super) struct TurnSettlementState {
    pub(super) current_epoch: u64,
    pub(super) settled_epoch: u64,
    pub(super) pending_forwarder_epochs: VecDeque<u64>,
}

pub(super) struct QueuedRoutedPrompt {
    pub(super) text: String,
    pub(super) source_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpDeliveredInstructionsSnapshot {
    pub canvas_id: String,
    pub auto_deliver_artifacts: bool,
    pub locale: ResolvedLocale,
    pub system_prompt: Option<String>,
}

pub(super) struct ManagedAcpSession {
    pub(super) session_id: String,
    pub(super) canvas_id: StdMutex<String>,
    pub(super) engine: StdMutex<String>,
    pub(super) title: StdMutex<String>,
    pub(super) title_customized: AtomicBool,
    pub(super) command: StdMutex<Option<String>>,
    pub(super) args: StdMutex<Vec<String>>,
    pub(super) cwd: StdMutex<String>,
    pub(super) system_prompt: StdMutex<Option<String>>,
    pub(super) interactive_permissions: StdMutex<bool>,
    pub(super) permission_mode: StdMutex<AcpPermissionMode>,
    pub(super) auto_deliver_artifacts: AtomicBool,
    pub(super) observer_paused: AtomicBool,
    pub(super) model_id: StdMutex<Option<String>>,
    pub(super) available_models: StdMutex<Vec<AcpModelOption>>,
    pub(super) model_switch_supported: StdMutex<Option<bool>>,
    pub(super) thought_level: StdMutex<Option<String>>,
    pub(super) available_thought_levels: StdMutex<Vec<AcpThoughtLevelOption>>,
    pub(super) thought_level_switch_supported: StdMutex<Option<bool>>,
    pub(super) remote_session_id: StdMutex<Option<String>>,
    pub(super) prompt_capabilities: StdMutex<Option<AcpPromptCapabilities>>,
    pub(super) timeline: StdMutex<Vec<AcpTimelineItem>>,
    pub(super) parent_session_id: StdMutex<Option<String>>,
    pub(super) last_sent_canvas_id: StdMutex<Option<String>>,
    pub(super) last_sent_auto_deliver_artifacts: StdMutex<Option<bool>>,
    pub(super) last_sent_locale: StdMutex<Option<ResolvedLocale>>,
    pub(super) mcp_delivered_instructions: StdMutex<Option<McpDeliveredInstructionsSnapshot>>,
    pub(super) needs_context_bootstrap: AtomicBool,
    pub(super) needs_prompt_context: AtomicBool,
    pub(super) status: StdMutex<AcpSessionStatus>,
    pub(super) last_error: StdMutex<Option<String>>,
    pub(super) destroyed: AtomicBool,
    pub(super) turn_cancelled: AtomicBool,
    pub(super) auto_resume_suppressed: AtomicBool,
    pub(super) turn_text: StdMutex<String>,
    pub(super) client: Mutex<Option<ActiveClientHandle>>,
    pub(super) prompt_turn_lock: Mutex<()>,
    pub(super) turn_state: Mutex<SessionTurnState>,
    pub(super) route_tx: StdMutex<Option<tokio::sync::mpsc::UnboundedSender<QueuedRoutedPrompt>>>,
    pub(super) cancel_tx: StdMutex<Option<(u64, oneshot::Sender<()>)>>,
    pub(super) active_turn_generation: AtomicU64,
    pub(super) active_turn_started_at: StdMutex<Option<Instant>>,
    pub(super) pending_permission_alerts: StdMutex<HashMap<String, oneshot::Sender<()>>>,
    pub(super) turn_settlement: StdMutex<TurnSettlementState>,
    pub(super) turn_settled_notify: Arc<Notify>,
    pub(super) turn_idle_notify: Arc<Notify>,
    pub(super) last_recorded_seq: AtomicU64,
}

impl ManagedAcpSession {
    pub(super) fn from_record(rec: hub_contracts::acp::AcpSessionCardRecord) -> Self {
        let has_history = !rec.timeline.is_empty();
        let initial_sent_canvas = if has_history {
            Some(rec.canvas_id.clone())
        } else {
            None
        };
        let initial_sent_auto_deliver = if has_history {
            Some(rec.auto_deliver_artifacts)
        } else {
            None
        };
        let spec = AcpSessionSpec {
            session_id: rec.session_id,
            canvas_id: rec.canvas_id,
            engine: rec.engine,
            title: rec.title,
            command: rec.command,
            args: rec.args,
            cwd: rec.cwd,
            system_prompt: rec.system_prompt,
            interactive_permissions: rec.permission_mode != AcpPermissionMode::AutoSession,
            permission_mode: rec.permission_mode,
            auto_deliver_artifacts: rec.auto_deliver_artifacts,
            observer_paused: rec.observer_paused,
            model_id: rec.model_id.or(rec.model),
            available_models: rec.available_models,
            model_switch_supported: Some(rec.model_switch_supported),
            thought_level: rec.thought_level,
            available_thought_levels: rec.available_thought_levels,
            thought_level_switch_supported: Some(rec.thought_level_switch_supported),
            remote_session_id: rec.remote_session_id,
            prompt_capabilities: rec.prompt_capabilities,
            timeline: rec.timeline,
            parent_session_id: rec.parent_session_id,
        };
        let sess = Self::new(spec);
        sess.set_last_sent_canvas_id(initial_sent_canvas);
        sess.set_last_sent_auto_deliver_artifacts(initial_sent_auto_deliver);
        sess.set_status_state(rec.status, rec.last_error);
        sess
    }

    pub(super) fn new(spec: AcpSessionSpec) -> Self {
        let default_title = derive_default_acp_title(&spec.engine, &spec.cwd);
        let (clean_title, title_customized) = match sanitize_acp_session_title(&spec.title) {
            Some(clean) => {
                let customized = clean != default_title;
                (clean, customized)
            }
            None => (default_title, false),
        };
        let clean_canvas_id = if spec.canvas_id.trim().is_empty() {
            hub_contracts::canvas::DEFAULT_CANVAS_ID.to_string()
        } else {
            spec.canvas_id.trim().to_string()
        };
        let clean_system_prompt = spec
            .system_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let initial_perm_mode =
            if !spec.interactive_permissions && spec.permission_mode == AcpPermissionMode::Ask {
                AcpPermissionMode::AutoSession
            } else {
                spec.permission_mode
            };
        Self {
            session_id: spec.session_id,
            canvas_id: StdMutex::new(clean_canvas_id),
            engine: StdMutex::new(spec.engine),
            title: StdMutex::new(clean_title),
            title_customized: AtomicBool::new(title_customized),
            command: StdMutex::new(spec.command),
            args: StdMutex::new(spec.args),
            cwd: StdMutex::new(spec.cwd),
            system_prompt: StdMutex::new(clean_system_prompt),
            interactive_permissions: StdMutex::new(initial_perm_mode.is_interactive()),
            permission_mode: StdMutex::new(initial_perm_mode),
            auto_deliver_artifacts: AtomicBool::new(spec.auto_deliver_artifacts),
            observer_paused: AtomicBool::new(spec.observer_paused),
            model_id: StdMutex::new(spec.model_id),
            available_models: StdMutex::new(spec.available_models),
            model_switch_supported: StdMutex::new(spec.model_switch_supported),
            thought_level: StdMutex::new(spec.thought_level),
            available_thought_levels: StdMutex::new(spec.available_thought_levels),
            thought_level_switch_supported: StdMutex::new(spec.thought_level_switch_supported),
            remote_session_id: StdMutex::new(spec.remote_session_id),
            prompt_capabilities: StdMutex::new(spec.prompt_capabilities),
            timeline: StdMutex::new(spec.timeline),
            parent_session_id: StdMutex::new(spec.parent_session_id),
            last_sent_canvas_id: StdMutex::new(None),
            last_sent_auto_deliver_artifacts: StdMutex::new(None),
            last_sent_locale: StdMutex::new(None),
            mcp_delivered_instructions: StdMutex::new(None),
            needs_context_bootstrap: AtomicBool::new(false),
            needs_prompt_context: AtomicBool::new(false),
            status: StdMutex::new(AcpSessionStatus::Idle),
            last_error: StdMutex::new(None),
            destroyed: AtomicBool::new(false),
            turn_cancelled: AtomicBool::new(false),
            auto_resume_suppressed: AtomicBool::new(false),
            turn_text: StdMutex::new(String::new()),
            client: Mutex::new(None),
            prompt_turn_lock: Mutex::new(()),
            turn_state: Mutex::new(SessionTurnState::default()),
            route_tx: StdMutex::new(None),
            cancel_tx: StdMutex::new(None),
            active_turn_generation: AtomicU64::new(0),
            active_turn_started_at: StdMutex::new(None),
            pending_permission_alerts: StdMutex::new(HashMap::new()),
            turn_settlement: StdMutex::new(TurnSettlementState::default()),
            turn_settled_notify: Arc::new(Notify::new()),
            turn_idle_notify: Arc::new(Notify::new()),
            last_recorded_seq: AtomicU64::new(0),
        }
    }

    pub(super) fn begin_turn_locked(&self, ts: &mut SessionTurnState) -> u64 {
        ts.active = true;
        ts.force_continue_prompt_id = None;
        ts.turn_generation = ts.turn_generation.wrapping_add(1);
        let gen = ts.turn_generation;
        self.active_turn_generation
            .store(gen, std::sync::atomic::Ordering::SeqCst);
        self.turn_cancelled
            .store(false, std::sync::atomic::Ordering::SeqCst);
        if let Ok(mut guard) = self.active_turn_started_at.lock() {
            *guard = Some(Instant::now());
        }
        gen
    }

    pub(super) fn take_turn_elapsed_sec(&self) -> Option<u64> {
        let started = self.active_turn_started_at.lock().ok()?.take()?;
        Some(started.elapsed().as_secs())
    }

    pub(super) fn register_permission_alert(
        &self,
        request_id: String,
    ) -> Option<oneshot::Receiver<()>> {
        let mut guard = self.pending_permission_alerts.lock().ok()?;
        if guard.contains_key(&request_id) {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        guard.insert(request_id, tx);
        Some(rx)
    }

    pub(super) fn take_permission_alert(&self, request_id: &str) -> Option<oneshot::Sender<()>> {
        self.pending_permission_alerts
            .lock()
            .ok()?
            .remove(request_id)
    }

    pub(super) fn cancel_permission_alert(&self, request_id: &str) {
        if let Some(tx) = self.take_permission_alert(request_id) {
            let _ = tx.send(());
        }
    }

    pub(super) fn cancel_all_permission_alerts(&self) {
        if let Ok(mut guard) = self.pending_permission_alerts.lock() {
            for (_, tx) in guard.drain() {
                let _ = tx.send(());
            }
        }
    }

    pub(super) fn take_cancel_sender_for_generation(
        &self,
        expected_gen: Option<u64>,
    ) -> Option<oneshot::Sender<()>> {
        let Ok(mut guard) = self.cancel_tx.lock() else {
            return None;
        };
        match expected_gen {
            Some(target) => {
                if guard.as_ref().is_some_and(|(gen, _)| *gen == target) {
                    guard.take().map(|(_, tx)| tx)
                } else {
                    None
                }
            }
            None => guard.take().map(|(_, tx)| tx),
        }
    }

    pub(super) fn snapshot_meta(&self) -> (String, String, String) {
        let engine = self.engine.lock().map(|g| g.clone()).unwrap_or_default();
        let title = self.title.lock().map(|g| g.clone()).unwrap_or_default();
        let cwd = self.cwd.lock().map(|g| g.clone()).unwrap_or_default();
        (engine, title, cwd)
    }

    pub(super) fn is_title_customized(&self) -> bool {
        self.title_customized
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(super) fn set_title_customized(&self, customized: bool) {
        self.title_customized
            .store(customized, std::sync::atomic::Ordering::SeqCst);
    }

    /// Apply an ACP protocol-generated conversation title if and only if the user has not
    /// manually customized the session title. Returns `Some(applied_title)` when updated.
    pub(super) fn try_apply_protocol_title(&self, candidate: &str) -> Option<String> {
        let clean = sanitize_acp_session_title(candidate)?;
        if self.is_title_customized() {
            return None;
        }
        let mut guard = self.title.lock().ok()?;
        if *guard == clean {
            return None;
        }
        *guard = clean.clone();
        Some(clean)
    }

    pub(super) fn snapshot_canvas_id(&self) -> String {
        self.canvas_id
            .lock()
            .map(|g| g.clone())
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| hub_contracts::canvas::DEFAULT_CANVAS_ID.to_string())
    }

    pub(super) fn snapshot_system_prompt(&self) -> Option<String> {
        self.system_prompt.lock().ok().and_then(|g| g.clone())
    }

    pub(super) fn snapshot_last_sent_canvas_id(&self) -> Option<String> {
        self.last_sent_canvas_id.lock().ok().and_then(|g| g.clone())
    }

    pub(super) fn set_last_sent_canvas_id(&self, canvas_id: Option<String>) {
        if let Ok(mut g) = self.last_sent_canvas_id.lock() {
            *g = canvas_id;
        }
    }

    pub(super) fn current_auto_deliver_artifacts(&self) -> bool {
        self.auto_deliver_artifacts
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(super) fn set_auto_deliver_artifacts(&self, enabled: bool) {
        self.auto_deliver_artifacts
            .store(enabled, std::sync::atomic::Ordering::SeqCst);
    }

    pub(super) fn current_observer_paused(&self) -> bool {
        self.observer_paused
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(super) fn set_observer_paused(&self, paused: bool) {
        self.observer_paused
            .store(paused, std::sync::atomic::Ordering::SeqCst);
    }

    pub(super) fn snapshot_last_sent_auto_deliver_artifacts(&self) -> Option<bool> {
        self.last_sent_auto_deliver_artifacts
            .lock()
            .ok()
            .and_then(|g| *g)
    }

    pub(super) fn set_last_sent_auto_deliver_artifacts(&self, enabled: Option<bool>) {
        if let Ok(mut g) = self.last_sent_auto_deliver_artifacts.lock() {
            *g = enabled;
        }
    }

    pub(super) fn snapshot_last_sent_locale(&self) -> Option<ResolvedLocale> {
        self.last_sent_locale.lock().ok().and_then(|g| *g)
    }

    pub(super) fn set_last_sent_locale(&self, locale: Option<ResolvedLocale>) {
        if let Ok(mut g) = self.last_sent_locale.lock() {
            *g = locale;
        }
    }

    pub(super) fn set_mcp_delivered_instructions(
        &self,
        snapshot: Option<McpDeliveredInstructionsSnapshot>,
    ) {
        if let Ok(mut g) = self.mcp_delivered_instructions.lock() {
            *g = snapshot;
        }
    }

    pub(super) fn current_permission_mode(&self) -> AcpPermissionMode {
        self.permission_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(AcpPermissionMode::Ask)
    }

    pub(super) fn current_model_state(
        &self,
    ) -> (Option<String>, Vec<AcpModelOption>, Option<bool>) {
        let model_id = self.model_id.lock().ok().and_then(|g| g.clone());
        let avail = self
            .available_models
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let supported = self.model_switch_supported.lock().ok().and_then(|g| *g);
        (model_id, avail, supported)
    }

    pub(super) fn current_thought_level_state(
        &self,
    ) -> (Option<String>, Vec<AcpThoughtLevelOption>, Option<bool>) {
        let thought_level = self.thought_level.lock().ok().and_then(|g| g.clone());
        let avail = self
            .available_thought_levels
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let supported = self
            .thought_level_switch_supported
            .lock()
            .ok()
            .and_then(|g| *g);
        (thought_level, avail, supported)
    }

    pub(super) fn current_remote_session_id(&self) -> Option<String> {
        self.remote_session_id.lock().ok().and_then(|g| g.clone())
    }

    pub(super) fn current_prompt_capabilities(&self) -> Option<AcpPromptCapabilities> {
        self.prompt_capabilities.lock().ok().and_then(|g| g.clone())
    }

    pub(super) fn timeline_snapshot(&self) -> Vec<AcpTimelineItem> {
        self.timeline.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub(super) fn record_timeline_item(&self, item: AcpTimelineItem) {
        if let Ok(mut guard) = self.timeline.lock() {
            push_timeline_item(&mut guard, item);
        }
    }

    pub(super) fn apply_timeline_event(&self, evt: &AcpEvent, seq: u64, ts: i64) {
        if let Ok(mut guard) = self.timeline.lock() {
            apply_event_to_timeline(&mut guard, &self.session_id, evt, seq, ts);
        }
    }

    pub(super) fn current_status(&self) -> AcpSessionStatus {
        self.status
            .lock()
            .map(|g| *g)
            .unwrap_or(AcpSessionStatus::Idle)
    }

    pub(super) fn current_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
    }

    pub(super) async fn is_connected(&self) -> bool {
        self.client
            .lock()
            .await
            .as_ref()
            .is_some_and(|h| h.client.is_alive())
    }

    pub(super) fn set_status_state(&self, status: AcpSessionStatus, error: Option<String>) {
        if let Ok(mut g) = self.status.lock() {
            *g = status;
        }
        if let Ok(mut g) = self.last_error.lock() {
            *g = error;
        }
    }

    pub(super) fn begin_turn_epoch(&self) -> u64 {
        if let Ok(mut state) = self.turn_settlement.lock() {
            state.current_epoch = state.current_epoch.saturating_add(1);
            let epoch = state.current_epoch;
            state.pending_forwarder_epochs.push_back(epoch);
            epoch
        } else {
            0
        }
    }

    pub(super) fn clear_pending_forwarder_epochs(&self) {
        if let Ok(mut state) = self.turn_settlement.lock() {
            state.pending_forwarder_epochs.clear();
        }
    }

    pub(super) fn abort_turn_epoch(&self, epoch: u64) {
        if epoch == 0 {
            return;
        }
        if let Ok(mut state) = self.turn_settlement.lock() {
            if let Some(pos) = state
                .pending_forwarder_epochs
                .iter()
                .position(|&pending| pending == epoch)
            {
                state.pending_forwarder_epochs.remove(pos);
            }
            state.settled_epoch = state.settled_epoch.max(epoch);
        }
        self.turn_settled_notify.notify_waiters();
    }

    pub(super) fn is_turn_settled(&self, target_epoch: u64) -> bool {
        if target_epoch == 0 {
            return true;
        }
        self.turn_settlement
            .lock()
            .map(|state| state.settled_epoch >= target_epoch)
            .unwrap_or(true)
    }

    pub(super) async fn wait_for_turn_settled(&self, target_epoch: u64) {
        loop {
            let notified = self.turn_settled_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_turn_settled(target_epoch) || self.destroyed.load(Ordering::SeqCst) {
                return;
            }
            notified.await;
        }
    }

    /// Atomically settle the next forwarder `TurnFinished` epoch while holding `turn_settlement`
    /// so `run_single_turn` cannot observe `settled_epoch >= target_epoch` before `on_settle`
    /// completes, and stale `TurnFinished` events from already-settled epochs are ignored.
    pub(super) fn settle_turn_from_forwarder<F>(
        &self,
        had_broadcast_lag: bool,
        on_settle: F,
    ) -> bool
    where
        F: FnOnce(),
    {
        let settled = if let Ok(mut state) = self.turn_settlement.lock() {
            if had_broadcast_lag {
                while state
                    .pending_forwarder_epochs
                    .front()
                    .is_some_and(|&epoch| epoch <= state.settled_epoch)
                {
                    state.pending_forwarder_epochs.pop_front();
                }
            }
            let target_epoch = state
                .pending_forwarder_epochs
                .pop_front()
                .unwrap_or(state.current_epoch);
            if target_epoch == 0 || target_epoch <= state.settled_epoch {
                false
            } else {
                on_settle();
                state.settled_epoch = state.settled_epoch.max(target_epoch);
                true
            }
        } else {
            false
        };
        if settled {
            self.turn_settled_notify.notify_waiters();
        }
        settled
    }

    /// Deterministically settle `target_epoch` from `run_single_turn` if the forwarder has not
    /// already settled it.
    pub(super) fn settle_turn_fallback<F>(&self, target_epoch: u64, on_settle: F) -> bool
    where
        F: FnOnce(),
    {
        let settled = if let Ok(mut state) = self.turn_settlement.lock() {
            if target_epoch == 0 || state.settled_epoch >= target_epoch {
                false
            } else {
                on_settle();
                state.settled_epoch = state.settled_epoch.max(target_epoch);
                true
            }
        } else {
            false
        };
        if settled {
            self.turn_settled_notify.notify_waiters();
        }
        settled
    }

    pub(super) fn update_config(&self, spec: &AcpSessionSpec) {
        if !spec.canvas_id.trim().is_empty() {
            if let Ok(mut g) = self.canvas_id.lock() {
                *g = spec.canvas_id.trim().to_string();
            }
        }
        if let Ok(mut g) = self.engine.lock() {
            *g = spec.engine.clone();
        }
        if let Ok(mut g) = self.title.lock() {
            *g = if spec.title.trim().is_empty() {
                derive_default_acp_title(&spec.engine, &spec.cwd)
            } else {
                spec.title.trim().to_string()
            };
        }
        if let Ok(mut g) = self.command.lock() {
            *g = spec.command.clone();
        }
        if let Ok(mut g) = self.args.lock() {
            *g = spec.args.clone();
        }
        if let Ok(mut g) = self.cwd.lock() {
            *g = spec.cwd.clone();
        }
        if spec.system_prompt.is_some() {
            if let Ok(mut g) = self.system_prompt.lock() {
                *g = spec
                    .system_prompt
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
            }
        }
        if spec.parent_session_id.is_some() {
            if let Ok(mut g) = self.parent_session_id.lock() {
                *g = spec.parent_session_id.clone();
            }
        }
        if spec.model_id.is_some() {
            if let Ok(mut g) = self.model_id.lock() {
                *g = spec.model_id.clone();
            }
        }
        if !spec.available_models.is_empty() {
            if let Ok(mut g) = self.available_models.lock() {
                *g = spec.available_models.clone();
            }
        }
        if spec.model_switch_supported.is_some() {
            if let Ok(mut g) = self.model_switch_supported.lock() {
                *g = spec.model_switch_supported;
            }
        }
        if spec.thought_level.is_some() {
            if let Ok(mut g) = self.thought_level.lock() {
                *g = spec.thought_level.clone();
            }
        }
        if !spec.available_thought_levels.is_empty() {
            if let Ok(mut g) = self.available_thought_levels.lock() {
                *g = spec.available_thought_levels.clone();
            }
        }
        if spec.thought_level_switch_supported.is_some() {
            if let Ok(mut g) = self.thought_level_switch_supported.lock() {
                *g = spec.thought_level_switch_supported;
            }
        }
        if spec.permission_mode != AcpPermissionMode::Ask || !spec.interactive_permissions {
            let mode = if !spec.interactive_permissions
                && spec.permission_mode == AcpPermissionMode::Ask
            {
                AcpPermissionMode::AutoSession
            } else {
                spec.permission_mode
            };
            if let Ok(mut g) = self.permission_mode.lock() {
                *g = mode;
            }
            if let Ok(mut g) = self.interactive_permissions.lock() {
                *g = mode.is_interactive();
            }
        }
        self.set_auto_deliver_artifacts(spec.auto_deliver_artifacts);
        self.set_observer_paused(spec.observer_paused);
        if spec.remote_session_id.is_some() {
            if let Ok(mut g) = self.remote_session_id.lock() {
                *g = spec.remote_session_id.clone();
            }
        }
        if spec.prompt_capabilities.is_some() {
            if let Ok(mut g) = self.prompt_capabilities.lock() {
                *g = spec.prompt_capabilities.clone();
            }
        }
        if !spec.timeline.is_empty() {
            if let Ok(mut g) = self.timeline.lock() {
                *g = spec.timeline.clone();
            }
        }
    }

    pub(super) fn to_status_info(&self, connected: bool, mcp_url: &str) -> AcpSessionStatusInfo {
        let (engine, title, cwd) = self.snapshot_meta();
        let (model_id, available_models, model_switch_supported) = self.current_model_state();
        let (thought_level, available_thought_levels, thought_level_switch_supported) =
            self.current_thought_level_state();
        AcpSessionStatusInfo {
            session_id: self.session_id.clone(),
            engine,
            title,
            cwd,
            connected,
            status: self.current_status(),
            last_error: self.current_error(),
            mcp_url: mcp_url.to_string(),
            model_id,
            available_models,
            model_switch_supported,
            thought_level,
            available_thought_levels,
            thought_level_switch_supported,
            permission_mode: self.current_permission_mode(),
            auto_deliver_artifacts: self.current_auto_deliver_artifacts(),
            observer_paused: self.current_observer_paused(),
            remote_session_id: self.current_remote_session_id(),
            prompt_capabilities: self.current_prompt_capabilities(),
        }
    }
}
