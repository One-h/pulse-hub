use super::attachments::remove_managed_session_attachments;
use super::live_state::AcpLiveSessionMeta;
use super::pool::AcpSessionPool;
use super::protocol::{infer_acp_engine, resolve_agent_command_for_engine};
use super::types::{
    AcpDrawerEnsureParams, AcpError, AcpSessionConfigPatch, AcpSessionSpec, AcpSessionStatusInfo,
    AcpSpawnParams, ACP_DRAWER_SESSION_ID,
};
use crate::artifact::ArtifactService;
use core_bus::{
    expand_tilde_path, normalize_engine_id, redact_sensitive_string, sanitize_context_value,
    BusError, EventBus,
};
use hub_app::AppPaths;
use hub_contracts::acp::{
    acp_permission_mode_is_interactive, derive_default_acp_title, is_acp_observer_session_id,
    strip_injected_acp_prompt_context, summarize_acp_preview, AcpDispatchSource, AcpListResult,
    AcpMcpSessionSummary, AcpPendingPermissionInfo, AcpPermissionDecision, AcpPermissionMode,
    AcpPermissionOption, AcpPromptAttachment, AcpReadResult, AcpReadTimelineMessage,
    AcpSessionCardRecord, AcpSessionStatus, AcpThoughtLevelSetResult, AcpTimelineEntry,
    AcpTimelineItem, AcpTimelineMessageKind, AcpTimelinePage, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::artifact::{AffectedArtifactsSummary, CascadeArtifactsPolicy};
use hub_contracts::canvas::{CanvasInfo, CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::ipc::{
    AcpAutoResumeNotice, AcpCancelOutcome, AcpEngineCapabilitiesProbe, AcpModelSetResult,
    AcpObserverSessionStatusSnapshot, AcpSendOutcome, AcpSessionTimelineSnapshot, AcpSpawnOutcome,
};
use hub_store::StateStore;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum AcpSessionError {
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("empty engine")]
    EmptyEngine,
    #[error("invalid working directory '{0}'")]
    InvalidCwd(String),
    #[error("unknown sessionId '{0}'")]
    SessionNotFound(String),
    #[error("unknown canvasId '{0}'")]
    CanvasNotFound(String),
    #[error("confirmation required: {0}")]
    ConfirmationRequired(String),
    #[error("cannot {action} active ACP session '{session_id}' while status is '{status}'; call acp_cancel first or pass force: true")]
    ActiveSessionRequiresForce {
        action: &'static str,
        session_id: String,
        status: &'static str,
    },
    #[error("CONCURRENCY_LIMIT_REACHED: active running ACP sessions ({running}) reached maxConcurrentAcpSessions limit ({limit})")]
    ConcurrencyLimitReached { running: usize, limit: usize },
    #[error("bus error: {0}")]
    Bus(#[from] BusError),
    #[error("store error: {0}")]
    Store(#[from] hub_store::StoreError),
    #[error("acp error: {0}")]
    Acp(AcpError),
    #[error("validation error: {0}")]
    Validation(#[from] widget_pkg::WidgetPkgError),
}

impl From<hub_contracts::ContractError> for AcpSessionError {
    fn from(err: hub_contracts::ContractError) -> Self {
        Self::Validation(err.into())
    }
}

impl From<AcpError> for AcpSessionError {
    fn from(err: AcpError) -> Self {
        match err {
            AcpError::ConcurrencyLimitReached { running, limit } => {
                Self::ConcurrencyLimitReached { running, limit }
            }
            AcpError::InvalidCwd(cwd) => Self::InvalidCwd(cwd),
            AcpError::SessionNotFound(sid) => Self::SessionNotFound(sid),
            AcpError::InvalidParams(msg) => Self::InvalidParams(msg),
            other => Self::Acp(other),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MergedAcpSession {
    pub record: AcpSessionCardRecord,
    pub connected: bool,
    pub is_drawer: bool,
}

#[derive(Debug, Clone)]
pub struct AcpCreateSessionParams {
    pub session_id: Option<String>,
    pub canvas_id: Option<String>,
    pub title: Option<String>,
    pub engine: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: String,
    pub system_prompt: Option<String>,
    pub model_id: Option<String>,
    pub thought_level: Option<String>,
    pub permission_mode: Option<AcpPermissionMode>,
    pub auto_deliver_artifacts: Option<bool>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<u32>,
    pub h: Option<u32>,
    pub z_index: Option<i32>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Default)]
pub struct AcpListForMcpParams {
    pub canvas_id: Option<String>,
    pub include_archived: bool,
    pub exclude_session_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AcpReadForMcpParams {
    pub session_id: String,
    pub limit: usize,
    pub before_seq: Option<u64>,
    pub include_tool_calls: bool,
}

#[derive(Debug, Clone)]
pub struct AcpArchiveSessionParams {
    pub session_id: String,
    pub timeline: Option<Vec<AcpTimelineItem>>,
    pub cascade_artifacts: CascadeArtifactsPolicy,
    pub force: bool,
    pub origin: String,
}

#[derive(Debug, Clone)]
pub struct AcpArchiveOutcome {
    pub record: AcpSessionCardRecord,
    pub already_archived: bool,
    pub affected_artifacts: AffectedArtifactsSummary,
}

#[derive(Debug, Clone)]
pub struct AcpDeleteSessionParams {
    pub session_id: String,
    pub confirmed: bool,
    pub force: bool,
    pub cascade_artifacts: CascadeArtifactsPolicy,
    pub origin: String,
}

#[derive(Debug, Clone)]
pub struct AcpDeleteOutcome {
    pub session_id: String,
    pub deleted: bool,
    pub affected_artifacts: AffectedArtifactsSummary,
}

#[derive(Debug, Clone)]
pub struct AcpRestoreSessionParams {
    pub session_id: String,
    pub fallback_canvas_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AcpUpdateSessionLayoutParams {
    pub session_id: String,
    pub canvas_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub visible: Option<bool>,
    pub z_index: Option<i32>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct AcpConnectSessionParams {
    pub session_id: Option<String>,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub permission_mode: Option<AcpPermissionMode>,
    pub fallback_cwd: String,
}

#[derive(Debug, Clone)]
pub struct AcpSessionStatusSnapshot {
    pub connected: bool,
    pub command: Option<String>,
    pub session_id: Option<String>,
    pub mcp_url: String,
    pub permission_mode: AcpPermissionMode,
}

/// Application service orchestrating ACP session lifecycle, persistence,
/// state merging, artifact cascades, and bus event broadcasting.
#[derive(Clone)]
pub struct AcpSessionService {
    store: StateStore,
    bus: EventBus,
    acp_pool: Arc<AcpSessionPool>,
    artifact_service: Arc<ArtifactService>,
    acp_attachments_dir: Option<PathBuf>,
    widgets_dir: Option<PathBuf>,
}

impl AcpSessionService {
    pub fn new(store: StateStore, bus: EventBus, acp_pool: Arc<AcpSessionPool>) -> Self {
        let artifact_service = Arc::new(ArtifactService::new(
            store.clone(),
            bus.clone(),
            AppPaths::from_data_dir(std::env::temp_dir()),
        ));
        Self {
            store,
            bus,
            acp_pool,
            artifact_service,
            acp_attachments_dir: None,
            widgets_dir: None,
        }
    }

    pub fn with_artifact_service(mut self, artifact_service: Arc<ArtifactService>) -> Self {
        self.artifact_service = artifact_service;
        self
    }

    pub fn with_acp_attachments_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.acp_attachments_dir = Some(dir.into());
        self
    }

    pub fn with_widgets_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.widgets_dir = Some(dir.into());
        self
    }

    pub fn store(&self) -> &StateStore {
        &self.store
    }

    pub fn bus(&self) -> &EventBus {
        &self.bus
    }

    pub fn acp_pool(&self) -> &Arc<AcpSessionPool> {
        &self.acp_pool
    }

    pub fn effective_attachments_dir(&self) -> Option<&Path> {
        self.acp_attachments_dir
            .as_deref()
            .or_else(|| self.acp_pool.acp_attachments_dir())
    }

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
                    AcpSessionCardRecord {
                        session_id: live_meta.session_id.clone(),
                        canvas_id: live_meta.canvas_id.clone(),
                        title: live_meta.title.clone(),
                        engine: live_meta.engine.clone(),
                        command: None,
                        args: Vec::new(),
                        cwd: live_meta.cwd.clone(),
                        remote_session_id: live_meta.remote_session_id.clone(),
                        model: live_meta.model.clone(),
                        system_prompt: None,
                        parent_session_id: None,
                        archived: live_meta.archived,
                        x: 0.0,
                        y: 0.0,
                        w: DEFAULT_ACP_CARD_WIDTH,
                        h: DEFAULT_ACP_CARD_HEIGHT,
                        visible: live_meta.visible,
                        z_index: 0,
                        pinned: false,
                        status: live_meta.status,
                        last_error: live_meta.last_error.clone(),
                        model_id: live_meta.model.clone(),
                        available_models: Vec::new(),
                        model_switch_supported: true,
                        thought_level: None,
                        available_thought_levels: Vec::new(),
                        thought_level_switch_supported: false,
                        permission_mode: live_meta.permission_mode,
                        auto_deliver_artifacts: live_meta.auto_deliver_artifacts,
                        observer_paused: live_meta.observer_paused,
                        prompt_capabilities: None,
                        timeline: Vec::new(),
                        total_timeline_count: None,
                        has_more_history: None,
                        oldest_timeline_seq: None,
                        archived_at: None,
                        created_at: live_meta.created_at,
                        updated_at: live_meta.updated_at,
                    }
                } else if let Some(ref pool_info) = pool {
                    is_drawer = pool_info.session_id == ACP_DRAWER_SESSION_ID;
                    connected = pool_info.connected;
                    let now = EventBus::now_ms();
                    AcpSessionCardRecord {
                        session_id: pool_info.session_id.clone(),
                        canvas_id: DEFAULT_CANVAS_ID.to_string(),
                        title: pool_info.title.clone(),
                        engine: pool_info.engine.clone(),
                        command: None,
                        args: Vec::new(),
                        cwd: pool_info.cwd.clone(),
                        remote_session_id: pool_info.remote_session_id.clone(),
                        model: pool_info.model_id.clone(),
                        system_prompt: None,
                        parent_session_id: None,
                        archived: false,
                        x: 0.0,
                        y: 0.0,
                        w: DEFAULT_ACP_CARD_WIDTH,
                        h: DEFAULT_ACP_CARD_HEIGHT,
                        visible: !is_drawer,
                        z_index: 0,
                        pinned: false,
                        status: pool_info.status,
                        last_error: pool_info.last_error.clone(),
                        model_id: pool_info.model_id.clone(),
                        available_models: pool_info.available_models.clone(),
                        model_switch_supported: pool_info.model_switch_supported.unwrap_or(true),
                        thought_level: pool_info.thought_level.clone(),
                        available_thought_levels: pool_info.available_thought_levels.clone(),
                        thought_level_switch_supported: pool_info
                            .thought_level_switch_supported
                            .unwrap_or(false),
                        permission_mode: pool_info.permission_mode,
                        auto_deliver_artifacts: pool_info.auto_deliver_artifacts,
                        observer_paused: pool_info.observer_paused,
                        prompt_capabilities: pool_info.prompt_capabilities.clone(),
                        timeline: Vec::new(),
                        total_timeline_count: None,
                        has_more_history: None,
                        oldest_timeline_seq: None,
                        archived_at: None,
                        created_at: now,
                        updated_at: now,
                    }
                } else {
                    return None;
                }
            }
        };

        if let Some(live_meta) = live {
            if !live_meta.canvas_id.trim().is_empty() {
                rec.canvas_id = live_meta.canvas_id;
            }
            if !live_meta.title.trim().is_empty() {
                rec.title = live_meta.title;
            }
            if !live_meta.engine.trim().is_empty() {
                rec.engine = live_meta.engine;
            }
            if !live_meta.cwd.trim().is_empty() {
                rec.cwd = live_meta.cwd;
            }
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
            connected = live_meta.connected;
            is_drawer = live_meta.is_drawer;
        }

        if let Some(pool_info) = pool {
            rec.status = pool_info.status;
            rec.last_error = pool_info.last_error;
            if !pool_info.title.trim().is_empty() {
                rec.title = pool_info.title;
            }
            if !pool_info.engine.trim().is_empty() {
                rec.engine = pool_info.engine;
            }
            if !pool_info.cwd.trim().is_empty() {
                rec.cwd = pool_info.cwd;
            }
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
            connected = pool_info.connected;
        }

        Some(MergedAcpSession {
            record: rec,
            connected,
            is_drawer,
        })
    }

    pub async fn merge_record(&self, rec: AcpSessionCardRecord) -> AcpSessionCardRecord {
        let live_meta = self.acp_pool.acp_state().get_live_session(&rec.session_id);
        let pool_info = self.acp_pool.session_status(&rec.session_id).await;
        Self::merge_session_state(Some(rec), live_meta, pool_info)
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
        let live = self.acp_pool.acp_state().get_live_session(session_id);
        let pool = self.acp_pool.session_status(session_id).await;
        Ok(Self::merge_session_state(stored, live, pool))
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

    pub fn update_layout_item(&self, item: &CanvasLayoutItem) -> Result<bool, AcpSessionError> {
        Ok(self
            .store
            .update_acp_session_layout(item, EventBus::now_ms())?)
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

    pub async fn ensure_drawer(
        &self,
        args: AcpDrawerEnsureParams,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSessionCardRecord, AcpSessionError> {
        let settings = self.store.load_desktop_settings().unwrap_or_default();
        let cwd = args
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(expand_tilde_path)
            .or_else(|| {
                settings
                    .default_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(expand_tilde_path)
            })
            .or_else(|| {
                fallback_cwd
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| ".".to_string());
        let canvas_id = args
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| settings.active_canvas_id.clone());
        let rec = self
            .acp_pool
            .ensure_drawer_session(AcpDrawerEnsureParams {
                canvas_id: Some(canvas_id),
                engine: args.engine,
                title: args.title,
                cwd: Some(cwd),
                permission_mode: args.permission_mode,
                model_id: args.model_id,
                system_prompt: args.system_prompt,
                auto_deliver_artifacts: args.auto_deliver_artifacts,
            })
            .await?;
        Ok(self.merge_record(rec).await)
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

    pub async fn create(
        &self,
        params: AcpCreateSessionParams,
    ) -> Result<AcpSessionCardRecord, AcpSessionError> {
        let cwd = expand_tilde_path(&params.cwd);
        if cwd.is_empty() || !Path::new(&cwd).is_dir() {
            return Err(AcpSessionError::InvalidCwd(cwd));
        }

        let engine = normalize_engine_id(&params.engine)
            .map(ToString::to_string)
            .unwrap_or_else(|| params.engine.trim().to_string());
        if engine.is_empty() {
            return Err(AcpSessionError::EmptyEngine);
        }

        let canvas_id = params
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_CANVAS_ID)
            .to_string();

        let session_id = params
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("acp-{}", &Uuid::new_v4().simple().to_string()[..8]));
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpSessionError::InvalidParams(
                "acp-drawer is reserved for the built-in sidebar drawer".into(),
            ));
        }

        let title = params
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| derive_default_acp_title(&engine, &cwd));

        let store = &self.store;
        let existing = store
            .list_acp_sessions_with_timeline_limit(Some(&canvas_id), 0)
            .unwrap_or_default();
        let next_z = params.z_index.unwrap_or_else(|| {
            existing
                .iter()
                .filter(|s| {
                    s.session_id != ACP_DRAWER_SESSION_ID
                        && !is_acp_observer_session_id(&s.session_id)
                })
                .map(|s| s.z_index)
                .max()
                .unwrap_or(0)
                + 1
        });
        let now = EventBus::now_ms();
        let settings = store.load_desktop_settings().unwrap_or_default();
        let perm_mode = params.permission_mode.unwrap_or_else(|| {
            settings
                .default_acp_permission_mode
                .to_acp_permission_mode()
        });
        let auto_deliver_artifacts = params
            .auto_deliver_artifacts
            .unwrap_or(settings.auto_deliver_canvas_artifacts);
        let initial_model = params
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let initial_thought_level = params
            .thought_level
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let system_prompt = params
            .system_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let record = AcpSessionCardRecord {
            session_id: session_id.clone(),
            canvas_id: canvas_id.clone(),
            title: title.clone(),
            engine: engine.clone(),
            command: params.command.clone().filter(|s| !s.trim().is_empty()),
            args: params.args.clone(),
            cwd: cwd.clone(),
            remote_session_id: None,
            model: initial_model.clone(),
            system_prompt: system_prompt.clone(),
            parent_session_id: None,
            archived: false,
            x: params.x.unwrap_or(60.0),
            y: params.y.unwrap_or(80.0),
            w: params.w.unwrap_or(DEFAULT_ACP_CARD_WIDTH).max(220),
            h: params.h.unwrap_or(DEFAULT_ACP_CARD_HEIGHT).max(140),
            visible: true,
            z_index: next_z,
            pinned: params.pinned.unwrap_or(false),
            status: AcpSessionStatus::Idle,
            last_error: None,
            model_id: initial_model,
            available_models: Vec::new(),
            model_switch_supported: true,
            thought_level: initial_thought_level,
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: false,
            permission_mode: perm_mode,
            auto_deliver_artifacts,
            observer_paused: false,
            prompt_capabilities: None,
            timeline: Vec::new(),
            total_timeline_count: Some(0),
            has_more_history: Some(false),
            oldest_timeline_seq: None,
            archived_at: None,
            created_at: now,
            updated_at: now,
        };

        record.validate()?;
        store.upsert_acp_session(&record)?;
        let _ = store.record_acp_recent_cwd(&cwd, now);

        self.acp_pool
            .register_session_in_canvas(
                AcpSessionSpec {
                    session_id,
                    canvas_id: canvas_id.clone(),
                    engine,
                    title,
                    command: record.command.clone(),
                    args: record.args.clone(),
                    cwd,
                    system_prompt,
                    interactive_permissions: acp_permission_mode_is_interactive(perm_mode),
                    permission_mode: perm_mode,
                    auto_deliver_artifacts,
                    model_id: record.model_id.clone(),
                    thought_level: record.thought_level.clone(),
                    ..AcpSessionSpec::default()
                },
                Some(&canvas_id),
            )
            .await;

        Ok(record)
    }

    pub async fn spawn(
        &self,
        mut params: AcpSpawnParams,
    ) -> Result<AcpSpawnOutcome, AcpSessionError> {
        if params.permission_mode.is_none() {
            let settings = self.store.load_desktop_settings()?;
            params.permission_mode = Some(
                settings
                    .default_acp_permission_mode
                    .to_acp_permission_mode(),
            );
        }
        if params.parent_label.is_none() {
            if let Some(pid) = params.parent_session_id.as_deref() {
                params.parent_label = self
                    .store
                    .get_acp_session_with_timeline_limit(pid, 0)?
                    .map(|rec| rec.title)
                    .or_else(|| {
                        self.acp_pool
                            .acp_state()
                            .get_live_session(pid)
                            .map(|m| m.title)
                    });
            }
        }
        Ok(self.acp_pool.spawn_session_card(params).await?)
    }

    pub fn resolve_dispatch_source(
        &self,
        raw_source: Option<&Value>,
        default_kind: &str,
    ) -> Result<AcpDispatchSource, AcpSessionError> {
        let store = &self.store;
        match raw_source {
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: None,
                        label: None,
                    });
                }
                let stripped = trimmed.strip_prefix("session:").map(str::trim);
                let candidate = stripped.unwrap_or(trimmed);
                if let Some(rec) = store.get_acp_session_with_timeline_limit(candidate, 0)? {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(rec.session_id),
                        label: Some(rec.title),
                    });
                }
                if stripped.is_some() || candidate.starts_with("acp-") {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(candidate.to_string()),
                        label: None,
                    });
                }
                Ok(AcpDispatchSource {
                    kind: default_kind.to_string(),
                    session_id: None,
                    label: Some(trimmed.to_string()),
                })
            }
            Some(Value::Object(map)) => {
                let kind = map
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_kind)
                    .to_string();
                let session_id = map
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let explicit_label = map
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let label = match (explicit_label, session_id.as_deref()) {
                    (Some(lbl), _) => Some(lbl),
                    (None, Some(sid)) => store
                        .get_acp_session_with_timeline_limit(sid, 0)?
                        .map(|rec| rec.title),
                    (None, None) => None,
                };
                Ok(AcpDispatchSource {
                    kind,
                    session_id,
                    label,
                })
            }
            _ => Ok(AcpDispatchSource {
                kind: default_kind.to_string(),
                session_id: None,
                label: None,
            }),
        }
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

    pub async fn archive(
        &self,
        params: AcpArchiveSessionParams,
    ) -> Result<AcpArchiveOutcome, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams("missing 'sessionId'".into()));
        }
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpSessionError::InvalidParams(
                "acp-drawer cannot be archived".into(),
            ));
        }
        if params.cascade_artifacts == CascadeArtifactsPolicy::Delete {
            return Err(AcpSessionError::InvalidParams(
                "cascadeArtifacts 'delete' is not supported when archiving a session".into(),
            ));
        }

        let store = &self.store;
        let Some(stored) = store.get_acp_session_with_timeline_limit(session_id, 0)? else {
            return Err(AcpSessionError::SessionNotFound(session_id.to_string()));
        };

        if stored.archived || stored.archived_at.is_some() {
            let _ = self
                .artifact_service
                .disable_feedback_rules_for_target_session(&stored.session_id, &params.origin)?;
            let affected_artifacts = self.artifact_service.apply_session_artifact_cascade(
                &stored.session_id,
                params.cascade_artifacts,
                &params.origin,
            )?;
            return Ok(AcpArchiveOutcome {
                record: stored,
                already_archived: true,
                affected_artifacts,
            });
        }

        let pool_status = self
            .acp_pool
            .session_status(session_id)
            .await
            .map(|info| info.status);
        let live_status = self
            .acp_pool
            .acp_state()
            .get_live_session(session_id)
            .map(|meta| meta.status);
        let effective_status = pool_status.or(live_status).unwrap_or(stored.status);

        if matches!(
            effective_status,
            AcpSessionStatus::Running | AcpSessionStatus::Waiting
        ) && !params.force
        {
            let status_label = match effective_status {
                AcpSessionStatus::Running => "running",
                AcpSessionStatus::Waiting => "waiting",
                _ => "active",
            };
            return Err(AcpSessionError::ActiveSessionRequiresForce {
                action: "archive",
                session_id: session_id.to_string(),
                status: status_label,
            });
        }

        let archived = self
            .acp_pool
            .archive_session(session_id, params.timeline)
            .await?
            .ok_or_else(|| AcpSessionError::SessionNotFound(session_id.to_string()))?;

        let _ = self
            .artifact_service
            .disable_feedback_rules_for_target_session(&archived.session_id, &params.origin)?;

        let affected_artifacts = self.artifact_service.apply_session_artifact_cascade(
            &archived.session_id,
            params.cascade_artifacts,
            &params.origin,
        )?;

        self.bus.publish(
            "hub.acp.updated",
            json!({
                "action": "archived",
                "sessionId": archived.session_id,
                "canvasId": archived.canvas_id,
                "affectedArtifacts": affected_artifacts,
            }),
            params.origin.clone(),
        );

        tracing::info!(
            session_id = %archived.session_id,
            canvas_id = %archived.canvas_id,
            force = params.force,
            cascade_artifacts = %params.cascade_artifacts.as_str(),
            affected_artifact_count = affected_artifacts.count,
            origin = %params.origin,
            "archived ACP session"
        );

        Ok(AcpArchiveOutcome {
            record: archived,
            already_archived: false,
            affected_artifacts,
        })
    }

    pub async fn restore(
        &self,
        params: AcpRestoreSessionParams,
    ) -> Result<Option<AcpSessionCardRecord>, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams("missing 'sessionId'".into()));
        }
        Ok(self
            .acp_pool
            .restore_session(session_id, params.fallback_canvas_id.as_deref())
            .await?)
    }

    pub async fn delete(
        &self,
        params: AcpDeleteSessionParams,
    ) -> Result<AcpDeleteOutcome, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams("missing 'sessionId'".into()));
        }
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpSessionError::InvalidParams(
                "acp-drawer cannot be deleted".into(),
            ));
        }
        if !params.confirmed {
            return Err(AcpSessionError::ConfirmationRequired(format!(
                "acp_delete('{session_id}') requires explicit confirmed: true"
            )));
        }

        let store = &self.store;
        let stored = store.get_acp_session_with_timeline_limit(session_id, 0)?;
        let live = self.acp_pool.acp_state().get_live_session(session_id);
        let pool_status = self
            .acp_pool
            .session_status(session_id)
            .await
            .map(|info| info.status);

        if stored.is_none() && live.is_none() && pool_status.is_none() {
            return Ok(AcpDeleteOutcome {
                session_id: session_id.to_string(),
                deleted: false,
                affected_artifacts: AffectedArtifactsSummary {
                    action: params.cascade_artifacts,
                    count: 0,
                    widget_ids: Vec::new(),
                },
            });
        }

        let effective_status = pool_status
            .or_else(|| live.as_ref().map(|meta| meta.status))
            .or_else(|| stored.as_ref().map(|rec| rec.status));
        if matches!(
            effective_status,
            Some(AcpSessionStatus::Running | AcpSessionStatus::Waiting)
        ) && !params.force
        {
            let status_label = match effective_status {
                Some(AcpSessionStatus::Running) => "running",
                Some(AcpSessionStatus::Waiting) => "waiting",
                _ => "active",
            };
            return Err(AcpSessionError::ActiveSessionRequiresForce {
                action: "delete",
                session_id: session_id.to_string(),
                status: status_label,
            });
        }

        let canvas_id = live
            .as_ref()
            .map(|meta| meta.canvas_id.clone())
            .or_else(|| stored.as_ref().map(|rec| rec.canvas_id.clone()))
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());

        let engine_hint = live
            .as_ref()
            .map(|meta| meta.engine.clone())
            .or_else(|| stored.as_ref().map(|rec| rec.engine.clone()));

        let had_live = self.acp_pool.destroy_session(session_id).await?;
        if !had_live {
            if let Some(ref engine) = engine_hint {
                self.bus.remove_in_app_acp_session(engine, session_id);
            }
        }
        let deleted_store = store.delete_acp_session(session_id)?;
        let deleted = deleted_store || had_live || live.is_some();

        let _ = self
            .artifact_service
            .cleanup_feedback_rules_for_target_session(session_id, &params.origin)?;

        let affected_artifacts = if deleted {
            self.artifact_service.apply_session_artifact_cascade(
                session_id,
                params.cascade_artifacts,
                &params.origin,
            )?
        } else {
            AffectedArtifactsSummary {
                action: params.cascade_artifacts,
                count: 0,
                widget_ids: Vec::new(),
            }
        };

        if deleted {
            if params.cascade_artifacts == CascadeArtifactsPolicy::Delete {
                if let Some(ref widgets_dir) = self.widgets_dir {
                    for wid in &affected_artifacts.widget_ids {
                        if !wid.is_empty()
                            && !wid.contains('/')
                            && !wid.contains('\\')
                            && wid != "."
                            && wid != ".."
                        {
                            let dir = widgets_dir.join(wid);
                            if dir.exists() {
                                let _ = std::fs::remove_dir_all(dir);
                            }
                        }
                    }
                }
            }
            if let Some(attachments_dir) = self.effective_attachments_dir() {
                remove_managed_session_attachments(attachments_dir, session_id);
            }
            self.bus.publish(
                "hub.acp.updated",
                json!({
                    "action": "deleted",
                    "sessionId": session_id,
                    "canvasId": canvas_id,
                    "affectedArtifacts": affected_artifacts,
                }),
                params.origin.clone(),
            );
            tracing::info!(
                session_id = %session_id,
                canvas_id = %canvas_id,
                force = params.force,
                cascade_artifacts = %params.cascade_artifacts.as_str(),
                affected_artifact_count = affected_artifacts.count,
                origin = %params.origin,
                "deleted ACP session"
            );
        }

        Ok(AcpDeleteOutcome {
            session_id: session_id.to_string(),
            deleted,
            affected_artifacts,
        })
    }

    pub fn update_layout(
        &self,
        params: AcpUpdateSessionLayoutParams,
    ) -> Result<bool, AcpSessionError> {
        if params.session_id == ACP_DRAWER_SESSION_ID {
            return Ok(false);
        }
        if !params.x.is_finite() || !params.y.is_finite() {
            return Err(AcpSessionError::InvalidParams(
                "ACP session card coordinates must be finite".into(),
            ));
        }
        if params.w == 0 || params.h == 0 {
            return Err(AcpSessionError::InvalidParams(
                "ACP session card dimensions must be > 0".into(),
            ));
        }
        let store = &self.store;
        let clean_canvas_id = params.canvas_id.trim();
        let existing = if clean_canvas_id.is_empty()
            || params.visible.is_none()
            || params.z_index.is_none()
            || params.pinned.is_none()
        {
            store
                .get_acp_session_with_timeline_limit(&params.session_id, 0)
                .ok()
                .flatten()
        } else {
            None
        };
        let resolved_canvas_id = if !clean_canvas_id.is_empty() {
            clean_canvas_id.to_string()
        } else {
            existing
                .as_ref()
                .map(|s| s.canvas_id.clone())
                .filter(|cid| !cid.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string())
        };
        let visible = params
            .visible
            .or_else(|| existing.as_ref().map(|s| s.visible))
            .unwrap_or(true);
        let z_index = params
            .z_index
            .or_else(|| existing.as_ref().map(|s| s.z_index))
            .unwrap_or(1);
        let pinned = params
            .pinned
            .or_else(|| existing.as_ref().map(|s| s.pinned))
            .unwrap_or(false);
        let updated = store.update_acp_session_layout(
            &CanvasLayoutItem {
                canvas_id: resolved_canvas_id.clone(),
                widget_id: params.session_id.clone(),
                x: params.x,
                y: params.y,
                w: params.w,
                h: params.h,
                visible,
                z_index,
                pinned,
            },
            EventBus::now_ms(),
        )?;
        if updated {
            if let Some(mut live_meta) = self
                .acp_pool
                .acp_state()
                .get_live_session(&params.session_id)
            {
                live_meta.canvas_id = resolved_canvas_id;
                live_meta.visible = visible;
                self.acp_pool.acp_state().register_session(live_meta);
            }
        }
        Ok(updated)
    }

    pub async fn update_config(
        &self,
        session_id: &str,
        patch: AcpSessionConfigPatch,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSessionCardRecord, AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(self
            .acp_pool
            .update_session_config(session_id, patch)
            .await?)
    }

    pub async fn set_model(
        &self,
        session_id: &str,
        model_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpModelSetResult, AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(self
            .acp_pool
            .set_session_model(session_id, model_id)
            .await?)
    }

    pub async fn set_thought_level(
        &self,
        session_id: &str,
        thought_level: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpThoughtLevelSetResult, AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(self
            .acp_pool
            .set_session_thought_level(session_id, thought_level)
            .await?)
    }

    pub async fn set_permission_mode(
        &self,
        session_id: &str,
        mode: AcpPermissionMode,
        fallback_cwd: Option<&str>,
    ) -> Result<(), AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        self.acp_pool
            .set_session_permission_mode(session_id, mode)
            .await?;
        Ok(())
    }

    pub async fn sync_timeline(
        &self,
        session_id: &str,
        timeline: Vec<AcpTimelineItem>,
    ) -> Result<(), AcpSessionError> {
        self.acp_pool
            .sync_session_timeline(session_id, timeline)
            .await?;
        Ok(())
    }

    pub async fn reset(
        &self,
        session_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<(), AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        self.acp_pool.reset_session(session_id).await?;
        if let Some(attachments_dir) = self.effective_attachments_dir() {
            remove_managed_session_attachments(attachments_dir, session_id);
        }
        Ok(())
    }

    pub async fn prompt_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
        fallback_cwd: Option<&str>,
    ) -> Result<Value, AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(self
            .acp_pool
            .prompt_session_with_attachments(session_id, text, display_text, attachments)
            .await?)
    }

    pub async fn prompt_with_display(
        &self,
        session_id: Option<&str>,
        text: &str,
        display_text: Option<&str>,
        fallback_cwd: Option<&str>,
    ) -> Result<Value, AcpSessionError> {
        let sid = session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ACP_DRAWER_SESSION_ID);
        if sid == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(self
            .acp_pool
            .prompt_session_with_display(sid, text, display_text)
            .await?)
    }

    pub async fn send_prompt_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
        source: Option<AcpDispatchSource>,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSendOutcome, AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(self
            .acp_pool
            .send_prompt_with_attachments(session_id, text, display_text, attachments, source)
            .await?)
    }

    pub async fn send_prompt(
        &self,
        session_id: &str,
        prompt: &str,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpSessionError> {
        Ok(self
            .acp_pool
            .send_prompt(session_id, prompt, source)
            .await?)
    }

    pub async fn remove_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<bool, AcpSessionError> {
        Ok(self
            .acp_pool
            .remove_queued_prompt(session_id, index)
            .await?)
    }

    pub async fn run_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
        force: bool,
    ) -> Result<Option<AcpSendOutcome>, AcpSessionError> {
        Ok(self
            .acp_pool
            .run_queued_prompt_with_force(session_id, index, force)
            .await?)
    }

    pub async fn get_session_timeline(
        &self,
        session_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSessionTimelineSnapshot, AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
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

    pub async fn cancel(&self, session_id: &str) -> Result<bool, AcpSessionError> {
        Ok(self.acp_pool.cancel_session(session_id).await?)
    }

    pub async fn cancel_with_outcome(
        &self,
        session_id: &str,
    ) -> Result<AcpCancelOutcome, AcpSessionError> {
        Ok(self
            .acp_pool
            .cancel_session_with_outcome(session_id)
            .await?)
    }

    pub async fn respond_permission(
        &self,
        session_id: &str,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), AcpSessionError> {
        self.acp_pool
            .respond_permission(session_id, request_id, decision)
            .await?;
        Ok(())
    }

    pub async fn disconnect(&self, session_id: &str) -> Result<bool, AcpSessionError> {
        Ok(self.acp_pool.disconnect_session(session_id).await?)
    }

    pub async fn shutdown_all_hosts(&self) -> usize {
        self.acp_pool.shutdown_all_hosts().await
    }

    pub async fn status(&self, session_id: Option<&str>) -> AcpSessionStatusSnapshot {
        let sid = session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ACP_DRAWER_SESSION_ID);
        match self.acp_pool.session_status(sid).await {
            Some(info) => AcpSessionStatusSnapshot {
                connected: info.connected,
                command: Some(info.engine),
                session_id: Some(info.session_id),
                mcp_url: info.mcp_url,
                permission_mode: info.permission_mode,
            },
            None => {
                let settings = self.store.load_desktop_settings().unwrap_or_default();
                AcpSessionStatusSnapshot {
                    connected: false,
                    command: None,
                    session_id: None,
                    mcp_url: self.acp_pool.mcp_url().to_string(),
                    permission_mode: settings
                        .default_acp_permission_mode
                        .to_acp_permission_mode(),
                }
            }
        }
    }

    pub async fn connect(
        &self,
        params: AcpConnectSessionParams,
    ) -> Result<AcpSessionStatusSnapshot, AcpSessionError> {
        let sid = params
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ACP_DRAWER_SESSION_ID)
            .to_string();

        let engine = infer_acp_engine(&params.command, &params.args)
            .unwrap_or("custom")
            .to_string();
        let settings = self.store.load_desktop_settings().unwrap_or_default();
        let default_settings_cwd = settings.default_cwd;
        let cwd = params
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(expand_tilde_path)
            .or_else(|| {
                default_settings_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(expand_tilde_path)
            })
            .unwrap_or_else(|| params.fallback_cwd.clone());
        let (cmd, resolved_args) =
            resolve_agent_command_for_engine(&engine, Some(&params.command), Some(&params.args))?;

        let active_canvas_id = settings.active_canvas_id;
        let perm_mode = params.permission_mode.unwrap_or_else(|| {
            settings
                .default_acp_permission_mode
                .to_acp_permission_mode()
        });
        if sid == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(
                    AcpDrawerEnsureParams {
                        canvas_id: Some(active_canvas_id.clone()),
                        engine: Some(engine.clone()),
                        cwd: Some(cwd.clone()),
                        permission_mode: Some(perm_mode),
                        ..Default::default()
                    },
                    Some(&params.fallback_cwd),
                )
                .await?;
            let _ = self
                .acp_pool
                .update_session_config(
                    &sid,
                    AcpSessionConfigPatch {
                        title: None,
                        engine: Some(engine.clone()),
                        command: Some(cmd.clone()),
                        args: Some(resolved_args.clone()),
                        cwd: Some(cwd.clone()),
                        ..Default::default()
                    },
                )
                .await?;
        } else {
            let _ = self.acp_pool.disconnect_session(&sid).await;
        }
        let info = self
            .acp_pool
            .connect_session_in_canvas(
                AcpSessionSpec {
                    session_id: sid,
                    canvas_id: active_canvas_id.clone(),
                    engine,
                    title: "ACP Drawer".into(),
                    command: Some(cmd),
                    args: resolved_args,
                    cwd,
                    interactive_permissions: acp_permission_mode_is_interactive(perm_mode),
                    permission_mode: perm_mode,
                    ..AcpSessionSpec::default()
                },
                Some(&active_canvas_id),
            )
            .await?;

        Ok(AcpSessionStatusSnapshot {
            connected: info.connected,
            command: Some(params.command),
            session_id: Some(info.session_id),
            mcp_url: info.mcp_url,
            permission_mode: info.permission_mode,
        })
    }

    pub fn take_auto_resume_notice(&self) -> Option<AcpAutoResumeNotice> {
        self.acp_pool.take_auto_resume_notice()
    }

    pub async fn probe_engine_capabilities(
        &self,
        engine: &str,
        cwd: Option<&str>,
    ) -> Result<AcpEngineCapabilitiesProbe, AcpSessionError> {
        Ok(self.acp_pool.probe_engine_capabilities(engine, cwd).await?)
    }

    pub fn get_observer_status_snapshot(
        &self,
        session_id: &str,
    ) -> Option<AcpObserverSessionStatusSnapshot> {
        self.acp_pool.get_observer_status_snapshot(session_id)
    }

    pub fn list_recent_cwds(&self) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.load_acp_recent_cwds()?)
    }

    pub fn record_recent_cwd(&self, cwd: &str) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.record_acp_recent_cwd(cwd, EventBus::now_ms())?)
    }

    pub fn remove_recent_cwd(&self, cwd: &str) -> Result<Vec<String>, AcpSessionError> {
        Ok(self.store.remove_acp_recent_cwd(cwd, EventBus::now_ms())?)
    }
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
