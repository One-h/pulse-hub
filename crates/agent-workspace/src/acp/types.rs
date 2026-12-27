use hub_contracts::acp::{
    AcpModelOption, AcpPermissionMode, AcpPromptCapabilities, AcpSessionStatus,
    AcpThoughtLevelOption, AcpTimelineEntry, AcpTimelineItem, AcpTimelineMessageKind,
};
use hub_contracts::ipc::AcpTimelineItemRecord;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

pub use hub_contracts::acp::ACP_DRAWER_SESSION_ID;

/// HTTP request header injected into ACP `session/new` / `session/load` / `session/resume`
/// `mcpServers` configs so Pulse Hub's local MCP server can identify the calling ACP session.
pub const MCP_SESSION_ID_HEADER: &str = "X-Pulse-Hub-Session-Id";
/// HTTP request header identifying a restricted caller role (e.g. `observer`).
pub const MCP_ROLE_HEADER: &str = "X-Pulse-Hub-Role";
/// HTTP request header binding an observer caller to its target main ACP session ID.
pub const MCP_OBSERVER_TARGET_SESSION_ID_HEADER: &str = "X-Pulse-Hub-Observer-Target-Session-Id";
/// Header value for the sidecar visual observer role.
pub const MCP_ROLE_OBSERVER: &str = "observer";

#[derive(Debug, Error)]
pub enum AcpError {
    #[error("failed to spawn ACP agent '{0}': {1}")]
    Spawn(String, std::io::Error),
    #[error("ACP command not found: {0}")]
    MissingCommand(String),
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
    pub thought_level: Option<String>,
    pub parent_session_id: Option<String>,
    pub parent_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpAutoResumeCandidate {
    pub session_id: String,
    pub canvas_id: String,
    pub updated_at: i64,
}

fn extract_compact_artifact_fields(obj: &serde_json::Map<String, Value>) -> Option<Value> {
    const ARTIFACT_KEYS: &[&str] = &[
        "ok",
        "isError",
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

fn truncate_string_value_to_json_budget(raw: &str, max_bytes: usize) -> Value {
    let mut budget = max_bytes.saturating_sub(2);
    loop {
        let candidate = hub_contracts::acp::truncate_tool_detail_for_storage(raw, budget)
            .unwrap_or_else(|| raw.to_string());
        let val = Value::String(candidate);
        let ser_len = serde_json::to_string(&val).map(|s| s.len()).unwrap_or(0);
        if ser_len <= max_bytes || budget == 0 {
            return val;
        }
        let excess = ser_len - max_bytes;
        budget = budget.saturating_sub(excess.max(1));
    }
}

/// Bound an oversized JSON tool payload (`rawInput` / `rawOutput`) for SQLite storage.
/// Values within `max_bytes` are returned untouched. Oversized objects carrying artifact
/// metadata retain only their compact artifact fields when they fit; otherwise the value is
/// head/tail-truncated as a UTF-8 safe string via `truncate_tool_detail_for_storage` so its
/// serialized JSON representation strictly fits within `max_bytes`.
pub(super) fn compact_tool_payload_for_storage(val: Value, max_bytes: usize) -> (Value, bool) {
    let Ok(serialized) = serde_json::to_string(&val) else {
        return (val, false);
    };
    if serialized.len() <= max_bytes {
        return (val, false);
    }
    if let Some(obj) = val.as_object() {
        if let Some(compact) = extract_compact_artifact_fields(obj) {
            if serde_json::to_string(&compact).is_ok_and(|s| s.len() <= max_bytes) {
                return (compact, true);
            }
        }
    }
    if let Value::String(s) = val {
        return (truncate_string_value_to_json_budget(&s, max_bytes), true);
    }
    (
        truncate_string_value_to_json_budget(&serialized, max_bytes),
        true,
    )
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

pub fn extract_cwd_basename(cwd: &str) -> String {
    let trimmed = cwd.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return cwd.trim().to_string();
    }
    trimmed
        .rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .unwrap_or(trimmed)
        .to_string()
}

pub fn derive_default_acp_title(engine: &str, cwd: &str) -> String {
    let label = core_bus::normalize_engine_id(engine)
        .map(core_bus::agent_monitor::engine_display_name)
        .unwrap_or("Agent");
    let base = extract_cwd_basename(cwd);
    if base.is_empty() {
        label.to_string()
    } else {
        format!("{label} · {base}")
    }
}
