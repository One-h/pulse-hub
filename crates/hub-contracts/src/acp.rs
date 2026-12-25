use crate::canvas::default_canvas_id;
use crate::error::ContractError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub const ACP_DRAWER_SESSION_ID: &str = "acp-drawer";
pub const ACP_CARD_MIN_CONTENT_HEIGHT: u32 = 140;
pub const DEFAULT_ACP_CARD_WIDTH: u32 = 360;
pub const DEFAULT_ACP_CARD_HEIGHT: u32 = 440;
pub const ACP_OBSERVER_SESSION_PREFIX: &str = "acp-observer-";

pub fn is_acp_observer_session_id(session_id: &str) -> bool {
    session_id.trim().starts_with(ACP_OBSERVER_SESSION_PREFIX)
}
pub const DEFAULT_ACP_TIMELINE_WINDOW_LIMIT: usize = 80;
pub const MAX_ACP_TIMELINE_PAGE_LIMIT: usize = 200;
pub const DEFAULT_TOOL_DETAIL_MAX_BYTES: usize = 16 * 1024;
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

    /// Returns whether the permission mode requires interactive approval prompts.
    pub fn is_interactive(self) -> bool {
        !self.is_auto_allow()
    }

    /// Normalize flexible permission mode inputs (e.g. `ask`, `auto_allow`, `auto_session`, `plan`, `read_only`).
    pub fn parse_flexible(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" | "interactive" | "default" | "confirm" => Some(Self::Ask),
            "auto" | "auto_allow" | "auto-allow" | "auto_session" | "auto-session"
            | "autosession" | "allow_session" | "allow-session" | "bypass"
            | "bypasspermissions" => Some(Self::AutoSession),
            "plan" | "read_only" | "read-only" | "readonly" => Some(Self::ReadOnly),
            _ => None,
        }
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

