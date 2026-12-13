use hub_contracts::acp::{
    AcpDispatchSource, AcpModelOption, AcpPermissionDecision, AcpPermissionMode,
    AcpPermissionOption, AcpPromptAttachment, AcpPromptCapabilities, AcpSessionStatus,
    AcpThoughtLevelOption, AcpTimelineEntry, AcpTimelineItem, AcpTimelineMessageKind,
};
use hub_contracts::canvas::RenderedBox;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

pub const ACP_DRAWER_SESSION_ID: &str = "acp-drawer";

#[derive(Debug, Error)]
pub enum AcpError {
    #[error("failed to spawn ACP agent '{0}': {1}")]
    Spawn(String, std::io::Error),
    #[error("ACP stdio error: {0}")]
    Io(#[from] std::io::Error),
    #[error("ACP JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("ACP agent closed stdout unexpectedly")]
    Closed,
    #[error("ACP RPC error: {0}")]
    Rpc(String),
    #[error("ACP session '{0}' not found")]
    SessionNotFound(String),
    #[error("invalid working directory '{0}'")]
    InvalidCwd(String),
    #[error("CONCURRENCY_LIMIT_REACHED: active running ACP sessions ({running}) reached maxConcurrentAcpSessions limit ({limit})")]
    ConcurrencyLimitReached { running: usize, limit: usize },
    #[error("invalid ACP parameters: {0}")]
    InvalidParams(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedAcpAgent {
    pub id: String,
    pub label: String,
    pub command: String,
    pub args: Vec<String>,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpAgentConfig {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: String,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct AcpClientOptions {
    pub interactive_permissions: bool,
    pub permission_mode: Option<AcpPermissionMode>,
    pub observer_zero_write: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpModeOption {
    pub mode_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionCapabilitiesSnapshot {
    pub remote_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model_id: Option<String>,
    #[serde(default)]
    pub available_models: Vec<AcpModelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_mode_id: Option<String>,
    #[serde(default)]
    pub available_modes: Vec<AcpModeOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_config_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode_config_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_thought_level: Option<String>,
    #[serde(default)]
    pub available_thought_levels: Vec<AcpThoughtLevelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_level_config_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_capabilities: Option<AcpPromptCapabilities>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpModelSetResult {
    pub supported: bool,
    pub applied_live: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpQueuedPromptItem {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AcpDispatchSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AcpPromptAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpEvent {
    UserPrompt {
        #[serde(default, rename = "promptId", skip_serializing_if = "Option::is_none")]
        prompt_id: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<AcpDispatchSource>,
        #[serde(
            default,
            rename = "sourceLabel",
            skip_serializing_if = "Option::is_none"
        )]
        source_label: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AcpPromptAttachment>,
    },
    QueueUpdated {
        #[serde(rename = "queuedPrompts")]
        queued_prompts: Vec<AcpQueuedPromptItem>,
    },
    TextChunk {
        text: String,
    },
    ThoughtChunk {
        text: String,
    },
    ToolCall {
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        status: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        #[serde(default, rename = "rawOutput", skip_serializing_if = "Option::is_none")]
        raw_output: Option<Value>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        locations: Vec<String>,
    },
    ModelUpdated {
        model: String,
    },
    TitleUpdated {
        title: String,
    },
    PermissionRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        options: Vec<AcpPermissionOption>,
    },
    PermissionApproved {
        title: String,
    },
    PermissionResolved {
        #[serde(rename = "requestId")]
        request_id: String,
        decision: AcpPermissionDecision,
        title: String,
    },
    TurnFinished {
        stop_reason: String,
    },
    SessionMetaUpdated {
        #[serde(
            default,
            rename = "remoteSessionId",
            skip_serializing_if = "Option::is_none"
        )]
        remote_session_id: Option<String>,
        #[serde(default, rename = "modelId", skip_serializing_if = "Option::is_none")]
        model_id: Option<String>,
        #[serde(
            default,
            rename = "availableModels",
            skip_serializing_if = "Vec::is_empty"
        )]
        available_models: Vec<AcpModelOption>,
        #[serde(
            default,
            rename = "modelSwitchSupported",
            skip_serializing_if = "Option::is_none"
        )]
        model_switch_supported: Option<bool>,
        #[serde(
            default,
            rename = "thoughtLevel",
            skip_serializing_if = "Option::is_none"
        )]
        thought_level: Option<String>,
        #[serde(
            default,
            rename = "availableThoughtLevels",
            skip_serializing_if = "Option::is_none"
        )]
        available_thought_levels: Option<Vec<AcpThoughtLevelOption>>,
        #[serde(
            default,
            rename = "thoughtLevelSwitchSupported",
            skip_serializing_if = "Option::is_none"
        )]
        thought_level_switch_supported: Option<bool>,
        #[serde(
            default,
            rename = "permissionMode",
            skip_serializing_if = "Option::is_none"
        )]
        permission_mode: Option<AcpPermissionMode>,
        #[serde(default, rename = "modeId", skip_serializing_if = "Option::is_none")]
        mode_id: Option<String>,
        #[serde(
            default,
            rename = "promptCapabilities",
            skip_serializing_if = "Option::is_none"
        )]
        prompt_capabilities: Option<AcpPromptCapabilities>,
        #[serde(
            default,
            rename = "autoDeliverArtifacts",
            skip_serializing_if = "Option::is_none"
        )]
        auto_deliver_artifacts: Option<bool>,
        #[serde(
            default,
            rename = "observerPaused",
            skip_serializing_if = "Option::is_none"
        )]
        observer_paused: Option<bool>,
    },
    ObserverStatusChanged {
        status: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        paused: Option<bool>,
        #[serde(
            default,
            rename = "updateCount",
            skip_serializing_if = "Option::is_none"
        )]
        update_count: Option<u32>,
        #[serde(
            default,
            rename = "lastObservedSeq",
            skip_serializing_if = "Option::is_none"
        )]
        last_observed_seq: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        engine: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    StatusChanged {
        status: AcpSessionStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionEvent {
    pub session_id: String,
    pub engine: String,
    pub seq: u64,
    pub ts: i64,
    #[serde(flatten)]
    pub event: AcpEvent,
}

#[derive(Debug, Clone)]
pub struct AcpSessionSpec {
    pub session_id: String,
    pub canvas_id: String,
    pub engine: String,
    pub title: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: String,
    pub system_prompt: Option<String>,
    pub interactive_permissions: bool,
    pub permission_mode: AcpPermissionMode,
    pub auto_deliver_artifacts: bool,
    pub observer_paused: bool,
    pub model_id: Option<String>,
    pub available_models: Vec<AcpModelOption>,
    pub model_switch_supported: Option<bool>,
    pub thought_level: Option<String>,
    pub available_thought_levels: Vec<AcpThoughtLevelOption>,
    pub thought_level_switch_supported: Option<bool>,
    pub remote_session_id: Option<String>,
    pub prompt_capabilities: Option<AcpPromptCapabilities>,
    pub timeline: Vec<AcpTimelineItem>,
    pub parent_session_id: Option<String>,
}

impl Default for AcpSessionSpec {
    fn default() -> Self {
        Self {
            session_id: String::new(),
            canvas_id: hub_contracts::canvas::DEFAULT_CANVAS_ID.to_string(),
            engine: String::new(),
            title: String::new(),
            command: None,
            args: Vec::new(),
            cwd: String::new(),
            system_prompt: None,
            interactive_permissions: true,
            permission_mode: AcpPermissionMode::Ask,
            auto_deliver_artifacts: false,
            observer_paused: false,
            model_id: None,
            available_models: Vec::new(),
            model_switch_supported: None,
            thought_level: None,
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: None,
            remote_session_id: None,
            prompt_capabilities: None,
            timeline: Vec::new(),
            parent_session_id: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionStatusInfo {
    pub session_id: String,
    pub engine: String,
    pub title: String,
    pub cwd: String,
    pub connected: bool,
    pub status: AcpSessionStatus,
    pub last_error: Option<String>,
    pub mcp_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default)]
    pub available_models: Vec<AcpModelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_switch_supported: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_level: Option<String>,
    #[serde(default)]
    pub available_thought_levels: Vec<AcpThoughtLevelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_level_switch_supported: Option<bool>,
    #[serde(default)]
    pub permission_mode: AcpPermissionMode,
    #[serde(default)]
    pub auto_deliver_artifacts: bool,
    #[serde(default)]
    pub observer_paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_capabilities: Option<AcpPromptCapabilities>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpTimelineItemRecord {
    User {
        id: String,
        #[serde(default, rename = "promptId", skip_serializing_if = "Option::is_none")]
        prompt_id: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<AcpDispatchSource>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AcpPromptAttachment>,
        ts: i64,
    },
    Thought {
        id: String,
        text: String,
        ts: i64,
    },
    Tool {
        id: String,
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        status: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        #[serde(default, rename = "rawOutput", skip_serializing_if = "Option::is_none")]
        raw_output: Option<Value>,
        ts: i64,
    },
    Assistant {
        id: String,
        text: String,
        ts: i64,
    },
    Permission {
        id: String,
        #[serde(rename = "requestId")]
        request_id: String,
        title: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, rename = "rawInput", skip_serializing_if = "Option::is_none")]
        raw_input: Option<Value>,
        options: Vec<AcpPermissionOption>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolution: Option<AcpPermissionDecision>,
        ts: i64,
    },
    Error {
        id: String,
        message: String,
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionTimelineSnapshot {
    pub session_id: String,
    pub status: AcpSessionStatus,
    pub last_error: Option<String>,
    pub items: Vec<AcpTimelineItemRecord>,
    pub queued_prompts: Vec<AcpQueuedPromptItem>,
    pub last_seq: u64,
    #[serde(default)]
    pub total_timeline_count: usize,
    #[serde(default)]
    pub has_more_history: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oldest_timeline_seq: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSendOutcome {
    pub ok: bool,
    pub session_id: String,
    pub queued: bool,
    pub status: AcpSessionStatus,
    pub prompt_id: String,
}

#[derive(Debug, Clone)]
pub struct AcpSpawnParams {
    pub canvas_id: String,
    pub title: String,
    pub engine: String,
    pub cwd: String,
    pub initial_prompt: Option<String>,
    pub system_prompt: Option<String>,
    pub permission_mode: Option<AcpPermissionMode>,
    pub auto_deliver_artifacts: Option<bool>,
    pub model: Option<String>,
    pub parent_session_id: Option<String>,
    pub parent_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSpawnLayout {
    pub canvas_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub visible: bool,
    pub z_index: i32,
    pub rendered_box: RenderedBox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSpawnOutcome {
    pub session_id: String,
    pub canvas_id: String,
    pub status: AcpSessionStatus,
    pub layout: AcpSpawnLayout,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpCancelOutcome {
    pub ok: bool,
    pub session_id: String,
    pub cancelled: bool,
    pub status: AcpSessionStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpAutoResumeCandidate {
    pub session_id: String,
    pub canvas_id: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AcpAutoResumeNotice {
    pub count: usize,
    pub session_ids: Vec<String>,
}

fn extract_compact_artifact_fields(obj: &serde_json::Map<String, Value>) -> Option<Value> {
    const ARTIFACT_KEYS: &[&str] = &[
        "ok",
        "widgetId",
        "artifactId",
        "canvasId",
        "title",
        "kind",
        "version",
        "updated",
        "branchId",
        "endSeq",
        "layout",
    ];
    let mut picked = serde_json::Map::new();
    for key in ARTIFACT_KEYS {
        if let Some(v) = obj.get(*key) {
            picked.insert((*key).to_string(), v.clone());
        }
    }
    if let Some(sc) = obj.get("structuredContent").and_then(Value::as_object) {
        if let Some(compact_sc) = extract_compact_artifact_fields(sc) {
            picked.insert("structuredContent".into(), compact_sc);
        }
    }
    if let Some(args) = obj
        .get("arguments")
        .or_else(|| obj.get("input"))
        .and_then(Value::as_object)
    {
        if let Some(compact_args) = extract_compact_artifact_fields(args) {
            picked.insert("arguments".into(), compact_args);
        }
    }
    let has_artifact_id = picked.contains_key("widgetId")
        || picked.contains_key("artifactId")
        || picked.contains_key("structuredContent")
        || picked.contains_key("arguments");
    has_artifact_id.then_some(Value::Object(picked))
}

fn compact_tool_snapshot_payload(raw: Option<Value>) -> Option<Value> {
    const MAX_SNAPSHOT_PAYLOAD_BYTES: usize = 4096;
    let val = raw?;
    if let Some(obj) = val.as_object() {
        if let Some(compact) = extract_compact_artifact_fields(obj) {
            if serde_json::to_string(&compact)
                .map(|s| s.len() <= MAX_SNAPSHOT_PAYLOAD_BYTES)
                .unwrap_or(false)
            {
                return Some(compact);
            }
        }
    }
    if serde_json::to_string(&val)
        .map(|s| s.len() <= MAX_SNAPSHOT_PAYLOAD_BYTES)
        .unwrap_or(false)
    {
        return Some(val);
    }
    None
}

pub(super) fn timeline_entry_to_snapshot_record(entry: AcpTimelineEntry) -> AcpTimelineItemRecord {
    match entry.kind {
        AcpTimelineMessageKind::User => AcpTimelineItemRecord::User {
            id: entry.id,
            prompt_id: entry.prompt_id,
            text: entry.text.unwrap_or_default(),
            source: entry.source,
            attachments: entry.attachments,
            ts: entry.ts,
        },
        AcpTimelineMessageKind::Thought => AcpTimelineItemRecord::Thought {
            id: entry.id,
            text: entry.text.unwrap_or_default(),
            ts: entry.ts,
        },
        AcpTimelineMessageKind::Tool => AcpTimelineItemRecord::Tool {
            id: entry.id,
            tool_call_id: entry.tool_call_id,
            title: entry.title.unwrap_or_else(|| "tool".to_string()),
            status: entry.status.unwrap_or_else(|| "completed".to_string()),
            tool_kind: entry.tool_kind,
            detail: entry.detail,
            raw_input: compact_tool_snapshot_payload(entry.raw_input),
            raw_output: compact_tool_snapshot_payload(entry.raw_output),
            ts: entry.ts,
        },
        AcpTimelineMessageKind::Assistant => AcpTimelineItemRecord::Assistant {
            id: entry.id,
            text: entry.text.unwrap_or_default(),
            ts: entry.ts,
        },
        AcpTimelineMessageKind::Permission => AcpTimelineItemRecord::Permission {
            id: entry.id,
            request_id: entry.request_id.unwrap_or_default(),
            title: entry.title.unwrap_or_default(),
            tool_kind: entry.tool_kind,
            raw_input: entry.raw_input,
            options: entry.options,
            resolution: entry.decision,
            ts: entry.ts,
        },
        AcpTimelineMessageKind::Error => AcpTimelineItemRecord::Error {
            id: entry.id,
            message: entry
                .detail
                .or(entry.text)
                .or(entry.error_summary)
                .unwrap_or_default(),
            ts: entry.ts,
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPromptRunOutput {
    pub text: String,
    pub structured: Option<Value>,
    pub stop_reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AcpRunOutcome {
    Completed(AcpPromptRunOutput),
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AcpDrawerEnsureParams {
    pub canvas_id: Option<String>,
    pub engine: Option<String>,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub permission_mode: Option<AcpPermissionMode>,
    pub model_id: Option<String>,
    pub system_prompt: Option<String>,
    pub auto_deliver_artifacts: Option<bool>,
}

#[derive(Debug, Clone, Default)]
pub struct AcpSessionConfigPatch {
    pub title: Option<String>,
    pub engine: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub cwd: Option<String>,
    pub system_prompt: Option<String>,
    pub clear_system_prompt: bool,
    pub pinned: Option<bool>,
    pub auto_deliver_artifacts: Option<bool>,
    pub observer_paused: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpEngineCapabilitiesProbe {
    pub engine: String,
    pub available_models: Vec<AcpModelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model_id: Option<String>,
    pub available_thought_levels: Vec<AcpThoughtLevelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_thought_level: Option<String>,
}
