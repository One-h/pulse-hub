mod auto_resume;
mod controls;
mod lifecycle;
mod observer;
mod session;
mod turns;

pub use self::auto_resume::{AUTO_RESUME_DISPATCH_KIND, MAX_AUTO_RESUME_ATTEMPTS};
pub use self::observer::{
    build_existing_artifacts_summary_for_session, canonical_observer_board_artifact_id,
    canonical_observer_graph_artifact_id, format_observer_delta_entries,
    format_observer_delta_entries_with_budget, shorten_head_tail, MAX_OBSERVER_DELTA_CHARS,
    OBSERVER_ROTATION_CHAR_THRESHOLD,
};
pub(crate) use self::observer::{
    collect_sketch_summary_tags_recursive, collect_top_level_fade_summary, OBSERVER_DELIVER_AUTHOR,
};
pub use self::session::McpDeliveredInstructionsSnapshot;

use self::observer::SidecarObserverManager;

use self::session::ManagedAcpSession;
use super::host::AcpEngineHostPool;
use super::live_state::AcpLiveStore;
use super::protocol::resolve_agent_command_for_engine;
use super::types::{
    derive_default_acp_title, extract_cwd_basename, AcpAutoResumeCandidate, AcpError,
    AcpSessionSpec, AcpSessionStatusInfo, ACP_DRAWER_SESSION_ID,
};
use super::AcpLiveSessionMeta;
use core_bus::{normalize_engine_id, EventBus};
use hub_contracts::acp::{
    AcpDispatchSource, AcpPromptAttachment, AcpSessionStatus, AcpTimelineItem,
};
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::events::{HubAcpDispatchedPayload, HubEvent};
use hub_contracts::ipc::{AcpAutoResumeNotice, AcpEvent, AcpSessionEvent};
use hub_store::StateStore;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{broadcast, Mutex, Notify};

type EngineCommandOverrides = Arc<StdMutex<HashMap<String, (String, Vec<String>)>>>;

#[derive(Clone)]
pub struct AcpSessionPool {
    sessions: Arc<Mutex<HashMap<String, Arc<ManagedAcpSession>>>>,
    host_pool: AcpEngineHostPool,
    engine_overrides: EngineCommandOverrides,
    spawn_gate: Arc<Mutex<()>>,
    events_tx: broadcast::Sender<AcpSessionEvent>,
    event_seq: Arc<AtomicU64>,
    pending_auto_resumes: Arc<Mutex<Vec<AcpAutoResumeCandidate>>>,
    auto_resume_notice: Arc<StdMutex<Option<AcpAutoResumeNotice>>>,
    session_settled_notify: Arc<Notify>,
    shutdown_requested: Arc<AtomicBool>,
    store: StateStore,
    bus: EventBus,
    acp_state: Arc<AcpLiveStore>,
    locale_detector: Arc<dyn Fn() -> ResolvedLocale + Send + Sync>,
    mcp_url: String,
    mcp_token: String,
    acp_attachments_dir: Option<PathBuf>,
    forwarder_turn_finished_delay_ms: Arc<AtomicU64>,
    suppress_forwarder_turn_finished: Arc<AtomicBool>,
    observer_manager: Arc<SidecarObserverManager>,
}