fn floor_utf8_char_boundary(s: &str, index: usize) -> usize {
    if index >= s.len() {
        return s.len();
    }
    let mut i = index;
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_utf8_char_boundary(s: &str, index: usize) -> usize {
    if index >= s.len() {
        return s.len();
    }
    let mut i = index;
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

/// Truncate an oversized tool detail string to at most `max_bytes` UTF-8 bytes,
/// preserving head (~6/16) and tail (~10/16) portions on valid UTF-8 character boundaries
/// with a clear omission marker in between. Returns `None` when `raw.len() <= max_bytes`.
pub fn truncate_tool_detail_for_storage(raw: &str, max_bytes: usize) -> Option<String> {
    if raw.len() <= max_bytes {
        return None;
    }
    if max_bytes == 0 {
        return Some(String::new());
    }

    let total_chars = raw.chars().count();
    let est_marker = format!("\n\n… [已省略中间 {total_chars} 字符，保留首尾关键输出] …\n\n");
    if max_bytes <= est_marker.len() {
        let end = floor_utf8_char_boundary(raw, max_bytes);
        return Some(raw[..end].to_string());
    }

    let available = max_bytes - est_marker.len();
    let head_budget = (available.saturating_mul(6)) / 16;
    let tail_budget = available - head_budget;

    let head_end = floor_utf8_char_boundary(raw, head_budget);
    let tail_raw_start = raw.len().saturating_sub(tail_budget);
    let mut tail_start = ceil_utf8_char_boundary(raw, tail_raw_start);
    if tail_start < head_end {
        tail_start = head_end;
    }

    let omitted_chars = raw[head_end..tail_start].chars().count();
    if omitted_chars == 0 {
        let end = floor_utf8_char_boundary(raw, max_bytes);
        return Some(raw[..end].to_string());
    }

    let marker = format!("\n\n… [已省略中间 {omitted_chars} 字符，保留首尾关键输出] …\n\n");
    let mut out = String::with_capacity(head_end + marker.len() + (raw.len() - tail_start));
    out.push_str(&raw[..head_end]);
    out.push_str(&marker);
    out.push_str(&raw[tail_start..]);
    if out.len() > max_bytes {
        let end = floor_utf8_char_boundary(raw, max_bytes);
        return Some(raw[..end].to_string());
    }
    Some(out)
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

#[cfg(test)]
mod tests {
    use super::*;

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
            AcpPermissionMode::parse_flexible("ask"),
            Some(AcpPermissionMode::Ask)
        );
        assert_eq!(
            AcpPermissionMode::parse_flexible("interactive"),
            Some(AcpPermissionMode::Ask)
        );
        assert_eq!(
            AcpPermissionMode::parse_flexible("auto_allow"),
            Some(AcpPermissionMode::AutoSession)
        );
        assert_eq!(
            AcpPermissionMode::parse_flexible("auto_session"),
            Some(AcpPermissionMode::AutoSession)
        );
        assert_eq!(
            AcpPermissionMode::parse_flexible("auto"),
            Some(AcpPermissionMode::AutoSession)
        );
        assert_eq!(
            AcpPermissionMode::parse_flexible("plan"),
            Some(AcpPermissionMode::ReadOnly)
        );
        assert_eq!(
            AcpPermissionMode::parse_flexible("read-only"),
            Some(AcpPermissionMode::ReadOnly)
        );
        assert_eq!(AcpPermissionMode::parse_flexible("bogus"), None);
        assert!(AcpPermissionMode::Ask.is_interactive());
        assert!(AcpPermissionMode::ReadOnly.is_interactive());
        assert!(!AcpPermissionMode::AutoSession.is_interactive());
    }

    #[test]
    fn round_trips_permission_modes() {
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
    fn truncates_oversized_tool_detail_with_utf8_safety_and_head_tail_preservation() {
        assert_eq!(
            truncate_tool_detail_for_storage("short detail", DEFAULT_TOOL_DETAIL_MAX_BYTES),
            None
        );
        let exact = "a".repeat(DEFAULT_TOOL_DETAIL_MAX_BYTES);
        assert_eq!(
            truncate_tool_detail_for_storage(&exact, DEFAULT_TOOL_DETAIL_MAX_BYTES),
            None
        );

        let ascii_input = format!("HEAD_MARKER_{}_TAIL_MARKER", "x".repeat(200_000));
        let ascii_out =
            truncate_tool_detail_for_storage(&ascii_input, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                .expect("oversized ascii should truncate");
        assert!(ascii_out.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
        assert!(ascii_out.starts_with("HEAD_MARKER_"));
        assert!(ascii_out.ends_with("_TAIL_MARKER"));
        assert!(ascii_out.contains("已省略中间"));
        let ascii_marker_idx = ascii_out.find("已省略中间").expect("marker present");
        assert!(ascii_marker_idx > 5_000 && ascii_marker_idx < 7_000);

        let zh_input = format!(
            "开头标识_{}_结尾标识",
            "中文日志输出内容测试".repeat(10_000)
        );
        assert!(zh_input.len() > 200_000);
        let zh_out = truncate_tool_detail_for_storage(&zh_input, DEFAULT_TOOL_DETAIL_MAX_BYTES)
            .expect("oversized utf8 should truncate");
        assert!(zh_out.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
        assert!(zh_out.starts_with("开头标识_"));
        assert!(zh_out.ends_with("_结尾标识"));
        assert!(zh_out.contains("已省略中间"));

        let emoji_input = format!("🚀{}_🏁", "😀".repeat(6_000));
        let emoji_out =
            truncate_tool_detail_for_storage(&emoji_input, DEFAULT_TOOL_DETAIL_MAX_BYTES)
                .expect("oversized emoji should truncate");
        assert!(emoji_out.len() <= DEFAULT_TOOL_DETAIL_MAX_BYTES);
        assert!(emoji_out.starts_with('🚀'));
        assert!(emoji_out.ends_with('🏁'));

        for tiny in [0usize, 1, 5, 16] {
            let out = truncate_tool_detail_for_storage("你好世界😀abcdef", tiny)
                .expect("tiny cap truncates");
            assert!(out.len() <= tiny);
        }
    }
}
