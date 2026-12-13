use crate::canvas::{compute_acp_card_chrome, default_canvas_id, RenderedBox};
use crate::error::ContractError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub const DEFAULT_ACP_CARD_WIDTH: u32 = 360;
pub const DEFAULT_ACP_CARD_HEIGHT: u32 = 440;
pub const ACP_OBSERVER_SESSION_PREFIX: &str = "acp-observer-";

pub fn is_acp_observer_session_id(session_id: &str) -> bool {
    session_id.trim().starts_with(ACP_OBSERVER_SESSION_PREFIX)
}
pub const DEFAULT_ACP_TIMELINE_WINDOW_LIMIT: usize = 80;
pub const MAX_ACP_TIMELINE_PAGE_LIMIT: usize = 200;
pub const MAX_RECENT_ACP_CWDS: usize = 15;
pub const ACP_MAX_ATTACHMENTS_PER_PROMPT: usize = 8;
pub const ACP_MAX_IMAGE_ATTACHMENT_BYTES: u64 = 10 * 1024 * 1024;
pub const ACP_MAX_FILE_ATTACHMENT_BYTES: u64 = 20 * 1024 * 1024;
pub const ACP_MAX_INLINE_TEXT_FILE_BYTES: u64 = 256 * 1024;
pub const ACP_SAFE_IMAGE_MIME_TYPES: &[&str] =
    &["image/png", "image/jpeg", "image/webp", "image/gif"];

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AcpSessionStatus {
    #[default]
    Idle,
    Running,
    Waiting,
    Done,
    Error,
}

impl AcpSessionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Running => "running",
            Self::Waiting => "waiting",
            Self::Done => "done",
            Self::Error => "error",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "idle" => Some(Self::Idle),
            "running" => Some(Self::Running),
            "waiting" => Some(Self::Waiting),
            "done" => Some(Self::Done),
            "error" => Some(Self::Error),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AcpPermissionMode {
    #[default]
    Ask,
    #[serde(alias = "auto_allow")]
    AutoSession,
    #[serde(alias = "plan")]
    ReadOnly,
}