impl AcpSessionPool {
    pub fn new(store: StateStore, bus: EventBus, mcp_url: String, mcp_token: String) -> Self {
        let (events_tx, _) = broadcast::channel(1024);
        let acp_state = Arc::new(AcpLiveStore::new(store.clone()));
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            host_pool: AcpEngineHostPool::new(),
            engine_overrides: Arc::new(StdMutex::new(HashMap::new())),
            spawn_gate: Arc::new(Mutex::new(())),
            events_tx,
            event_seq: Arc::new(AtomicU64::new(1)),
            pending_auto_resumes: Arc::new(Mutex::new(Vec::new())),
            auto_resume_notice: Arc::new(StdMutex::new(None)),
            session_settled_notify: Arc::new(Notify::new()),
            shutdown_requested: Arc::new(AtomicBool::new(false)),
            store,
            bus,
            acp_state,
            locale_detector: Arc::new(|| ResolvedLocale::EnUs),
            mcp_url,
            mcp_token,
            acp_attachments_dir: None,
            forwarder_turn_finished_delay_ms: Arc::new(AtomicU64::new(0)),
            suppress_forwarder_turn_finished: Arc::new(AtomicBool::new(false)),
            observer_manager: Arc::new(SidecarObserverManager::default()),
        }
    }

    pub fn with_locale_detector<F>(mut self, detector: F) -> Self
    where
        F: Fn() -> ResolvedLocale + Send + Sync + 'static,
    {
        self.locale_detector = Arc::new(detector);
        self
    }

    pub fn store(&self) -> &StateStore {
        &self.store
    }

    pub fn acp_state(&self) -> &Arc<AcpLiveStore> {
        &self.acp_state
    }

    pub fn with_acp_attachments_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.acp_attachments_dir = Some(dir.into());
        self
    }

    pub fn acp_attachments_dir(&self) -> Option<&Path> {
        self.acp_attachments_dir.as_deref()
    }

    /// Override command resolution for a given engine ID (used in integration tests).
    pub fn set_engine_command_override(
        &self,
        engine: &str,
        command: impl Into<String>,
        args: Vec<String>,
    ) {
        let key = normalize_engine_id(engine)
            .unwrap_or(engine.trim())
            .to_string();
        if let Ok(mut guard) = self.engine_overrides.lock() {
            guard.insert(key, (command.into(), args));
        }
    }

    /// Inject artificial delay before the forwarder settles `TurnFinished` (used in integration tests).
    #[doc(hidden)]
    pub fn set_forwarder_turn_finished_delay_for_test(&self, delay: Duration) {
        let ms = u64::try_from(delay.as_millis()).unwrap_or(u64::MAX);
        self.forwarder_turn_finished_delay_ms
            .store(ms, Ordering::SeqCst);
    }

    /// Suppress `TurnFinished` handling in the forwarder to simulate engines or lagged streams
    /// that do not deliver an independent `TurnFinished` event (used in integration tests).
    #[doc(hidden)]
    pub fn set_suppress_forwarder_turn_finished_for_test(&self, suppress: bool) {
        self.suppress_forwarder_turn_finished
            .store(suppress, Ordering::SeqCst);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AcpSessionEvent> {
        self.events_tx.subscribe()
    }

    pub fn mcp_url(&self) -> &str {
        &self.mcp_url
    }

    fn emit_event_recorded(&self, session: &ManagedAcpSession, engine: &str, event: AcpEvent) {
        let seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
        let ts = EventBus::now_ms();
        session.last_recorded_seq.store(seq, Ordering::SeqCst);
        let _ = self.events_tx.send(AcpSessionEvent {
            session_id: session.session_id.clone(),
            engine: engine.to_string(),
            seq,
            ts,
            event,
        });
    }

    fn emit_user_prompt_recorded(
        &self,
        session: &ManagedAcpSession,
        engine: &str,
        prompt_id: String,
        display_text: String,
        source: Option<AcpDispatchSource>,
        attachments: Vec<AcpPromptAttachment>,
    ) {
        let ts = EventBus::now_ms();
        self.acp_state.append_user_prompt_with_attachments(
            &session.session_id,
            &display_text,
            Some(&prompt_id),
            source.clone(),
            attachments.clone(),
            ts,
        );
        session.record_timeline_item(AcpTimelineItem::User {
            id: prompt_id.clone(),
            text: display_text.clone(),
            attachments: attachments.clone(),
            ts,
        });
        self.emit_event_recorded(
            session,
            engine,
            AcpEvent::UserPrompt {
                prompt_id: Some(prompt_id),
                text: display_text,
                source,
                source_label: None,
                attachments,
            },
        );
    }

    fn emit_event(&self, session_id: &str, engine: &str, event: AcpEvent) {
        let seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
        let ts = EventBus::now_ms();
        let _ = self.events_tx.send(AcpSessionEvent {
            session_id: session_id.to_string(),
            engine: engine.to_string(),
            seq,
            ts,
            event,
        });
    }

    pub(super) fn publish_dispatch_bus_event(
        &self,
        canvas_id: &str,
        target_session_id: &str,
        action: &str,
        source_session_id: Option<&str>,
    ) {
        let clean_source = source_session_id.map(str::trim).filter(|s| !s.is_empty());
        let bus_source = clean_source
            .map(|sid| format!("acp:{sid}"))
            .unwrap_or_else(|| format!("mcp:{action}"));
        self.bus.publish_hub(
            HubEvent::AcpDispatched(HubAcpDispatchedPayload {
                action: action.to_string(),
                source_session_id: clean_source.map(ToString::to_string),
                target_session_id: target_session_id.to_string(),
                canvas_id: canvas_id.to_string(),
            }),
            bus_source,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn sync_status(
        store: &StateStore,
        acp_state: &AcpLiveStore,
        bus: &EventBus,
        events_tx: &broadcast::Sender<AcpSessionEvent>,
        event_seq: &AtomicU64,
        session: &ManagedAcpSession,
        status: AcpSessionStatus,
        error_message: Option<String>,
        emit_status_event: bool,
    ) {
        if session.destroyed.load(Ordering::SeqCst) {
            return;
        }
        let prev = session.current_status();
        let prev_err = session.current_error();
        session.set_status_state(status, error_message.clone());

        let now_ms = EventBus::now_ms();
        let (engine, title, cwd) = session.snapshot_meta();
        let _ = store.update_acp_session_status(
            &session.session_id,
            status,
            error_message.as_deref(),
            now_ms,
        );
        acp_state.update_status(
            &session.session_id,
            status,
            error_message.as_deref(),
            now_ms,
        );

        if prev != status || prev_err != error_message {
            let fallback_title = derive_default_acp_title(&engine, &cwd);
            let cwd_name = extract_cwd_basename(&cwd);
            bus.publish_acp_session_status(
                &session.session_id,
                &engine,
                &cwd,
                &cwd_name,
                &title,
                &fallback_title,
                status,
                error_message.as_deref(),
            );
            let was_active = matches!(prev, AcpSessionStatus::Running | AcpSessionStatus::Waiting);
            if was_active && matches!(status, AcpSessionStatus::Done | AcpSessionStatus::Error) {
                session.cancel_all_permission_alerts();
                if let Some(elapsed_sec) = session.take_turn_elapsed_sec() {
                    let settings = bus.notifications().get_settings().unwrap_or_default();
                    if settings.away_long_task_enabled
                        && elapsed_sec >= settings.away_long_task_threshold_sec
                    {
                        let clean_title = if title.trim().is_empty() {
                            fallback_title.clone()
                        } else {
                            title.trim().chars().take(48).collect()
                        };
                        bus.publish(
                            hub_contracts::webhooks::AWAY_LONG_TASK_FINISHED_TOPIC,
                            serde_json::json!({
                                "eventType": "long_task_finished",
                                "sessionId": session.session_id,
                                "engine": engine,
                                "title": clean_title,
                                "status": status.as_str(),
                                "durationSec": elapsed_sec,
                                "hasError": status == AcpSessionStatus::Error,
                                "finishedAt": now_ms,
                            }),
                            format!("acp:{}", session.session_id),
                        );
                    }
                }
            } else if status == AcpSessionStatus::Idle {
                session.cancel_all_permission_alerts();
                let _ = session.take_turn_elapsed_sec();
            }
            if emit_status_event {
                let seq = event_seq.fetch_add(1, Ordering::Relaxed);
                let _ = events_tx.send(AcpSessionEvent {
                    session_id: session.session_id.clone(),
                    engine,
                    seq,
                    ts: now_ms,
                    event: AcpEvent::StatusChanged {
                        status,
                        message: error_message,
                    },
                });
            }
        }
    }

    fn build_live_meta(
        &self,
        session: &ManagedAcpSession,
        connected: bool,
        canvas_override: Option<&str>,
    ) -> AcpLiveSessionMeta {
        let session_id = &session.session_id;
        let (engine, title, cwd) = session.snapshot_meta();
        let status = session.current_status();
        let last_error = session.current_error();
        let now_ms = EventBus::now_ms();
        let stored = self
            .store
            .get_acp_session_with_timeline_limit(session_id, 0)
            .ok()
            .flatten();
        let existing = self.acp_state.get_live_session(session_id);
        let active_canvas = self
            .store
            .load_desktop_settings()
            .map(|s| s.active_canvas_id)
            .unwrap_or_else(|_| "default".to_string());
        let is_drawer = session_id == ACP_DRAWER_SESSION_ID;
        let canvas_id = canvas_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| stored.as_ref().map(|r| r.canvas_id.clone()))
            .or_else(|| existing.as_ref().map(|m| m.canvas_id.clone()))
            .or_else(|| {
                let cid = session.snapshot_canvas_id();
                (!cid.trim().is_empty()).then_some(cid)
            })
            .unwrap_or(active_canvas);
        AcpLiveSessionMeta {
            session_id: session_id.to_string(),
            canvas_id,
            title,
            engine,
            model: stored
                .as_ref()
                .and_then(|r| r.model.clone().or_else(|| r.model_id.clone()))
                .or_else(|| session.current_model_state().0)
                .or_else(|| existing.as_ref().and_then(|m| m.model.clone())),
            permission_mode: stored
                .as_ref()
                .map(|r| r.permission_mode)
                .unwrap_or_else(|| session.current_permission_mode()),
            auto_deliver_artifacts: stored
                .as_ref()
                .map(|r| r.auto_deliver_artifacts)
                .unwrap_or_else(|| session.current_auto_deliver_artifacts()),
            observer_paused: stored
                .as_ref()
                .map(|r| r.observer_paused)
                .unwrap_or_else(|| session.current_observer_paused()),
            cwd,
            remote_session_id: stored
                .as_ref()
                .and_then(|r| r.remote_session_id.clone())
                .or_else(|| session.current_remote_session_id())
                .or_else(|| existing.as_ref().and_then(|m| m.remote_session_id.clone())),
            status,
            last_error,
            archived: stored
                .as_ref()
                .is_some_and(|r| r.archived || r.archived_at.is_some()),
            visible: stored.as_ref().is_none_or(|r| r.visible),
            connected,
            is_drawer,
            created_at: stored
                .as_ref()
                .map(|r| r.created_at)
                .or_else(|| existing.as_ref().map(|m| m.created_at))
                .unwrap_or(now_ms),
            updated_at: stored
                .as_ref()
                .map(|r| r.updated_at)
                .or_else(|| existing.as_ref().map(|m| m.updated_at))
                .unwrap_or(now_ms),
        }
    }

    pub async fn register_session(&self, spec: AcpSessionSpec) -> AcpSessionStatusInfo {
        self.register_session_in_canvas(spec, None).await
    }

    pub async fn register_session_in_canvas(
        &self,
        mut spec: AcpSessionSpec,
        canvas_id: Option<&str>,
    ) -> AcpSessionStatusInfo {
        if let Some(cid) = canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            spec.canvas_id = cid.to_string();
        }
        let mut guard = self.sessions.lock().await;
        let session = if let Some(existing) = guard.get(&spec.session_id) {
            existing.update_config(&spec);
            existing.clone()
        } else {
            let created = Arc::new(ManagedAcpSession::new(spec));
            guard.insert(created.session_id.clone(), created.clone());
            created
        };
        drop(guard);

        let connected = session.is_connected().await;
        let meta = self.build_live_meta(&session, connected, canvas_id);
        self.acp_state.register_session(meta);
        session.to_status_info(connected, &self.mcp_url)
    }

    pub async fn set_session_canvas(&self, session_id: &str, canvas_id: &str) {
        let clean = canvas_id.trim();
        if clean.is_empty() {
            return;
        }
        let now = EventBus::now_ms();
        self.acp_state.set_canvas_id(session_id, clean, now);
        let Some(sess) = self.sessions.lock().await.get(session_id).cloned() else {
            return;
        };
        if let Ok(mut g) = sess.canvas_id.lock() {
            *g = clean.to_string();
        }
        let connected = sess.is_connected().await;
        let meta = self.build_live_meta(&sess, connected, Some(clean));
        self.acp_state.register_session(meta);
    }

    pub fn sync_drawer_canvas_id_sync(&self, canvas_id: &str) {
        let clean = canvas_id.trim();
        if clean.is_empty() {
            return;
        }
        let now = EventBus::now_ms();
        self.acp_state
            .set_canvas_id(ACP_DRAWER_SESSION_ID, clean, now);
        if let Ok(guard) = self.sessions.try_lock() {
            if let Some(sess) = guard.get(ACP_DRAWER_SESSION_ID) {
                if let Ok(mut g) = sess.canvas_id.lock() {
                    *g = clean.to_string();
                }
            }
        }
    }

    pub async fn hydrate_from_store(&self) {
        let Ok(records) = self.store.list_acp_sessions(None) else {
            return;
        };
        let active_canvas = self
            .store
            .load_desktop_settings()
            .ok()
            .map(|s| s.active_canvas_id)
            .filter(|s| !s.trim().is_empty());
        let mut candidates: Vec<AcpAutoResumeCandidate> = Vec::new();
        for mut rec in records {
            let is_drawer = rec.session_id == ACP_DRAWER_SESSION_ID;
            let pre_restart_status = rec.status;
            let pre_restart_updated_at = rec.updated_at;
            if is_drawer {
                if let Some(ref active_cid) = active_canvas {
                    if rec.canvas_id != *active_cid {
                        let now = EventBus::now_ms();
                        rec.canvas_id = active_cid.clone();
                        let _ =
                            self.store
                                .update_acp_session_canvas(&rec.session_id, active_cid, now);
                    }
                }
                if rec.visible || rec.archived {
                    rec.visible = false;
                    rec.archived = false;
                    rec.archived_at = None;
                    let _ = self.store.upsert_acp_session(&rec);
                }
            }
            if !is_drawer
                && pre_restart_status == AcpSessionStatus::Running
                && rec.visible
                && !rec.archived
                && rec.archived_at.is_none()
            {
                candidates.push(AcpAutoResumeCandidate {
                    session_id: rec.session_id.clone(),
                    canvas_id: rec.canvas_id.clone(),
                    updated_at: pre_restart_updated_at,
                });
            }
            if matches!(
                rec.status,
                AcpSessionStatus::Running | AcpSessionStatus::Waiting
            ) {
                rec.status = AcpSessionStatus::Idle;
                let _ = self.store.update_acp_session_status(
                    &rec.session_id,
                    AcpSessionStatus::Idle,
                    rec.last_error.as_deref(),
                    EventBus::now_ms(),
                );
            }
            let live_meta = AcpLiveSessionMeta {
                session_id: rec.session_id.clone(),
                canvas_id: rec.canvas_id.clone(),
                title: rec.title.clone(),
                engine: rec.engine.clone(),
                model: rec.model.clone().or_else(|| rec.model_id.clone()),
                permission_mode: rec.permission_mode,
                auto_deliver_artifacts: rec.auto_deliver_artifacts,
                observer_paused: rec.observer_paused,
                cwd: rec.cwd.clone(),
                remote_session_id: rec.remote_session_id.clone(),
                status: rec.status,
                last_error: rec.last_error.clone(),
                archived: rec.archived || rec.archived_at.is_some(),
                visible: rec.visible,
                connected: false,
                is_drawer,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            };
            self.acp_state.register_session(live_meta);

            if (!rec.visible && !is_drawer) || rec.archived || rec.archived_at.is_some() {
                continue;
            }
            let sid = rec.session_id.clone();
            let session = Arc::new(ManagedAcpSession::from_record(rec));
            self.sessions.lock().await.insert(sid, session);
        }
        *self.pending_auto_resumes.lock().await = candidates;
    }

    async fn get_or_load_session(
        &self,
        session_id: &str,
    ) -> Result<Arc<ManagedAcpSession>, AcpError> {
        if let Some(sess) = self.sessions.lock().await.get(session_id).cloned() {
            return Ok(sess);
        }
        if let Ok(Some(rec)) = self.store.get_acp_session(session_id) {
            let live_meta = AcpLiveSessionMeta {
                session_id: rec.session_id.clone(),
                canvas_id: rec.canvas_id.clone(),
                title: rec.title.clone(),
                engine: rec.engine.clone(),
                model: rec.model.clone().or_else(|| rec.model_id.clone()),
                permission_mode: rec.permission_mode,
                auto_deliver_artifacts: rec.auto_deliver_artifacts,
                observer_paused: rec.observer_paused,
                cwd: rec.cwd.clone(),
                remote_session_id: rec.remote_session_id.clone(),
                status: rec.status,
                last_error: rec.last_error.clone(),
                archived: rec.archived || rec.archived_at.is_some(),
                visible: rec.visible,
                connected: false,
                is_drawer: rec.session_id == ACP_DRAWER_SESSION_ID,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            };
            self.acp_state.register_session(live_meta);

            let sess = Arc::new(ManagedAcpSession::from_record(rec));
            let mut guard = self.sessions.lock().await;
            return Ok(guard.entry(session_id.to_string()).or_insert(sess).clone());
        }
        Err(AcpError::SessionNotFound(session_id.to_string()))
    }

    fn resolve_session_command(
        &self,
        session: &ManagedAcpSession,
        engine: &str,
    ) -> Result<(String, Vec<String>), AcpError> {
        let cmd_opt = session.command.lock().ok().and_then(|g| g.clone());
        let args_val = session.args.lock().map(|g| g.clone()).unwrap_or_default();
        if cmd_opt
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
        {
            return resolve_agent_command_for_engine(engine, cmd_opt.as_deref(), Some(&args_val));
        }
        let norm_key = normalize_engine_id(engine).unwrap_or(engine.trim());
        if let Ok(overrides) = self.engine_overrides.lock() {
            if let Some((cmd, args)) = overrides
                .get(norm_key)
                .or_else(|| overrides.get(engine.trim()))
            {
                return Ok((cmd.clone(), args.clone()));
            }
        }
        resolve_agent_command_for_engine(engine, None, Some(&args_val))
    }

    pub async fn session_status(&self, session_id: &str) -> Option<AcpSessionStatusInfo> {
        let sess = self.sessions.lock().await.get(session_id).cloned()?;
        let connected = sess.is_connected().await;
        Some(sess.to_status_info(connected, &self.mcp_url))
    }

    pub async fn session_system_prompt(&self, session_id: &str) -> Option<String> {
        let sess = self.sessions.lock().await.get(session_id).cloned()?;
        sess.snapshot_system_prompt()
    }

    /// Record the latest session state delivered natively via MCP `initialize.instructions` so
    /// Turn 1 avoids repeating full guidance/systemPrompt and resumed sessions sync their delta
    /// baselines automatically.
    pub async fn record_mcp_instructions_delivered(
        &self,
        session_id: &str,
        snapshot: McpDeliveredInstructionsSnapshot,
    ) {
        let Some(sess) = self.sessions.lock().await.get(session_id).cloned() else {
            return;
        };
        sess.set_last_sent_canvas_id(Some(snapshot.canvas_id.clone()));
        sess.set_last_sent_auto_deliver_artifacts(Some(snapshot.auto_deliver_artifacts));
        sess.set_last_sent_locale(Some(snapshot.locale));
        sess.set_mcp_delivered_instructions(Some(snapshot));
    }

    /// Return the number of currently alive shared engine host subprocesses.
    pub fn active_host_count(&self) -> usize {
        self.host_pool.active_host_count()
    }

    /// Return the OS PID of the shared engine host backing `session_id`, if connected.
    pub async fn session_host_pid(&self, session_id: &str) -> Option<u32> {
        let sess = self.sessions.lock().await.get(session_id).cloned()?;
        let guard = sess.client.lock().await;
        guard
            .as_ref()
            .filter(|h| h.client.is_alive())
            .and_then(|h| h.client.host().pid())
    }
}
