mod attachments;
mod config;
mod lifecycle;
mod query;
mod recent_cwds;
mod storage;
mod turns;

pub use attachments::{default_acp_cwd, resolve_acp_cwd};
pub(crate) use recent_cwds::record_recent_cwd_in_store;
pub use recent_cwds::{normalize_cwd_for_history, record_recent_cwd_list, remove_recent_cwd_list};

use super::pool::AcpSessionPool;
use super::types::{AcpDrawerEnsureParams, AcpError, AcpSessionConfigPatch, ACP_DRAWER_SESSION_ID};
use crate::artifact::ArtifactService;
use core_bus::{BusError, EventBus};
use hub_app::AppPaths;
use hub_contracts::acp::{
    AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineItem,
    DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::artifact::{AffectedArtifactsSummary, CascadeArtifactsPolicy};
use hub_contracts::ipc::{
    AcpConnectArgs, AcpCreateSessionArgs, AcpEnsureDrawerArgs, AcpStatusDto,
    AcpUpdateSessionConfigArgs, AcpUpdateSessionLayoutArgs,
};
use hub_store::StateStore;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use thiserror::Error;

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
pub struct AcpArchiveBatchParams {
    pub session_ids: Vec<String>,
    pub cascade_artifacts: CascadeArtifactsPolicy,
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

impl From<AcpSessionStatusSnapshot> for AcpStatusDto {
    fn from(snap: AcpSessionStatusSnapshot) -> Self {
        Self {
            connected: snap.connected,
            command: snap.command,
            session_id: snap.session_id,
            mcp_url: snap.mcp_url,
            permission_mode: snap.permission_mode,
        }
    }
}

impl From<AcpEnsureDrawerArgs> for AcpDrawerEnsureParams {
    fn from(opts: AcpEnsureDrawerArgs) -> Self {
        Self {
            canvas_id: opts.canvas_id,
            engine: opts.engine,
            title: opts.title,
            cwd: opts.cwd,
            permission_mode: opts.permission_mode,
            model_id: opts.model_id,
            system_prompt: opts.system_prompt,
            auto_deliver_artifacts: opts.auto_deliver_artifacts,
        }
    }
}

impl From<AcpCreateSessionArgs> for AcpCreateSessionParams {
    fn from(args: AcpCreateSessionArgs) -> Self {
        Self {
            session_id: args.session_id,
            canvas_id: args.canvas_id,
            title: args.title,
            engine: args.engine,
            command: args.command,
            args: args.args,
            cwd: args.cwd,
            system_prompt: args.system_prompt,
            model_id: args.model_id,
            thought_level: args.thought_level,
            permission_mode: args.permission_mode,
            auto_deliver_artifacts: args.auto_deliver_artifacts,
            x: args.x,
            y: args.y,
            w: args.w,
            h: args.h,
            z_index: args.z_index,
            pinned: args.pinned,
        }
    }
}

impl From<AcpUpdateSessionLayoutArgs> for AcpUpdateSessionLayoutParams {
    fn from(args: AcpUpdateSessionLayoutArgs) -> Self {
        Self {
            session_id: args.session_id,
            canvas_id: args.canvas_id,
            x: args.x,
            y: args.y,
            w: args.w,
            h: args.h,
            visible: args.visible,
            z_index: args.z_index,
            pinned: args.pinned,
        }
    }
}

impl AcpSessionConfigPatch {
    pub fn from_update_args(args: AcpUpdateSessionConfigArgs) -> (String, Self) {
        let patch = Self {
            title: args.title,
            engine: args.engine,
            command: args.command,
            args: args.args,
            cwd: args.cwd,
            system_prompt: args.system_prompt,
            clear_system_prompt: args.clear_system_prompt.unwrap_or(false),
            pinned: args.pinned,
            auto_deliver_artifacts: args.auto_deliver_artifacts,
            observer_paused: args.observer_paused,
        };
        (args.session_id, patch)
    }
}

impl AcpConnectSessionParams {
    pub fn from_connect_args(args: AcpConnectArgs, fallback_cwd: String) -> Self {
        Self {
            session_id: args.session_id,
            command: args.command,
            args: args.args,
            cwd: args.cwd,
            permission_mode: args.permission_mode,
            fallback_cwd,
        }
    }
}

/// Application service orchestrating ACP session lifecycle, persistence,
/// state merging, artifact cascades, and bus event broadcasting.
#[derive(Clone)]
pub struct AcpSessionService {
    pub(super) store: StateStore,
    pub(super) bus: EventBus,
    pub(super) acp_pool: Arc<AcpSessionPool>,
    pub(super) artifact_service: Arc<ArtifactService>,
    pub(super) acp_attachments_dir: Option<PathBuf>,
    pub(super) widgets_dir: Option<PathBuf>,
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

    /// Ensure the built-in drawer session exists before operations targeting it.
    pub(super) async fn ensure_drawer_if_needed(
        &self,
        session_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<(), AcpSessionError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(AcpDrawerEnsureParams::default(), fallback_cwd)
                .await?;
        }
        Ok(())
    }

    /// Build a baseline `AcpSessionCardRecord` with standard defaults for fields not yet populated.
    pub(super) fn default_card_record(seed: CardRecordSeed) -> AcpSessionCardRecord {
        AcpSessionCardRecord {
            session_id: seed.session_id,
            canvas_id: seed.canvas_id,
            title: seed.title,
            engine: seed.engine,
            command: None,
            args: Vec::new(),
            cwd: seed.cwd,
            remote_session_id: None,
            model: None,
            system_prompt: None,
            parent_session_id: None,
            archived: false,
            x: 0.0,
            y: 0.0,
            w: DEFAULT_ACP_CARD_WIDTH,
            h: DEFAULT_ACP_CARD_HEIGHT,
            visible: seed.visible,
            z_index: 0,
            pinned: false,
            status: AcpSessionStatus::Idle,
            last_error: None,
            model_id: None,
            available_models: Vec::new(),
            model_switch_supported: true,
            thought_level: None,
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: false,
            permission_mode: AcpPermissionMode::Ask,
            auto_deliver_artifacts: true,
            observer_paused: false,
            prompt_capabilities: None,
            timeline: Vec::new(),
            total_timeline_count: None,
            has_more_history: None,
            oldest_timeline_seq: None,
            archived_at: None,
            created_at: seed.created_at,
            updated_at: seed.updated_at,
        }
    }
}

pub(super) struct CardRecordSeed {
    pub(super) session_id: String,
    pub(super) canvas_id: String,
    pub(super) title: String,
    pub(super) engine: String,
    pub(super) cwd: String,
    pub(super) visible: bool,
    pub(super) created_at: i64,
    pub(super) updated_at: i64,
}