impl AcpPermissionMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AutoSession => "auto_session",
            Self::ReadOnly => "read_only",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" => Some(Self::Ask),
            "auto_session" | "auto-session" | "autosession" => Some(Self::AutoSession),
            "read_only" | "read-only" | "readonly" => Some(Self::ReadOnly),
            _ => None,
        }
    }

    pub fn is_auto_allow(self) -> bool {
        matches!(self, Self::AutoSession)
    }

    pub fn is_read_only(self) -> bool {
        matches!(self, Self::ReadOnly)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AcpPermissionDecision {
    AllowOnce,
    AllowSession,
    Reject,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpDispatchSource {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Normalize flexible permission mode inputs (e.g. `ask`, `auto_allow`, `auto_session`, `plan`, `read_only`).
pub fn normalize_acp_permission_mode(raw: &str) -> Option<AcpPermissionMode> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ask" | "interactive" | "default" | "confirm" => Some(AcpPermissionMode::Ask),
        "auto" | "auto_allow" | "auto-allow" | "auto_session" | "auto-session" | "autosession"
        | "allow_session" | "allow-session" | "bypass" | "bypasspermissions" => {
            Some(AcpPermissionMode::AutoSession)
        }
        "plan" | "read_only" | "read-only" | "readonly" => Some(AcpPermissionMode::ReadOnly),
        _ => None,
    }
}

/// Returns whether the permission mode requires interactive approval prompts.
pub fn acp_permission_mode_is_interactive(mode: AcpPermissionMode) -> bool {
    !mode.is_auto_allow()
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpModelOption {
    pub model_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpThoughtLevelOption {
    pub value: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpThoughtLevelSetResult {
    pub supported: bool,
    pub applied_live: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_thought_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPromptCapabilities {
    #[serde(default)]
    pub image: bool,
    #[serde(default)]
    pub audio: bool,
    #[serde(default)]
    pub embedded_context: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AcpAttachmentKind {
    Image,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPromptAttachment {
    pub id: String,
    pub kind: AcpAttachmentKind,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

/// Returns whether a MIME type is a safe raster image format allowed for thumbnail rendering
/// and ACP image content blocks (strictly excludes SVG/HTML to prevent XSS).
pub fn is_safe_raster_image_mime(mime: &str) -> bool {
    let normalized = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    ACP_SAFE_IMAGE_MIME_TYPES.contains(&normalized.as_str())
}

/// Returns whether a MIME type or filename corresponds to SVG or HTML content that must never
/// be rendered as an `<img>` thumbnail or classified as a safe raster image.
pub fn is_dangerous_image_type(mime: &str, name: &str) -> bool {
    let norm_mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if matches!(
        norm_mime.as_str(),
        "image/svg+xml" | "text/html" | "application/xhtml+xml"
    ) {
        return true;
    }
    let lower_name = name.trim().to_ascii_lowercase();
    lower_name.ends_with(".svg")
        || lower_name.ends_with(".svgz")
        || lower_name.ends_with(".html")
        || lower_name.ends_with(".htm")
        || lower_name.ends_with(".xhtml")
}

/// Infer a canonical MIME type from a filename extension.
pub fn infer_attachment_mime_from_name(name: &str) -> String {
    let ext = name
        .rsplit('.')
        .next()
        .filter(|e| e.len() < name.len())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" | "svgz" => "image/svg+xml",
        "html" | "htm" => "text/html",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" | "markdown" => "text/markdown",
        "txt" | "log" | "env" | "gitignore" => "text/plain",
        "csv" => "text/csv",
        "xml" => "application/xml",
        "yaml" | "yml" => "text/yaml",
        "toml" => "text/plain",
        "ts" | "tsx" => "text/typescript",
        "js" | "jsx" | "mjs" | "cjs" => "text/javascript",
        "css" => "text/css",
        "rs" | "py" | "go" | "java" | "kt" | "swift" | "c" | "cc" | "cpp" | "h" | "hpp" | "sh"
        | "zsh" | "bash" | "sql" => "text/plain",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// Validate a batch of ACP prompt attachments against count, size, and safe raster image rules.
pub fn validate_acp_prompt_attachments(
    attachments: &[AcpPromptAttachment],
) -> Result<(), ContractError> {
    if attachments.len() > ACP_MAX_ATTACHMENTS_PER_PROMPT {
        return Err(ContractError::InvalidManifest(format!(
            "too many attachments: {} exceeds maximum of {}",
            attachments.len(),
            ACP_MAX_ATTACHMENTS_PER_PROMPT
        )));
    }
    for att in attachments {
        if att.id.trim().is_empty() {
            return Err(ContractError::InvalidManifest(
                "attachment id cannot be empty".into(),
            ));
        }
        if att.name.trim().is_empty() {
            return Err(ContractError::InvalidManifest(
                "attachment name cannot be empty".into(),
            ));
        }
        if att.mime_type.trim().is_empty() {
            return Err(ContractError::InvalidManifest(format!(
                "attachment '{}' mimeType cannot be empty",
                att.name
            )));
        }
        if att.size_bytes == 0 {
            return Err(ContractError::InvalidManifest(format!(
                "attachment '{}' cannot be empty",
                att.name
            )));
        }
        match att.kind {
            AcpAttachmentKind::Image => {
                if !is_safe_raster_image_mime(&att.mime_type)
                    || is_dangerous_image_type(&att.mime_type, &att.name)
                {
                    return Err(ContractError::InvalidManifest(format!(
                        "unsupported or unsafe image attachment '{}' ({})",
                        att.name, att.mime_type
                    )));
                }
                if att.size_bytes > ACP_MAX_IMAGE_ATTACHMENT_BYTES {
                    return Err(ContractError::InvalidManifest(format!(
                        "image attachment '{}' ({} bytes) exceeds {} byte limit",
                        att.name, att.size_bytes, ACP_MAX_IMAGE_ATTACHMENT_BYTES
                    )));
                }
            }
            AcpAttachmentKind::File => {
                if att.size_bytes > ACP_MAX_FILE_ATTACHMENT_BYTES {
                    return Err(ContractError::InvalidManifest(format!(
                        "file attachment '{}' ({} bytes) exceeds {} byte limit",
                        att.name, att.size_bytes, ACP_MAX_FILE_ATTACHMENT_BYTES
                    )));
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpTimelineItem {
    User {
        id: String,
        text: String,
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
        #[serde(
            default,
            rename = "rawInputSummary",
            skip_serializing_if = "Option::is_none"
        )]
        raw_input_summary: Option<String>,
        #[serde(default)]
        options: Vec<AcpPermissionOption>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolution: Option<AcpPermissionDecision>,
        ts: i64,
    },
    Error {
        id: String,
        summary: String,
        hint: String,
        detail: String,
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionCardRecord {
    pub session_id: String,
    #[serde(default = "default_canvas_id")]
    pub canvas_id: String,
    pub title: String,
    pub engine: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    #[serde(default)]
    pub archived: bool,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    #[serde(default = "crate::default_true")]
    pub visible: bool,
    #[serde(default)]
    pub z_index: i32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub status: AcpSessionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_models: Vec<AcpModelOption>,
    #[serde(default = "crate::default_true")]
    pub model_switch_supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_level: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_thought_levels: Vec<AcpThoughtLevelOption>,
    #[serde(default)]
    pub thought_level_switch_supported: bool,
    #[serde(default)]
    pub permission_mode: AcpPermissionMode,
    #[serde(default)]
    pub auto_deliver_artifacts: bool,
    #[serde(default)]
    pub observer_paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_capabilities: Option<AcpPromptCapabilities>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timeline: Vec<AcpTimelineItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_timeline_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_more_history: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oldest_timeline_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

pub fn normalize_cwd_for_history(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "/" || trimmed == "\\" {
        return trimmed.to_string();
    }
    // Preserve Windows drive root like `C:\` or `C:/`
    let bytes = trimmed.as_bytes();
    if bytes.len() == 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return trimmed.to_string();
    }
    let stripped = trimmed.trim_end_matches(['/', '\\']);
    if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
        return format!("{stripped}\\");
    }
    if stripped.is_empty() {
        trimmed.to_string()
    } else {
        stripped.to_string()
    }
}

fn same_cwd_history_entry(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

pub fn record_recent_cwd_list(existing: Vec<String>, cwd: &str, max_items: usize) -> Vec<String> {
    let normalized = normalize_cwd_for_history(cwd);
    if normalized.is_empty() || max_items == 0 {
        return existing;
    }
    let mut out = Vec::with_capacity(max_items.min(existing.len() + 1));
    out.push(normalized.clone());
    for item in existing {
        let candidate = normalize_cwd_for_history(&item);
        if candidate.is_empty() {
            continue;
        }
        if out
            .iter()
            .any(|seen| same_cwd_history_entry(seen, &candidate))
        {
            continue;
        }
        out.push(candidate);
        if out.len() >= max_items {
            break;
        }
    }
    out
}

pub fn remove_recent_cwd_list(existing: Vec<String>, cwd: &str) -> Vec<String> {
    let target = normalize_cwd_for_history(cwd);
    if target.is_empty() {
        return existing;
    }
    existing
        .into_iter()
        .map(|item| normalize_cwd_for_history(&item))
        .filter(|item| !item.is_empty() && !same_cwd_history_entry(item, &target))
        .collect()
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AcpTimelineMessageKind {
    User,
    Assistant,
    Thought,
    Tool,
    Permission,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpTimelineEntry {
    pub id: String,
    pub seq: u64,
    pub kind: AcpTimelineMessageKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locations: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<AcpPermissionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<AcpPermissionDecision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AcpDispatchSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AcpPromptAttachment>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpTimelinePage {
    pub session_id: String,
    #[serde(default)]
    pub entries: Vec<AcpTimelineEntry>,
    pub total_count: usize,
    pub has_more: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oldest_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub newest_seq: Option<u64>,
}

impl AcpTimelineEntry {
    pub fn from_timeline_item(seq: u64, item: &AcpTimelineItem) -> Self {
        match item {
            AcpTimelineItem::User {
                id,
                text,
                attachments,
                ts,
            } => Self {
                id: id.clone(),
                seq,
                kind: AcpTimelineMessageKind::User,
                text: Some(text.clone()),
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
                attachments: attachments.clone(),
                ts: *ts,
            },
            AcpTimelineItem::Thought { id, text, ts } => Self {
                id: id.clone(),
                seq,
                kind: AcpTimelineMessageKind::Thought,
                text: Some(text.clone()),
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
                ts: *ts,
            },
            AcpTimelineItem::Tool {
                id,
                tool_call_id,
                title,
                status,
                tool_kind,
                detail,
                ts,
            } => Self {
                id: id.clone(),
                seq,
                kind: AcpTimelineMessageKind::Tool,
                text: None,
                tool_call_id: tool_call_id.clone(),
                title: Some(title.clone()),
                status: Some(status.clone()),
                tool_kind: tool_kind.clone(),
                detail: detail.clone(),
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
                ts: *ts,
            },
            AcpTimelineItem::Assistant { id, text, ts } => Self {
                id: id.clone(),
                seq,
                kind: AcpTimelineMessageKind::Assistant,
                text: Some(text.clone()),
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
                ts: *ts,
            },
            AcpTimelineItem::Permission {
                id,
                request_id,
                title,
                tool_kind,
                raw_input_summary,
                options,
                resolution,
                ts,
            } => Self {
                id: id.clone(),
                seq,
                kind: AcpTimelineMessageKind::Permission,
                text: None,
                tool_call_id: None,
                title: Some(title.clone()),
                status: Some(if resolution.is_some() {
                    "resolved".to_string()
                } else {
                    "pending".to_string()
                }),
                tool_kind: tool_kind.clone(),
                detail: None,
                raw_input: raw_input_summary
                    .as_ref()
                    .map(|s| serde_json::Value::String(s.clone())),
                raw_output: None,
                locations: Vec::new(),
                request_id: Some(request_id.clone()),
                options: options.clone(),
                decision: *resolution,
                error_summary: None,
                prompt_id: None,
                source: None,
                attachments: Vec::new(),
                ts: *ts,
            },
            AcpTimelineItem::Error {
                id,
                summary,
                detail,
                ts,
                ..
            } => Self {
                id: id.clone(),
                seq,
                kind: AcpTimelineMessageKind::Error,
                text: Some(if detail.is_empty() {
                    summary.clone()
                } else {
                    detail.clone()
                }),
                tool_call_id: None,
                title: None,
                status: Some("error".to_string()),
                tool_kind: None,
                detail: Some(detail.clone()),
                raw_input: None,
                raw_output: None,
                locations: Vec::new(),
                request_id: None,
                options: Vec::new(),
                decision: None,
                error_summary: Some(summary.clone()),
                prompt_id: None,
                source: None,
                attachments: Vec::new(),
                ts: *ts,
            },
        }
    }

    pub fn into_timeline_item(self) -> AcpTimelineItem {
        match self.kind {
            AcpTimelineMessageKind::User => AcpTimelineItem::User {
                id: self.id,
                text: self.text.unwrap_or_default(),
                attachments: self.attachments,
                ts: self.ts,
            },
            AcpTimelineMessageKind::Thought => AcpTimelineItem::Thought {
                id: self.id,
                text: self.text.unwrap_or_default(),
                ts: self.ts,
            },
            AcpTimelineMessageKind::Tool => AcpTimelineItem::Tool {
                id: self.id,
                tool_call_id: self.tool_call_id,
                title: self.title.unwrap_or_else(|| "tool".to_string()),
                status: self.status.unwrap_or_else(|| "completed".to_string()),
                tool_kind: self.tool_kind,
                detail: self.detail,
                ts: self.ts,
            },
            AcpTimelineMessageKind::Assistant => AcpTimelineItem::Assistant {
                id: self.id,
                text: self.text.unwrap_or_default(),
                ts: self.ts,
            },
            AcpTimelineMessageKind::Permission => AcpTimelineItem::Permission {
                id: self.id,
                request_id: self.request_id.unwrap_or_default(),
                title: self.title.unwrap_or_default(),
                tool_kind: self.tool_kind,
                raw_input_summary: self.raw_input.map(|v| match v {
                    serde_json::Value::String(s) => s,
                    other => other.to_string(),
                }),
                options: self.options,
                resolution: self.decision,
                ts: self.ts,
            },
            AcpTimelineMessageKind::Error => {
                let detail = self.detail.unwrap_or_default();
                let summary = self
                    .error_summary
                    .or(self.text)
                    .unwrap_or_else(|| detail.clone());
                AcpTimelineItem::Error {
                    id: self.id,
                    summary,
                    hint: String::new(),
                    detail,
                    ts: self.ts,
                }
            }
        }
    }

    pub fn to_timeline_item(&self) -> AcpTimelineItem {
        self.clone().into_timeline_item()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpMcpSessionSummary {
    pub session_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub is_current_canvas: bool,
    pub title: String,
    pub engine: String,
    pub model: Option<String>,
    pub cwd: String,
    pub remote_session_id: Option<String>,
    pub status: AcpSessionStatus,
    pub archived: bool,
    #[serde(default)]
    pub auto_deliver_artifacts: bool,
    pub last_user_prompt: Option<String>,
    pub last_assistant_summary: Option<String>,
    pub message_count: usize,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpListResult {
    pub active_canvas_id: String,
    pub active_canvas_name: String,
    pub count: usize,
    pub sessions: Vec<AcpMcpSessionSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPendingPermissionInfo {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<serde_json::Value>,
    #[serde(default)]
    pub options: Vec<AcpPermissionOption>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadTimelineMessage {
    pub id: String,
    pub seq: u64,
    pub kind: AcpTimelineMessageKind,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locations: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<AcpPermissionDecision>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<AcpPermissionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AcpDispatchSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AcpPromptAttachment>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadResult {
    pub session_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub is_current_canvas: bool,
    pub title: String,
    pub engine: String,
    pub model: Option<String>,
    pub cwd: String,
    pub remote_session_id: Option<String>,
    pub status: AcpSessionStatus,
    pub last_error: Option<String>,
    pub archived: bool,
    #[serde(default)]
    pub auto_deliver_artifacts: bool,
    pub include_tool_calls: bool,
    pub total_messages: usize,
    pub truncated: bool,
    pub pending_permissions: Vec<AcpPendingPermissionInfo>,
    pub messages: Vec<AcpReadTimelineMessage>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Strip Pulse Hub injected prompt preamble when deriving clean user prompt previews.
pub fn strip_injected_acp_prompt_context(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("[Pulse Hub ")
        || trimmed.starts_with("[System Prompt]")
        || trimmed.starts_with("[Resumed session context")
    {
        let markers = ["\n[Current user request]", "\nUser request:"];
        let mut best: Option<(usize, usize)> = None;
        for marker in markers {
            if let Some(idx) = trimmed.rfind(marker) {
                if best.is_none_or(|(best_idx, _)| idx > best_idx) {
                    best = Some((idx, marker.len()));
                }
            }
        }
        if let Some((idx, len)) = best {
            let clean = trimmed[idx + len..].trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    trimmed.to_string()
}

/// Collapse whitespace and truncate cleanly at a UTF-8 character boundary for compact summaries.
pub fn summarize_acp_preview(raw: &str, max_chars: usize) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() || max_chars == 0 {
        return None;
    }
    let count = collapsed.chars().count();
    if count <= max_chars {
        return Some(collapsed);
    }
    let take = max_chars.saturating_sub(1);
    let prefix: String = collapsed.chars().take(take).collect();
    Some(format!("{prefix}…"))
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

pub fn acp_engine_display_label(engine: &str) -> &'static str {
    match engine.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" | "claude-agent-acp" => "Claude Code",
        "codex" | "codex-cli" | "codex-acp" => "Codex",
        "agy" | "antigravity" => "AGY",
        "opencode" | "open-code" | "opencode-cli" => "OpenCode",
        "dsh" | "deepseek-harness" | "dsh-cli" => "DSH",
        _ => "Agent",
    }
}

pub fn derive_default_acp_title(engine: &str, cwd: &str) -> String {
    let label = acp_engine_display_label(engine);
    let base = extract_cwd_basename(cwd);
    if base.is_empty() {
        label.to_string()
    } else {
        format!("{label} · {base}")
    }
}

impl AcpSessionCardRecord {
    pub fn validate(&self) -> Result<(), ContractError> {
        if self.session_id.trim().is_empty() {
            return Err(ContractError::InvalidManifest(
                "acp sessionId cannot be empty".into(),
            ));
        }
        if self.engine.trim().is_empty() {
            return Err(ContractError::InvalidManifest(
                "acp engine cannot be empty".into(),
            ));
        }
        if self.cwd.trim().is_empty() {
            return Err(ContractError::InvalidManifest(
                "acp cwd cannot be empty".into(),
            ));
        }
        if self.w == 0 || self.h == 0 {
            return Err(ContractError::InvalidManifest(
                "acp session card dimensions must be > 0".into(),
            ));
        }
        Ok(())
    }
}

/// Compute the real outer `.acp-session-card` bounding box from content `w`/`h` and card chrome.
pub fn compute_acp_card_rendered_box(record: &AcpSessionCardRecord) -> RenderedBox {
    let chrome = compute_acp_card_chrome();
    RenderedBox {
        x: record.x,
        y: record.y,
        width: f64::from(record.w) + chrome.border_px,
        height: f64::from(record.h.max(140)) + chrome.total_height(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_cwd_basename_and_derives_title_across_platforms() {
        assert_eq!(
            extract_cwd_basename("/Users/hongan/Documents/super/runtimes/pulse-hub/"),
            "pulse-hub"
        );
        assert_eq!(extract_cwd_basename(r"C:\workspace\my-app\"), "my-app");
        assert_eq!(
            derive_default_acp_title("claude", "/tmp/pulse-hub"),
            "Claude Code · pulse-hub"
        );
        assert_eq!(
            derive_default_acp_title("opencode", r"D:\dev\api"),
            "OpenCode · api"
        );
    }

    #[test]
    fn round_trips_acp_status_strings() {
        for status in [
            AcpSessionStatus::Idle,
            AcpSessionStatus::Running,
            AcpSessionStatus::Waiting,
            AcpSessionStatus::Done,
            AcpSessionStatus::Error,
        ] {
            assert_eq!(AcpSessionStatus::parse(status.as_str()), Some(status));
        }
        assert_eq!(AcpSessionStatus::parse("unknown"), None);
    }

    #[test]
    fn normalizes_acp_permission_modes_and_interactive_flag() {
        assert_eq!(
            normalize_acp_permission_mode("ask"),
            Some(AcpPermissionMode::Ask)
        );
        assert_eq!(
            normalize_acp_permission_mode("interactive"),
            Some(AcpPermissionMode::Ask)
        );
        assert_eq!(
            normalize_acp_permission_mode("auto_allow"),
            Some(AcpPermissionMode::AutoSession)
        );
        assert_eq!(
            normalize_acp_permission_mode("auto_session"),
            Some(AcpPermissionMode::AutoSession)
        );
        assert_eq!(
            normalize_acp_permission_mode("auto"),
            Some(AcpPermissionMode::AutoSession)
        );
        assert_eq!(
            normalize_acp_permission_mode("plan"),
            Some(AcpPermissionMode::ReadOnly)
        );
        assert_eq!(
            normalize_acp_permission_mode("read-only"),
            Some(AcpPermissionMode::ReadOnly)
        );
        assert_eq!(normalize_acp_permission_mode("bogus"), None);
        assert!(acp_permission_mode_is_interactive(AcpPermissionMode::Ask));
        assert!(acp_permission_mode_is_interactive(
            AcpPermissionMode::ReadOnly
        ));
        assert!(!acp_permission_mode_is_interactive(
            AcpPermissionMode::AutoSession
        ));
    }

    #[test]
    fn round_trips_permission_modes_and_dedups_recent_cwds() {
        for mode in [
            AcpPermissionMode::Ask,
            AcpPermissionMode::AutoSession,
            AcpPermissionMode::ReadOnly,
        ] {
            assert_eq!(AcpPermissionMode::parse(mode.as_str()), Some(mode));
        }
        assert_eq!(AcpPermissionMode::parse("invalid"), None);
        assert!(!AcpPermissionMode::Ask.is_auto_allow());
        assert!(AcpPermissionMode::AutoSession.is_auto_allow());
        assert!(AcpPermissionMode::ReadOnly.is_read_only());

        let mut list = vec![];
        list = record_recent_cwd_list(list, "/tmp/alpha/", 3);
        list = record_recent_cwd_list(list, "/tmp/beta", 3);
        list = record_recent_cwd_list(list, "/tmp/gamma", 3);
        assert_eq!(list, vec!["/tmp/gamma", "/tmp/beta", "/tmp/alpha"]);

        // Re-adding existing entry promotes to front without duplicating
        list = record_recent_cwd_list(list, "/tmp/alpha", 3);
        assert_eq!(list, vec!["/tmp/alpha", "/tmp/gamma", "/tmp/beta"]);

        // Adding a 4th item evicts the oldest
        list = record_recent_cwd_list(list, "/tmp/delta", 3);
        assert_eq!(list, vec!["/tmp/delta", "/tmp/alpha", "/tmp/gamma"]);

        // Removing an entry strips trailing slashes cleanly
        list = remove_recent_cwd_list(list, "/tmp/alpha/");
        assert_eq!(list, vec!["/tmp/delta", "/tmp/gamma"]);
    }

    #[test]
    fn acp_session_record_defaults_pinned_to_false_when_omitted() {
        let parsed: AcpSessionCardRecord = serde_json::from_value(serde_json::json!({
            "sessionId": "acp-1",
            "title": "Claude · repo",
            "engine": "claude",
            "cwd": "/tmp/repo",
            "x": 60.0,
            "y": 80.0,
            "w": 360,
            "h": 280
        }))
        .expect("deserialize legacy acp record");
        assert!(!parsed.pinned);
        assert_eq!(parsed.system_prompt, None);

        let with_sys: AcpSessionCardRecord = serde_json::from_value(serde_json::json!({
            "sessionId": "acp-2",
            "title": "Codex · repo",
            "engine": "codex",
            "cwd": "/tmp/repo",
            "systemPrompt": "Act as a careful reviewer.",
            "x": 60.0,
            "y": 80.0,
            "w": 360,
            "h": 280
        }))
        .expect("deserialize acp record with systemPrompt");
        assert_eq!(
            with_sys.system_prompt.as_deref(),
            Some("Act as a careful reviewer.")
        );
    }

    #[test]
    fn strips_injected_context_and_summarizes_previews_safely() {
        let wrapped = "[Pulse Hub ACP Session Context]\n- activeCanvasId: focus\n- sessionId: acp-1\n\nUser request:   检查 PR 状态  ";
        assert_eq!(strip_injected_acp_prompt_context(wrapped), "检查 PR 状态");
        let with_system = "[Pulse Hub Context]\ncanvasId: c1 | activeCanvasId: c1 | sessionId: acp-2\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\n[System Prompt]\nAlways check tests first.\n\nUser request: Run CI check";
        assert_eq!(
            strip_injected_acp_prompt_context(with_system),
            "Run CI check"
        );
        let with_resumed = "[Pulse Hub Context]\ncanvasId: c1 | activeCanvasId: c1 | sessionId: acp-2\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, canvas_context, ui_ask.\n\n[System Prompt]\nAlways check tests first.\n\n[Resumed session context from earlier messages]\nUser: hi\n\n[Current user request]\nCheck logs again";
        assert_eq!(
            strip_injected_acp_prompt_context(with_resumed),
            "Check logs again"
        );
        let system_only = "[System Prompt]\nBe concise.\n\nUser request: Summarize diff";
        assert_eq!(
            strip_injected_acp_prompt_context(system_only),
            "Summarize diff"
        );
        assert_eq!(strip_injected_acp_prompt_context("普通问题"), "普通问题");
        assert_eq!(
            summarize_acp_preview("   hello \n\t world  ", 32).as_deref(),
            Some("hello world")
        );
        assert_eq!(
            summarize_acp_preview("你好世界和平", 4).as_deref(),
            Some("你好世…")
        );
        assert_eq!(summarize_acp_preview("   \n ", 10), None);
    }
}
