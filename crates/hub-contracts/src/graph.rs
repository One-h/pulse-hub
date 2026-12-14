use crate::acp::AcpSessionCardRecord;
use crate::artifact::validate_artifact_source_url;
use crate::error::ContractError;
use crate::validation::contains_control_chars;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub const DEFAULT_GRAPH_BRANCH_ID: &str = "main";
pub const MAX_GRAPH_PATCH_OPS: usize = 64;
pub const MAX_GRAPH_TOTAL_OPS: usize = 2000;
pub const MAX_GRAPH_ID_LEN: usize = 128;
pub const MAX_GRAPH_BRANCH_ID_LEN: usize = 64;
pub const MAX_GRAPH_TITLE_LEN: usize = 200;
pub const MAX_GRAPH_SUMMARY_LEN: usize = 2000;
pub const MAX_GRAPH_EVIDENCE_LEN: usize = 4000;
pub const MAX_GRAPH_REASON_LEN: usize = 1000;
pub const MAX_GRAPH_NOTE_LEN: usize = 600;
pub const MAX_GRAPH_FILE_REF_LEN: usize = 1024;
pub const MAX_GRAPH_EDGE_LABEL_LEN: usize = 120;
pub const MAX_GRAPH_TAG_LEN: usize = 64;
pub const MAX_GRAPH_TAGS: usize = 16;
pub const MAX_GRAPH_BRANCH_TITLE_LEN: usize = 160;
pub const MAX_GRAPH_ACTOR_LEN: usize = 120;
pub const MAX_GRAPH_NODE_BLOCKS: usize = 12;
pub const MAX_GRAPH_NODE_TOTAL_BLOCKS: usize = 32;
pub const MAX_GRAPH_NODE_BLOCK_DEPTH: usize = 6;
pub const MAX_GRAPH_NODE_BLOCKS_BYTES: usize = 32_768;

/// Canonical list of all 18 SchemaCard Rich Block types supported in both `kind: "rich"` cards
/// and Living Graph rich nodes (`GraphNode.blocks`).
pub const RICH_BLOCK_TYPES: &[&str] = &[
    "kpi",
    "progress",
    "sparkline",
    "bar_chart",
    "status_grid",
    "table",
    "checklist",
    "timeline",
    "log",
    "callout",
    "flow",
    "sketch",
    "media_compare",
    "image",
    "markdown",
    "row",
    "grid",
    "tabs",
];

const SAFE_RASTER_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico",
];

const SAFE_DATA_IMAGE_PREFIXES: &[&str] = &[
    "data:image/png",
    "data:image/jpeg",
    "data:image/jpg",
    "data:image/gif",
    "data:image/webp",
    "data:image/avif",
    "data:image/bmp",
    "data:image/x-icon",
    "data:image/vnd.microsoft.icon",
];

const FORBIDDEN_HTML_TAGS: &[&str] = &[
    "script", "iframe", "object", "embed", "svg", "math", "style", "link", "meta", "base", "form",
    "input", "button", "textarea", "select", "img", "video", "audio", "source", "body", "html",
    "head", "div", "span", "p", "a", "table", "tr", "td", "th", "ul", "ol", "li", "h1", "h2", "h3",
    "h4", "h5", "h6", "pre", "code", "br", "hr", "details", "summary", "b", "i", "u", "strong",
    "em",
];

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum GraphNodeStatus {
    #[default]
    Exploring,
    Active,
    Verified,
    Rejected,
    Blocked,
    Decided,
}

impl GraphNodeStatus {
    pub const ALL: &'static [Self] = &[
        Self::Exploring,
        Self::Active,
        Self::Verified,
        Self::Rejected,
        Self::Blocked,
        Self::Decided,
    ];

    pub const ALL_STRS: &'static [&'static str] = &[
        Self::Exploring.as_str(),
        Self::Active.as_str(),
        Self::Verified.as_str(),
        Self::Rejected.as_str(),
        Self::Blocked.as_str(),
        Self::Decided.as_str(),
    ];

    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Exploring => "exploring",
            Self::Active => "active",
            Self::Verified => "verified",
            Self::Rejected => "rejected",
            Self::Blocked => "blocked",
            Self::Decided => "decided",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GraphEdgeKind {
    LeadsTo,
    Supports,
    Refutes,
    EvolvesTo,
    Spawns,
}

impl GraphEdgeKind {
    pub const ALL: &'static [Self] = &[
        Self::LeadsTo,
        Self::Supports,
        Self::Refutes,
        Self::EvolvesTo,
        Self::Spawns,
    ];

    pub const ALL_STRS: &'static [&'static str] = &[
        Self::LeadsTo.as_str(),
        Self::Supports.as_str(),
        Self::Refutes.as_str(),
        Self::EvolvesTo.as_str(),
        Self::Spawns.as_str(),
    ];

    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::LeadsTo => "leads_to",
            Self::Supports => "supports",
            Self::Refutes => "refutes",
            Self::EvolvesTo => "evolves_to",
            Self::Spawns => "spawns",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum GraphGroupTone {
    #[default]
    Default,
    Neutral,
    Accent,
    Info,
    Success,
    Warning,
    Danger,
    Muted,
}

impl GraphGroupTone {
    pub const ALL: &'static [Self] = &[
        Self::Default,
        Self::Neutral,
        Self::Accent,
        Self::Info,
        Self::Success,
        Self::Warning,
        Self::Danger,
        Self::Muted,
    ];

    pub const ALL_STRS: &'static [&'static str] = &[
        Self::Default.as_str(),
        Self::Neutral.as_str(),
        Self::Accent.as_str(),
        Self::Info.as_str(),
        Self::Success.as_str(),
        Self::Warning.as_str(),
        Self::Danger.as_str(),
        Self::Muted.as_str(),
    ];

    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Neutral => "neutral",
            Self::Accent => "accent",
            Self::Info => "info",
            Self::Success => "success",
            Self::Warning => "warning",
            Self::Danger => "danger",
            Self::Muted => "muted",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "default" => Some(Self::Default),
            "neutral" => Some(Self::Neutral),
            "accent" => Some(Self::Accent),
            "info" => Some(Self::Info),
            "success" => Some(Self::Success),
            "warning" => Some(Self::Warning),
            "danger" => Some(Self::Danger),
            "muted" => Some(Self::Muted),
            _ => None,
        }
    }
}

