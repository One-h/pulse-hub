use crate::acp::AcpSessionCardRecord;
use crate::artifact::validate_artifact_source_url;
use crate::blocks::RichBlock;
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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
        blocks: Vec<RichBlock>,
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
        blocks: Option<Vec<RichBlock>>,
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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
    pub blocks: Option<Vec<RichBlock>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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
    pub blocks: Vec<RichBlock>,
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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
pub(crate) fn contains_raw_html(raw: &str) -> bool {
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

fn validate_single_graph_block(
    block: &mut RichBlock,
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

    if let RichBlock::Unknown { raw } = block {
        let raw_type = raw
            .get("type")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("unknown");
        return Err(ContractError::InvalidManifest(format!(
            "{context} has unsupported block type '{raw_type}' (allowed: {})",
            RICH_BLOCK_TYPES.join(", ")
        )));
    }

    if let Some(id) = block.id() {
        if id.len() > MAX_GRAPH_ID_LEN || contains_control_chars(id) {
            return Err(ContractError::InvalidManifest(format!(
                "{context} 'id' exceeds {MAX_GRAPH_ID_LEN} chars or contains control characters"
            )));
        }
    }

    match block {
        RichBlock::Image(img) => {
            img.src = validate_graph_media_url(&img.src, context)?;
        }
        RichBlock::MediaCompare(mc) => {
            if let Some(ref mut before) = mc.before {
                before.src = validate_graph_media_url(
                    &before.src,
                    &format!("{context}.media_compare.before"),
                )?;
            }
            if let Some(ref mut after) = mc.after {
                after.src = validate_graph_media_url(
                    &after.src,
                    &format!("{context}.media_compare.after"),
                )?;
            }
            if let Some(ref mut items) = mc.items {
                for (idx, item) in items.iter_mut().enumerate() {
                    item.src =
                        validate_graph_media_url(&item.src, &format!("{context}.items[{idx}]"))?;
                }
            }
        }
        RichBlock::Row(row) => {
            for (idx, child) in row.children.iter_mut().enumerate() {
                validate_single_graph_block(
                    child,
                    &format!("{context}.children[{idx}]"),
                    depth + 1,
                    total_count,
                )?;
            }
        }
        RichBlock::Grid(grid) => {
            for (idx, child) in grid.children.iter_mut().enumerate() {
                validate_single_graph_block(
                    child,
                    &format!("{context}.children[{idx}]"),
                    depth + 1,
                    total_count,
                )?;
            }
        }
        RichBlock::Tabs(tabs) => {
            for (t_idx, tab) in tabs.tabs.iter_mut().enumerate() {
                let tab_id = tab.id.trim();
                if tab_id.is_empty()
                    || tab_id.len() > MAX_GRAPH_ID_LEN
                    || contains_control_chars(tab_id)
                {
                    return Err(ContractError::InvalidManifest(format!(
                        "{context}.tabs[{t_idx}] has invalid 'id'"
                    )));
                }
                let tab_label = tab.label.trim();
                if tab_label.is_empty()
                    || tab_label.len() > MAX_GRAPH_TITLE_LEN
                    || contains_control_chars(tab_label)
                {
                    return Err(ContractError::InvalidManifest(format!(
                        "{context}.tabs[{t_idx}] has invalid 'label'"
                    )));
                }
                for (b_idx, child) in tab.blocks.iter_mut().enumerate() {
                    validate_single_graph_block(
                        child,
                        &format!("{context}.tabs[{t_idx}].blocks[{b_idx}]"),
                        depth + 1,
                        total_count,
                    )?;
                }
            }
        }
        _ => {}
    }

    Ok(())
}

/// Validate an array of strongly-typed `RichBlock`s embedded inside a Living Graph node.
/// Enforces block type allowlist, media URL safety, nesting depth, block count, and total payload byte size limits.
pub fn validate_graph_node_blocks(
    raw_blocks: &[RichBlock],
    context: &str,
) -> Result<Vec<RichBlock>, ContractError> {
    if raw_blocks.is_empty() {
        return Ok(Vec::new());
    }
    if raw_blocks.len() > MAX_GRAPH_NODE_BLOCKS {
        return Err(ContractError::InvalidManifest(format!(
            "{context} exceeds maximum of {MAX_GRAPH_NODE_BLOCKS} top-level blocks (got {})",
            raw_blocks.len()
        )));
    }

    let mut validated = raw_blocks.to_vec();
    let mut total_count = 0usize;
    for (idx, block) in validated.iter_mut().enumerate() {
        validate_single_graph_block(
            block,
            &format!("{context}.blocks[{idx}]"),
            0,
            &mut total_count,
        )?;
    }

    let serialized_bytes = serde_json::to_vec(&validated)
        .map_err(|e| ContractError::InvalidManifest(format!("{context} serialization error: {e}")))?
        .len();
    if serialized_bytes > MAX_GRAPH_NODE_BLOCKS_BYTES {
        return Err(ContractError::InvalidManifest(format!(
            "{context} blocks payload size ({serialized_bytes} B) exceeds maximum of {MAX_GRAPH_NODE_BLOCKS_BYTES} B"
        )));
    }

    Ok(validated)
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
            let clean_blocks =
                validate_graph_node_blocks(blocks, &format!("graph node '{clean_id}'"))?;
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
                Some(raw_blocks) => Some(validate_graph_node_blocks(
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_html_detector_rejects_tags_but_allows_math_and_generics() {
        assert!(contains_raw_html("<script>alert(1)</script>"));
        assert!(contains_raw_html("<img src=x onerror=alert(1)>"));
        assert!(contains_raw_html("<a href=\"https://example.com\">x</a>"));
        assert!(!contains_raw_html("P95 latency < 50ms and queue > 10"));
        assert!(!contains_raw_html("Vec<String> buffer check"));
    }
}