fn default_exploring_status() -> GraphNodeStatus {
    GraphNodeStatus::Exploring
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GraphOp {
    #[serde(rename_all = "camelCase")]
    UpsertGroup {
        id: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tone: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    AddNode {
        id: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        #[serde(default = "default_exploring_status")]
        status: GraphNodeStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        evidence: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        tags: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        blocks: Vec<serde_json::Value>,
    },
    #[serde(rename_all = "camelCase")]
    UpdateNode {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        status: Option<GraphNodeStatus>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        evidence: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        blocks: Option<Vec<serde_json::Value>>,
    },
    #[serde(rename_all = "camelCase")]
    AddEdge {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        from: String,
        to: String,
        kind: GraphEdgeKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    MarkMilestone {
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
    },
}

impl GraphOp {
    pub const ALL_OP_NAMES: &'static [&'static str] = &[
        "upsert_group",
        "add_node",
        "update_node",
        "add_edge",
        "mark_milestone",
    ];

    pub const fn op_name(&self) -> &'static str {
        match self {
            Self::UpsertGroup { .. } => "upsert_group",
            Self::AddNode { .. } => "add_node",
            Self::UpdateNode { .. } => "update_node",
            Self::AddEdge { .. } => "add_edge",
            Self::MarkMilestone { .. } => "mark_milestone",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphOpRecord {
    pub seq: u64,
    pub branch_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_seq: Option<u64>,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub op: GraphOp,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphBranchMeta {
    pub branch_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from_seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_session_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphGroup {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<String>,
    pub created_seq: u64,
    pub updated_seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphNodeHistoryEntry {
    pub seq: u64,
    pub branch_id: String,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<GraphNodeStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub status: GraphNodeStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<serde_json::Value>,
    pub created_seq: u64,
    pub updated_seq: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<GraphNodeHistoryEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    pub kind: GraphEdgeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub created_seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphMilestone {
    pub seq: u64,
    pub branch_id: String,
    pub ts: i64,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphProjection {
    pub artifact_id: String,
    pub branch_id: String,
    pub step_seq: u64,
    pub total_steps: u64,
    #[serde(default)]
    pub groups: Vec<GraphGroup>,
    #[serde(default)]
    pub nodes: Vec<GraphNode>,
    #[serde(default)]
    pub edges: Vec<GraphEdge>,
    #[serde(default)]
    pub milestones: Vec<GraphMilestone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_step: Option<GraphOpRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_node_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_edge_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_group_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphArtifactSnapshot {
    pub artifact_id: String,
    pub active_branch_id: String,
    #[serde(default)]
    pub branches: Vec<GraphBranchMeta>,
    #[serde(default)]
    pub ops_by_branch: HashMap<String, Vec<GraphOpRecord>>,
    pub projection: GraphProjection,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GraphForkResult {
    pub ok: bool,
    pub artifact_id: String,
    pub widget_id: String,
    pub branch: GraphBranchMeta,
    pub session: AcpSessionCardRecord,
    pub truncated_context: String,
}

fn contains_disallowed_multiline_control_chars(raw: &str) -> bool {
    raw.chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

/// Reject raw HTML tags, HTML comments, and dangerous URI schemes while allowing benign
/// technical comparisons such as `latency < 50ms` or `Vec<String>`.
pub fn contains_raw_html(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("<!--")
        || lower.contains("javascript:")
        || lower.contains("vbscript:")
        || lower.contains("data:text/html")
    {
        return true;
    }

    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let mut j = i + 1;
            if j < bytes.len() && bytes[j] == b'/' {
                j += 1;
            }
            let name_start = j;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'-') {
                j += 1;
            }
            if j > name_start {
                let tag = &lower[name_start..j];
                let after = bytes.get(j).copied();
                let boundary_ok = matches!(after, Some(b'>' | b'/' | b' ' | b'\t' | b'\n' | b'\r'));
                if boundary_ok && FORBIDDEN_HTML_TAGS.contains(&tag) {
                    if let Some(rel_close) = lower[j..].find('>') {
                        let _ = rel_close;
                        return true;
                    }
                }
            }
        }
        i += 1;
    }
    false
}

pub fn validate_graph_identifier(
    raw: &str,
    field: &str,
    max_len: usize,
) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > max_len
        || contains_control_chars(trimmed)
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':'))
    {
        return Err(ContractError::InvalidManifest(format!(
            "invalid graph {field} '{raw}' (must be 1..={max_len} ASCII identifier chars [a-zA-Z0-9._:-])"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn validate_graph_branch_id(raw: &str) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_GRAPH_BRANCH_ID_LEN
        || contains_control_chars(trimmed)
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(ContractError::InvalidManifest(format!(
            "invalid graph branchId '{raw}' (must be 1..={MAX_GRAPH_BRANCH_ID_LEN} ASCII chars [a-zA-Z0-9._-])"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn validate_graph_text(
    raw: &str,
    field: &str,
    max_len: usize,
    allow_newlines: bool,
) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ContractError::InvalidManifest(format!(
            "graph {field} cannot be empty"
        )));
    }
    if trimmed.chars().count() > max_len {
        return Err(ContractError::InvalidManifest(format!(
            "graph {field} exceeds maximum length of {max_len} chars"
        )));
    }
    let bad_ctrl = if allow_newlines {
        contains_disallowed_multiline_control_chars(trimmed)
    } else {
        contains_control_chars(trimmed)
    };
    if bad_ctrl {
        return Err(ContractError::InvalidManifest(format!(
            "graph {field} contains forbidden control characters"
        )));
    }
    if contains_raw_html(trimmed) {
        return Err(ContractError::InvalidManifest(format!(
            "graph {field} cannot contain raw HTML or script markup"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_graph_text(
    raw: Option<&str>,
    field: &str,
    max_len: usize,
    allow_newlines: bool,
) -> Result<Option<String>, ContractError> {
    match raw {
        None => Ok(None),
        Some(val) if val.trim().is_empty() => Ok(None),
        Some(val) => Ok(Some(validate_graph_text(
            val,
            field,
            max_len,
            allow_newlines,
        )?)),
    }
}

fn validate_group_tone(raw: Option<&str>) -> Result<Option<String>, ContractError> {
    let Some(tone) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match GraphGroupTone::parse(tone) {
        Some(parsed) => Ok(Some(parsed.as_str().to_string())),
        None => Err(ContractError::InvalidManifest(format!(
            "unsupported graph group tone '{tone}' (expected one of: {})",
            GraphGroupTone::ALL_STRS.join(", ")
        ))),
    }
}

fn has_safe_raster_ext(path_lower: &str) -> bool {
    SAFE_RASTER_EXTENSIONS
        .iter()
        .any(|ext| path_lower.ends_with(ext))
}

fn is_dangerous_svg_path(path_lower: &str) -> bool {
    path_lower.ends_with(".svg") || path_lower.ends_with(".svgz")
}

/// Validate a media `src` URL inside a Living Graph node `image` or `media_compare` block.
/// Mirrors `validateImageSource` in `src/components/schemaBlocks.ts`:
/// - Allows safe raster `data:image/*` (blocks `data:image/svg+xml`, `data:text/*`, HTML payloads)
/// - Allows safe `blob:` object URLs (`http(s)://`, `tauri://`, `null/`)
/// - Allows controlled local raster assets (`/assets/*`, `./assets/*`, `asset://localhost/*`)
/// - Allows valid `http://` / `https://` URLs via `validate_artifact_source_url` (blocking `.svg`/`.svgz`).
pub fn validate_graph_media_url(raw: &str, context: &str) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ContractError::InvalidManifest(format!(
            "{context} media src cannot be empty"
        )));
    }
    if contains_control_chars(trimmed) {
        return Err(ContractError::InvalidManifest(format!(
            "{context} media src contains forbidden control characters"
        )));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:") || lower.starts_with("vbscript:") {
        return Err(ContractError::InvalidManifest(format!(
            "{context} media src uses forbidden script URL scheme"
        )));
    }
    if lower.starts_with("data:") {
        if lower.starts_with("data:image/svg+xml") {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src blocks data:image/svg+xml"
            )));
        }
        let Some((header, payload)) = trimmed.split_once(',') else {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src has malformed data URL"
            )));
        };
        let header_lower = header.to_ascii_lowercase();
        let allowed_prefix = SAFE_DATA_IMAGE_PREFIXES.iter().any(|p| {
            header_lower == *p
                || header_lower
                    .strip_prefix(p)
                    .is_some_and(|rest| rest.starts_with(';'))
        });
        if !allowed_prefix {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src only allows raster data:image/* URLs"
            )));
        }
        if payload.is_empty() {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src has empty data:image payload"
            )));
        }
        if header_lower.ends_with(";base64") {
            if !payload.bytes().all(|b| {
                b.is_ascii_alphanumeric()
                    || matches!(b, b'+' | b'/' | b'=' | b' ' | b'\t' | b'\r' | b'\n')
            }) {
                return Err(ContractError::InvalidManifest(format!(
                    "{context} media src has invalid base64 payload"
                )));
            }
        } else if payload.contains('<') || payload.contains('>') {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src contains unsafe characters in data payload"
            )));
        }
        return Ok(trimmed.to_string());
    }

    if lower.starts_with("blob:") {
        let rest = &trimmed[5..];
        let rest_lower = rest.to_ascii_lowercase();
        let unsafe_chars = rest
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '`'));
        let valid_origin = rest_lower.starts_with("http://")
            || rest_lower.starts_with("https://")
            || rest_lower.starts_with("tauri://")
            || rest_lower.starts_with("null/");
        if rest.is_empty() || unsafe_chars || !valid_origin {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src has invalid blob URL"
            )));
        }
        return Ok(trimmed.to_string());
    }

    if trimmed.starts_with("/assets/") || trimmed.starts_with("./assets/") {
        let unsafe_chars = trimmed.chars().any(|c| {
            c.is_whitespace() || matches!(c, '\\' | '<' | '>' | '"' | '\'' | '`' | '?' | '#')
        });
        if trimmed.contains("..")
            || unsafe_chars
            || !has_safe_raster_ext(&lower)
            || is_dangerous_svg_path(&lower)
        {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src has unsafe or non-raster local asset path"
            )));
        }
        return Ok(trimmed.to_string());
    }

    if lower.starts_with("asset://localhost/") {
        let path_part = &lower["asset://localhost".len()..];
        let path_clean = path_part.split(['?', '#']).next().unwrap_or(path_part);
        if path_clean.contains("..")
            || path_clean.contains('\\')
            || !has_safe_raster_ext(path_clean)
            || is_dangerous_svg_path(path_clean)
        {
            return Err(ContractError::InvalidManifest(format!(
                "{context} media src has unsafe or non-raster asset:// path"
            )));
        }
        return Ok(trimmed.to_string());
    }

    let validated = validate_artifact_source_url(trimmed)?;
    let validated_lower = validated.to_ascii_lowercase();
    let without_scheme = validated_lower
        .split_once("://")
        .map_or(validated_lower.as_str(), |(_, rest)| rest);
    let path_only = without_scheme
        .split_once('/')
        .map_or("", |(_, p)| p)
        .split(['?', '#'])
        .next()
        .unwrap_or("");
    if is_dangerous_svg_path(path_only) {
        return Err(ContractError::InvalidManifest(format!(
            "{context} media src blocks remote SVG image URL"
        )));
    }
    Ok(validated)
}

pub fn normalize_callout_block(block: &mut serde_json::Value) {
    let Some(obj) = block.as_object_mut() else {
        return;
    };
    if let Some(detail) = obj
        .get("detail")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
    {
        obj.insert("detail".into(), serde_json::Value::String(detail));
        return;
    }
    for alias in ["text", "content", "body"] {
        if let Some(val) = obj
            .get(alias)
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
        {
            obj.insert("detail".into(), serde_json::Value::String(val));
            return;
        }
    }
}

fn normalize_graph_table_columns(columns: &mut Vec<serde_json::Value>) {
    let mut normalized = Vec::with_capacity(columns.len());
    for col in columns.drain(..) {
        match col {
            serde_json::Value::String(raw) => {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    normalized.push(serde_json::json!({
                        "key": trimmed,
                        "label": trimmed,
                    }));
                }
            }
            serde_json::Value::Object(mut rec) => {
                let key_opt = rec
                    .get("key")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let label_opt = rec
                    .get("label")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                match (key_opt, label_opt) {
                    (Some(k), None) => {
                        rec.insert("label".into(), serde_json::Value::String(k));
                    }
                    (None, Some(l)) => {
                        rec.insert("key".into(), serde_json::Value::String(l));
                    }
                    _ => {}
                }
                normalized.push(serde_json::Value::Object(rec));
            }
            other => normalized.push(other),
        }
    }
    *columns = normalized;
}

fn validate_and_normalize_single_graph_block(
    block: &mut serde_json::Value,
    context: &str,
    depth: usize,
    total_count: &mut usize,
) -> Result<(), ContractError> {
    if depth > MAX_GRAPH_NODE_BLOCK_DEPTH {
        return Err(ContractError::InvalidManifest(format!(
            "{context} exceeds max block nesting depth of {MAX_GRAPH_NODE_BLOCK_DEPTH}"
        )));
    }
    *total_count += 1;
    if *total_count > MAX_GRAPH_NODE_TOTAL_BLOCKS {
        return Err(ContractError::InvalidManifest(format!(
            "{context} exceeds max total nested blocks limit of {MAX_GRAPH_NODE_TOTAL_BLOCKS}"
        )));
    }

    let Some(obj) = block.as_object_mut() else {
        return Err(ContractError::InvalidManifest(format!(
            "{context} must be a JSON object"
        )));
    };

    let raw_block_type = obj
        .get("type")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ContractError::InvalidManifest(format!("{context} missing non-empty 'type' string"))
        })?;
    let block_type = crate::flow::normalize_rich_block_type_alias(raw_block_type).to_string();

    if !RICH_BLOCK_TYPES.contains(&block_type.as_str()) {
        return Err(ContractError::InvalidManifest(format!(
            "{context} has unsupported block type '{block_type}' (allowed: {})",
            RICH_BLOCK_TYPES.join(", ")
        )));
    }
    obj.insert("type".into(), serde_json::Value::String(block_type.clone()));

    if let Some(raw_id) = obj.get("id").filter(|v| !v.is_null()) {
        let id = raw_id
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ContractError::InvalidManifest(format!("{context} 'id' must be a non-empty string"))
            })?;
        if id.len() > MAX_GRAPH_ID_LEN || contains_control_chars(id) {
            return Err(ContractError::InvalidManifest(format!(
                "{context} 'id' exceeds {MAX_GRAPH_ID_LEN} chars or contains control characters"
            )));
        }
    }

    match block_type.as_str() {
        "table" => {
            if let Some(cols) = obj
                .get_mut("columns")
                .and_then(serde_json::Value::as_array_mut)
            {
                normalize_graph_table_columns(cols);
            }
        }
        "image" => {
            let src = obj
                .get("src")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| {
                    ContractError::InvalidManifest(format!(
                        "{context} (image) missing required string 'src'"
                    ))
                })?;
            let clean_src = validate_graph_media_url(src, context)?;
            obj.insert("src".into(), serde_json::Value::String(clean_src));
        }
        "media_compare" => {
            for endpoint_key in ["before", "after"] {
                if let Some(ep) = obj.get_mut(endpoint_key).filter(|v| !v.is_null()) {
                    let ep_obj = ep.as_object_mut().ok_or_else(|| {
                        ContractError::InvalidManifest(format!(
                            "{context} (media_compare.{endpoint_key}) must be an object"
                        ))
                    })?;
                    let src = ep_obj
                        .get("src")
                        .and_then(serde_json::Value::as_str)
                        .ok_or_else(|| {
                            ContractError::InvalidManifest(format!(
                                "{context} (media_compare.{endpoint_key}) missing string 'src'"
                            ))
                        })?;
                    let clean_src = validate_graph_media_url(
                        src,
                        &format!("{context}.media_compare.{endpoint_key}"),
                    )?;
                    ep_obj.insert("src".into(), serde_json::Value::String(clean_src));
                }
            }
            if let Some(items_val) = obj.get_mut("items").filter(|v| !v.is_null()) {
                let items = items_val.as_array_mut().ok_or_else(|| {
                    ContractError::InvalidManifest(format!(
                        "{context} (media_compare.items) must be an array"
                    ))
                })?;
                for (idx, item) in items.iter_mut().enumerate() {
                    let item_obj = item.as_object_mut().ok_or_else(|| {
                        ContractError::InvalidManifest(format!(
                            "{context}.items[{idx}] must be an object"
                        ))
                    })?;
                    let src = item_obj
                        .get("src")
                        .and_then(serde_json::Value::as_str)
                        .ok_or_else(|| {
                            ContractError::InvalidManifest(format!(
                                "{context}.items[{idx}] missing string 'src'"
                            ))
                        })?;
                    let clean_src =
                        validate_graph_media_url(src, &format!("{context}.items[{idx}]"))?;
                    item_obj.insert("src".into(), serde_json::Value::String(clean_src));
                }
            }
        }
        "row" | "grid" => {
            for key in ["children", "blocks"] {
                if let Some(val) = obj.get_mut(key).filter(|v| !v.is_null()) {
                    let arr = val.as_array_mut().ok_or_else(|| {
                        ContractError::InvalidManifest(format!(
                            "{context} ({block_type}.{key}) must be an array"
                        ))
                    })?;
                    for (idx, child) in arr.iter_mut().enumerate() {
                        validate_and_normalize_single_graph_block(
                            child,
                            &format!("{context}.{key}[{idx}]"),
                            depth + 1,
                            total_count,
                        )?;
                    }
                }
            }
        }
        "tabs" => {
            let tabs_val = obj.get_mut("tabs").ok_or_else(|| {
                ContractError::InvalidManifest(format!("{context} (tabs) missing 'tabs' array"))
            })?;
            let tabs_arr = tabs_val.as_array_mut().ok_or_else(|| {
                ContractError::InvalidManifest(format!("{context} (tabs) 'tabs' must be an array"))
            })?;
            for (t_idx, tab) in tabs_arr.iter_mut().enumerate() {
                let tab_obj = tab.as_object_mut().ok_or_else(|| {
                    ContractError::InvalidManifest(format!(
                        "{context}.tabs[{t_idx}] must be an object"
                    ))
                })?;
                let tab_id = tab_obj
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ContractError::InvalidManifest(format!(
                            "{context}.tabs[{t_idx}] missing non-empty 'id'"
                        ))
                    })?;
                if tab_id.len() > MAX_GRAPH_ID_LEN || contains_control_chars(tab_id) {
                    return Err(ContractError::InvalidManifest(format!(
                        "{context}.tabs[{t_idx}] has invalid 'id'"
                    )));
                }
                let tab_label = tab_obj
                    .get("label")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ContractError::InvalidManifest(format!(
                            "{context}.tabs[{t_idx}] missing non-empty 'label'"
                        ))
                    })?;
                if tab_label.len() > MAX_GRAPH_TITLE_LEN || contains_control_chars(tab_label) {
                    return Err(ContractError::InvalidManifest(format!(
                        "{context}.tabs[{t_idx}] has invalid 'label'"
                    )));
                }
                let tab_blocks = tab_obj
                    .get_mut("blocks")
                    .and_then(serde_json::Value::as_array_mut)
                    .ok_or_else(|| {
                        ContractError::InvalidManifest(format!(
                            "{context}.tabs[{t_idx}] missing 'blocks' array"
                        ))
                    })?;
                for (b_idx, child) in tab_blocks.iter_mut().enumerate() {
                    validate_and_normalize_single_graph_block(
                        child,
                        &format!("{context}.tabs[{t_idx}].blocks[{b_idx}]"),
                        depth + 1,
                        total_count,
                    )?;
                }
            }
        }
        "flow" => {
            crate::flow::validate_and_normalize_flow_block(block, context)?;
        }
        "sketch" => {
            crate::sketch::validate_and_normalize_sketch_block(block, context)?;
        }
        "callout" => {
            normalize_callout_block(block);
        }
        _ => {}
    }

    Ok(())
}

/// Validate and normalize an array of SchemaCard `blocks` embedded inside a Living Graph node.
/// Enforces block type allowlist, media URL safety, table column normalization, nesting depth,
/// block count, and total payload byte size limits.
pub fn validate_and_normalize_graph_node_blocks(
    raw_blocks: &[serde_json::Value],
    context: &str,
) -> Result<Vec<serde_json::Value>, ContractError> {
    if raw_blocks.is_empty() {
        return Ok(Vec::new());
    }
    if raw_blocks.len() > MAX_GRAPH_NODE_BLOCKS {
        return Err(ContractError::InvalidManifest(format!(
            "{context} exceeds maximum of {MAX_GRAPH_NODE_BLOCKS} top-level blocks (got {})",
            raw_blocks.len()
        )));
    }

    let mut normalized = raw_blocks.to_vec();
    let mut total_count = 0usize;
    for (idx, block) in normalized.iter_mut().enumerate() {
        validate_and_normalize_single_graph_block(
            block,
            &format!("{context}.blocks[{idx}]"),
            0,
            &mut total_count,
        )?;
    }

    let serialized_bytes = serde_json::to_vec(&normalized)
        .map_err(|e| ContractError::InvalidManifest(format!("{context} serialization error: {e}")))?
        .len();
    if serialized_bytes > MAX_GRAPH_NODE_BLOCKS_BYTES {
        return Err(ContractError::InvalidManifest(format!(
            "{context} blocks payload size ({serialized_bytes} B) exceeds maximum of {MAX_GRAPH_NODE_BLOCKS_BYTES} B"
        )));
    }

    Ok(normalized)
}

pub fn validate_and_normalize_graph_op(op: &GraphOp) -> Result<GraphOp, ContractError> {
    match op {
        GraphOp::UpsertGroup { id, title, tone } => Ok(GraphOp::UpsertGroup {
            id: validate_graph_identifier(id, "group.id", MAX_GRAPH_ID_LEN)?,
            title: validate_graph_text(title, "group.title", MAX_GRAPH_TITLE_LEN, false)?,
            tone: validate_group_tone(tone.as_deref())?,
        }),
        GraphOp::AddNode {
            id,
            title,
            summary,
            status,
            group_id,
            evidence,
            file_ref,
            url,
            session_id,
            tags,
            blocks,
        } => {
            if tags.len() > MAX_GRAPH_TAGS {
                return Err(ContractError::InvalidManifest(format!(
                    "graph node '{id}' exceeds maximum of {MAX_GRAPH_TAGS} tags"
                )));
            }
            let mut clean_tags = Vec::with_capacity(tags.len());
            let mut seen_tags = HashSet::new();
            for tag in tags {
                let clean = validate_graph_text(tag, "node.tags[]", MAX_GRAPH_TAG_LEN, false)?;
                if seen_tags.insert(clean.clone()) {
                    clean_tags.push(clean);
                }
            }
            let clean_url = match url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(raw_url) => Some(validate_artifact_source_url(raw_url)?),
                None => None,
            };
            let clean_group_id = match group_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                Some(gid) => Some(validate_graph_identifier(
                    gid,
                    "node.groupId",
                    MAX_GRAPH_ID_LEN,
                )?),
                None => None,
            };
            let clean_session_id = match session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(sid) => Some(validate_graph_identifier(
                    sid,
                    "node.sessionId",
                    MAX_GRAPH_ID_LEN,
                )?),
                None => None,
            };
            let clean_id = validate_graph_identifier(id, "node.id", MAX_GRAPH_ID_LEN)?;
            let clean_blocks = validate_and_normalize_graph_node_blocks(
                blocks,
                &format!("graph node '{clean_id}'"),
            )?;
            Ok(GraphOp::AddNode {
                id: clean_id,
                title: validate_graph_text(title, "node.title", MAX_GRAPH_TITLE_LEN, false)?,
                summary: validate_optional_graph_text(
                    summary.as_deref(),
                    "node.summary",
                    MAX_GRAPH_SUMMARY_LEN,
                    true,
                )?,
                status: *status,
                group_id: clean_group_id,
                evidence: validate_optional_graph_text(
                    evidence.as_deref(),
                    "node.evidence",
                    MAX_GRAPH_EVIDENCE_LEN,
                    true,
                )?,
                file_ref: validate_optional_graph_text(
                    file_ref.as_deref(),
                    "node.fileRef",
                    MAX_GRAPH_FILE_REF_LEN,
                    false,
                )?,
                url: clean_url,
                session_id: clean_session_id,
                tags: clean_tags,
                blocks: clean_blocks,
            })
        }
        GraphOp::UpdateNode {
            id,
            title,
            summary,
            status,
            group_id,
            evidence,
            file_ref,
            url,
            reason,
            blocks,
        } => {
            let clean_id = validate_graph_identifier(id, "update_node.id", MAX_GRAPH_ID_LEN)?;
            let clean_title = validate_optional_graph_text(
                title.as_deref(),
                "update_node.title",
                MAX_GRAPH_TITLE_LEN,
                false,
            )?;
            let clean_summary = validate_optional_graph_text(
                summary.as_deref(),
                "update_node.summary",
                MAX_GRAPH_SUMMARY_LEN,
                true,
            )?;
            let clean_group_id = match group_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                Some(gid) => Some(validate_graph_identifier(
                    gid,
                    "update_node.groupId",
                    MAX_GRAPH_ID_LEN,
                )?),
                None => None,
            };
            let clean_evidence = validate_optional_graph_text(
                evidence.as_deref(),
                "update_node.evidence",
                MAX_GRAPH_EVIDENCE_LEN,
                true,
            )?;
            let clean_file_ref = validate_optional_graph_text(
                file_ref.as_deref(),
                "update_node.fileRef",
                MAX_GRAPH_FILE_REF_LEN,
                false,
            )?;
            let clean_url = match url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(raw_url) => Some(validate_artifact_source_url(raw_url)?),
                None => None,
            };
            let clean_reason = validate_optional_graph_text(
                reason.as_deref(),
                "update_node.reason",
                MAX_GRAPH_REASON_LEN,
                true,
            )?;
            let clean_blocks = match blocks {
                Some(raw_blocks) => Some(validate_and_normalize_graph_node_blocks(
                    raw_blocks,
                    &format!("graph update_node '{clean_id}'"),
                )?),
                None => None,
            };

            if clean_title.is_none()
                && clean_summary.is_none()
                && status.is_none()
                && clean_group_id.is_none()
                && clean_evidence.is_none()
                && clean_file_ref.is_none()
                && clean_url.is_none()
                && clean_reason.is_none()
                && clean_blocks.is_none()
            {
                return Err(ContractError::InvalidManifest(format!(
                    "update_node '{clean_id}' must specify at least one field to update"
                )));
            }

            Ok(GraphOp::UpdateNode {
                id: clean_id,
                title: clean_title,
                summary: clean_summary,
                status: *status,
                group_id: clean_group_id,
                evidence: clean_evidence,
                file_ref: clean_file_ref,
                url: clean_url,
                reason: clean_reason,
                blocks: clean_blocks,
            })
        }
        GraphOp::AddEdge {
            id,
            from,
            to,
            kind,
            label,
        } => {
            let clean_from = validate_graph_identifier(from, "edge.from", MAX_GRAPH_ID_LEN)?;
            let clean_to = validate_graph_identifier(to, "edge.to", MAX_GRAPH_ID_LEN)?;
            if clean_from == clean_to {
                return Err(ContractError::InvalidManifest(format!(
                    "graph edge cannot self-loop on node '{clean_from}'"
                )));
            }
            let clean_id = match id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(raw_id) => Some(validate_graph_identifier(
                    raw_id,
                    "edge.id",
                    MAX_GRAPH_ID_LEN,
                )?),
                None => None,
            };
            Ok(GraphOp::AddEdge {
                id: clean_id,
                from: clean_from,
                to: clean_to,
                kind: *kind,
                label: validate_optional_graph_text(
                    label.as_deref(),
                    "edge.label",
                    MAX_GRAPH_EDGE_LABEL_LEN,
                    false,
                )?,
            })
        }
        GraphOp::MarkMilestone { title, summary } => Ok(GraphOp::MarkMilestone {
            title: validate_graph_text(title, "milestone.title", MAX_GRAPH_TITLE_LEN, false)?,
            summary: validate_optional_graph_text(
                summary.as_deref(),
                "milestone.summary",
                MAX_GRAPH_SUMMARY_LEN,
                true,
            )?,
        }),
    }
}

pub fn validate_graph_ops_batch(ops: &[GraphOp]) -> Result<Vec<GraphOp>, ContractError> {
    if ops.is_empty() {
        return Err(ContractError::InvalidManifest(
            "graph patch 'ops' must contain at least 1 operation".into(),
        ));
    }
    if ops.len() > MAX_GRAPH_PATCH_OPS {
        return Err(ContractError::InvalidManifest(format!(
            "graph patch 'ops' exceeds single-batch limit of {MAX_GRAPH_PATCH_OPS} operations"
        )));
    }
    ops.iter().map(validate_and_normalize_graph_op).collect()
}

/// Deterministic edge ID when `add_edge.id` is omitted.
pub fn derive_graph_edge_id(from: &str, to: &str, kind: GraphEdgeKind) -> String {
    format!("edge:{from}->{to}:{}", kind.as_str())
}

/// Pure deterministic projection of an ordered sequence of `GraphOpRecord`s up to optional `up_to_seq`.
pub fn project_graph_ops(
    artifact_id: &str,
    branch_id: &str,
    all_branch_ops: &[GraphOpRecord],
    up_to_seq: Option<u64>,
) -> GraphProjection {
    let total_steps = all_branch_ops.last().map_or(0, |r| r.seq);
    let cutoff = up_to_seq.unwrap_or(total_steps);

    let mut group_order: Vec<String> = Vec::new();
    let mut group_map: HashMap<String, GraphGroup> = HashMap::new();
    let mut node_order: Vec<String> = Vec::new();
    let mut node_map: HashMap<String, GraphNode> = HashMap::new();
    let mut edge_order: Vec<String> = Vec::new();
    let mut edge_map: HashMap<String, GraphEdge> = HashMap::new();
    let mut milestones: Vec<GraphMilestone> = Vec::new();

    let mut last_step: Option<GraphOpRecord> = None;
    let mut changed_node_ids: Vec<String> = Vec::new();
    let mut changed_edge_ids: Vec<String> = Vec::new();
    let mut changed_group_ids: Vec<String> = Vec::new();
    let mut applied_seq: u64 = 0;

    for record in all_branch_ops {
        if record.seq > cutoff {
            break;
        }
        applied_seq = record.seq;
        changed_node_ids.clear();
        changed_edge_ids.clear();
        changed_group_ids.clear();
        last_step = Some(record.clone());

        match &record.op {
            GraphOp::UpsertGroup { id, title, tone } => {
                if let Some(existing) = group_map.get_mut(id) {
                    existing.title = title.clone();
                    if tone.is_some() {
                        existing.tone = tone.clone();
                    }
                    existing.updated_seq = record.seq;
                } else {
                    group_order.push(id.clone());
                    group_map.insert(
                        id.clone(),
                        GraphGroup {
                            id: id.clone(),
                            title: title.clone(),
                            tone: tone.clone(),
                            created_seq: record.seq,
                            updated_seq: record.seq,
                        },
                    );
                }
                changed_group_ids.push(id.clone());
            }
            GraphOp::AddNode {
                id,
                title,
                summary,
                status,
                group_id,
                evidence,
                file_ref,
                url,
                session_id,
                tags,
                blocks,
            } => {
                let hist_entry = GraphNodeHistoryEntry {
                    seq: record.seq,
                    branch_id: record.branch_id.clone(),
                    ts: record.ts,
                    status: Some(*status),
                    title: Some(title.clone()),
                    summary: summary.clone(),
                    evidence: evidence.clone(),
                    reason: None,
                    actor: record.actor.clone(),
                    note: record.note.clone(),
                    blocks: (!blocks.is_empty()).then(|| blocks.clone()),
                };
                if let Some(existing) = node_map.get_mut(id) {
                    existing.title = title.clone();
                    if summary.is_some() {
                        existing.summary = summary.clone();
                    }
                    existing.status = *status;
                    if group_id.is_some() {
                        existing.group_id = group_id.clone();
                    }
                    if evidence.is_some() {
                        existing.evidence = evidence.clone();
                    }
                    if file_ref.is_some() {
                        existing.file_ref = file_ref.clone();
                    }
                    if url.is_some() {
                        existing.url = url.clone();
                    }
                    if session_id.is_some() {
                        existing.session_id = session_id.clone();
                    }
                    if !tags.is_empty() {
                        existing.tags = tags.clone();
                    }
                    if !blocks.is_empty() {
                        existing.blocks = blocks.clone();
                    }
                    existing.updated_seq = record.seq;
                    existing.history.push(hist_entry);
                } else {
                    node_order.push(id.clone());
                    node_map.insert(
                        id.clone(),
                        GraphNode {
                            id: id.clone(),
                            title: title.clone(),
                            summary: summary.clone(),
                            status: *status,
                            group_id: group_id.clone(),
                            evidence: evidence.clone(),
                            file_ref: file_ref.clone(),
                            url: url.clone(),
                            session_id: session_id.clone().or_else(|| record.session_id.clone()),
                            tags: tags.clone(),
                            blocks: blocks.clone(),
                            created_seq: record.seq,
                            updated_seq: record.seq,
                            history: vec![hist_entry],
                        },
                    );
                }
                changed_node_ids.push(id.clone());
            }
            GraphOp::UpdateNode {
                id,
                title,
                summary,
                status,
                group_id,
                evidence,
                file_ref,
                url,
                reason,
                blocks,
            } => {
                let hist_entry = GraphNodeHistoryEntry {
                    seq: record.seq,
                    branch_id: record.branch_id.clone(),
                    ts: record.ts,
                    status: *status,
                    title: title.clone(),
                    summary: summary.clone(),
                    evidence: evidence.clone(),
                    reason: reason.clone(),
                    actor: record.actor.clone(),
                    note: record.note.clone(),
                    blocks: blocks.clone(),
                };
                if let Some(existing) = node_map.get_mut(id) {
                    if let Some(t) = title {
                        existing.title = t.clone();
                    }
                    if let Some(s) = summary {
                        existing.summary = Some(s.clone());
                    }
                    if let Some(st) = status {
                        existing.status = *st;
                    }
                    if let Some(gid) = group_id {
                        existing.group_id = Some(gid.clone());
                    }
                    if let Some(ev) = evidence {
                        existing.evidence = Some(ev.clone());
                    }
                    if let Some(fr) = file_ref {
                        existing.file_ref = Some(fr.clone());
                    }
                    if let Some(u) = url {
                        existing.url = Some(u.clone());
                    }
                    if let Some(b) = blocks {
                        existing.blocks = b.clone();
                    }
                    existing.updated_seq = record.seq;
                    existing.history.push(hist_entry);
                } else {
                    node_order.push(id.clone());
                    node_map.insert(
                        id.clone(),
                        GraphNode {
                            id: id.clone(),
                            title: title.clone().unwrap_or_else(|| id.clone()),
                            summary: summary.clone(),
                            status: status.unwrap_or(GraphNodeStatus::Exploring),
                            group_id: group_id.clone(),
                            evidence: evidence.clone(),
                            file_ref: file_ref.clone(),
                            url: url.clone(),
                            session_id: record.session_id.clone(),
                            tags: Vec::new(),
                            blocks: blocks.clone().unwrap_or_default(),
                            created_seq: record.seq,
                            updated_seq: record.seq,
                            history: vec![hist_entry],
                        },
                    );
                }
                changed_node_ids.push(id.clone());
            }
            GraphOp::AddEdge {
                id,
                from,
                to,
                kind,
                label,
            } => {
                let edge_id = id
                    .clone()
                    .unwrap_or_else(|| derive_graph_edge_id(from, to, *kind));
                if let Some(existing) = edge_map.get_mut(&edge_id) {
                    existing.from = from.clone();
                    existing.to = to.clone();
                    existing.kind = *kind;
                    if label.is_some() {
                        existing.label = label.clone();
                    }
                } else {
                    edge_order.push(edge_id.clone());
                    edge_map.insert(
                        edge_id.clone(),
                        GraphEdge {
                            id: edge_id.clone(),
                            from: from.clone(),
                            to: to.clone(),
                            kind: *kind,
                            label: label.clone(),
                            created_seq: record.seq,
                        },
                    );
                }
                changed_edge_ids.push(edge_id);
            }
            GraphOp::MarkMilestone { title, summary } => {
                milestones.push(GraphMilestone {
                    seq: record.seq,
                    branch_id: record.branch_id.clone(),
                    ts: record.ts,
                    title: title.clone(),
                    summary: summary.clone(),
                    actor: record.actor.clone(),
                });
            }
        }
    }

    let groups = group_order
        .into_iter()
        .filter_map(|id| group_map.remove(&id))
        .collect();
    let nodes = node_order
        .into_iter()
        .filter_map(|id| node_map.remove(&id))
        .collect();
    let edges = edge_order
        .into_iter()
        .filter_map(|id| edge_map.remove(&id))
        .collect();

    GraphProjection {
        artifact_id: artifact_id.to_string(),
        branch_id: branch_id.to_string(),
        step_seq: applied_seq,
        total_steps,
        groups,
        nodes,
        edges,
        milestones,
        last_step,
        changed_node_ids,
        changed_edge_ids,
        changed_group_ids,
    }
}

/// Build a compact, strictly-truncated context snapshot for a forked ACP session.
/// Contains ONLY facts projected up to `Step K` (`<= from_seq`) and NEVER includes
/// any ops, nodes, or conclusions from `seq > from_seq`.
pub fn build_truncated_fork_context(
    projection: &GraphProjection,
    new_branch: &GraphBranchMeta,
    focus_node_id: Option<&str>,
    user_direction: &str,
) -> String {
    let from_branch = new_branch
        .forked_from_branch
        .as_deref()
        .unwrap_or(DEFAULT_GRAPH_BRANCH_ID);
    let from_seq = new_branch.forked_from_seq.unwrap_or(projection.step_seq);

    let mut lines: Vec<String> = Vec::new();
    lines.push(format!(
        "[Living Graph Fork Snapshot — artifactId: {} | branchId: {} | forked from {} @ Step {}]",
        projection.artifact_id, new_branch.branch_id, from_branch, from_seq
    ));
    lines.push(format!("Branch title: {}", new_branch.title));
    if let Some(focus_id) = focus_node_id {
        if let Some(node) = projection.nodes.iter().find(|n| n.id == focus_id) {
            lines.push(format!(
                "Focus node: {} ({}) [status: {}]",
                node.title,
                node.id,
                node.status.as_str()
            ));
        }
    }

    if !projection.groups.is_empty() {
        let group_list: Vec<String> = projection
            .groups
            .iter()
            .map(|g| format!("{} ({})", g.title, g.id))
            .collect();
        lines.push(format!("Groups: {}", group_list.join(", ")));
    }

    let mut active_nodes = Vec::new();
    let mut rejected_nodes = Vec::new();
    for node in &projection.nodes {
        let mut desc = format!(
            "- [{}] {} (`{}`)",
            node.status.as_str(),
            node.title,
            node.id
        );
        if let Some(ref s) = node.summary {
            desc.push_str(&format!(": {s}"));
        }
        if let Some(ref ev) = node.evidence {
            desc.push_str(&format!(" | evidence: {ev}"));
        }
        if let Some(ref fr) = node.file_ref {
            desc.push_str(&format!(" | ref: {fr}"));
        }
        if !node.blocks.is_empty() {
            let types: Vec<&str> = node
                .blocks
                .iter()
                .filter_map(|b| b.get("type").and_then(serde_json::Value::as_str))
                .collect();
            desc.push_str(&format!(
                " | blocks: {} ({})",
                node.blocks.len(),
                types.join(", ")
            ));
        }
        if node.status == GraphNodeStatus::Rejected {
            let reason = node.history.iter().rev().find_map(|h| h.reason.as_deref());
            if let Some(r) = reason {
                desc.push_str(&format!(" | rejected reason: {r}"));
            }
            rejected_nodes.push(desc);
        } else {
            active_nodes.push(desc);
        }
    }

    if !active_nodes.is_empty() {
        lines.push(format!("Known nodes up to Step {from_seq}:"));
        lines.extend(active_nodes);
    }
    if !rejected_nodes.is_empty() {
        lines.push(format!(
            "Already ruled-out / rejected paths up to Step {from_seq}:"
        ));
        lines.extend(rejected_nodes);
    }

    if !projection.edges.is_empty() {
        lines.push("Known relations:".into());
        for edge in &projection.edges {
            let label = edge
                .label
                .as_deref()
                .map(|l| format!(" ({l})"))
                .unwrap_or_default();
            lines.push(format!(
                "- {} --[{}]--> {}{}",
                edge.from,
                edge.kind.as_str(),
                edge.to,
                label
            ));
        }
    }

    if !projection.milestones.is_empty() {
        lines.push("Milestones:".into());
        for ms in &projection.milestones {
            lines.push(format!("- Step {}: {}", ms.seq, ms.title));
        }
    }

    lines.push(format!(
        "Instruction: Continue exploring this forked direction from Step {from_seq} (do not assume any unverified conclusions beyond Step {from_seq}). Append incremental updates to the graph using MCP tool `canvas_graph_patch` with artifactId=\"{}\" and branchId=\"{}\".",
        projection.artifact_id, new_branch.branch_id
    ));
    let clean_dir = user_direction.trim();
    if !clean_dir.is_empty() {
        lines.push(format!("New branch goal: {clean_dir}"));
    }

    lines.join("\n")
}

/// Build the persisted widget state JSON envelope for a Living Graph artifact card.
pub fn build_graph_widget_state(
    title: &str,
    summary: Option<&str>,
    source_path: Option<&str>,
    snapshot: &GraphArtifactSnapshot,
) -> serde_json::Value {
    let mut state = serde_json::Map::new();
    state.insert("title".into(), serde_json::json!(title));
    if let Some(sub) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        state.insert("subtitle".into(), serde_json::json!(sub));
    }
    state.insert("badge".into(), serde_json::json!("GRAPH"));
    state.insert("badgeTone".into(), serde_json::json!("accent"));
    state.insert(
        "graph".into(),
        serde_json::to_value(snapshot).unwrap_or(serde_json::Value::Null),
    );
    if let Some(path) = source_path.map(str::trim).filter(|s| !s.is_empty()) {
        state.insert("footer".into(), serde_json::json!(path));
    }
    serde_json::Value::Object(state)
}
