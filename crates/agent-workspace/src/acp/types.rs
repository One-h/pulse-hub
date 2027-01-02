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

fn truncate_compact_artifact_title(val: Value) -> Value {
    const MAX_COMPACT_TITLE_BYTES: usize = 256;
    if let Value::String(ref s) = val {
        if let Some(trimmed) =
            hub_contracts::acp::truncate_tool_detail_for_storage(s, MAX_COMPACT_TITLE_BYTES)
        {
            return Value::String(trimmed);
        }
    }
    val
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
        "appliedOps",
        "blockCount",
    ];
    let mut picked = serde_json::Map::new();
    for key in ARTIFACT_KEYS {
        if let Some(v) = obj.get(*key) {
            let next_v = if *key == "title" {
                truncate_compact_artifact_title(v.clone())
            } else {
                v.clone()
            };
            picked.insert((*key).to_string(), next_v);
        }
    }
    for wrapper_key in [
        "structuredContent",
        "arguments",
        "input",
        "result",
        "output",
    ] {
        if let Some(nested) = obj.get(wrapper_key).and_then(Value::as_object) {
            if let Some(compact_nested) = extract_compact_artifact_fields(nested) {
                let target_key = if wrapper_key == "input" {
                    "arguments"
                } else {
                    wrapper_key
                };
                if !picked.contains_key(target_key) {
                    picked.insert(target_key.into(), compact_nested);
                }
            }
        }
    }
    let has_artifact_id = picked.contains_key("widgetId")
        || picked.contains_key("artifactId")
        || picked.contains_key("structuredContent")
        || picked.contains_key("arguments")
        || picked.contains_key("result")
        || picked.contains_key("output");
    has_artifact_id.then_some(Value::Object(picked))
}

fn extract_compact_artifact_value(val: &Value) -> Option<Value> {
    val.as_object().and_then(extract_compact_artifact_fields)
}

fn utf8_floor(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn utf8_ceil(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

fn text_covered_by_detail(detail: &str, raw_text: &str) -> bool {
    let clean = raw_text.trim();
    if clean.is_empty() {
        return true;
    }
    if detail.contains(clean) {
        return true;
    }
    // When `detail` was previously head/tail truncated by `format_tool_detail`,
    // match trimmed head and tail anchors on UTF-8 char boundaries.
    if clean.len() >= 256 && detail.contains("已省略中间") {
        let head_end = utf8_floor(clean, 128);
        let tail_start = utf8_ceil(clean, clean.len().saturating_sub(128));
        if head_end > 0 && tail_start < clean.len() {
            let head = &clean[..head_end];
            let tail = &clean[tail_start..];
            return detail.contains(head) && detail.contains(tail);
        }
    }
    false
}

/// Returns true when `detail` already carries the content of `payload`, making a
/// separate copy of `payload` redundant for storage (excluding artifact metadata
/// which callers preserve separately via `extract_compact_artifact_value`).
fn raw_payload_covered_by_detail(detail: &str, payload: &Value) -> bool {
    if detail.trim().is_empty() {
        return false;
    }
    if let Some(s) = payload.as_str() {
        return text_covered_by_detail(detail, s);
    }
    if let Ok(pretty) = serde_json::to_string_pretty(payload) {
        if pretty == "{}" || pretty == "[]" || text_covered_by_detail(detail, &pretty) {
            return true;
        }
    }
    if let Ok(compact) = serde_json::to_string(payload) {
        if text_covered_by_detail(detail, &compact) {
            return true;
        }
    }
    // Recognize dominant text wrappers (e.g. `{ "stdout": "..." }` or MCP `{ "content": [{ "type": "text", "text": "..." }] }`)
    // only when every field is a known text wrapper and all non-empty text slices are covered by `detail`.
    if let Some(obj) = payload.as_object() {
        if obj.is_empty() {
            return true;
        }
        const TEXT_KEYS: &[&str] = &[
            "stdout", "stderr", "output", "content", "text", "result", "data",
        ];
        if obj.keys().all(|k| TEXT_KEYS.contains(&k.as_str())) {
            let mut saw_text = false;
            for (k, v) in obj {
                if k == "content" {
                    if let Some(arr) = v.as_array() {
                        for block in arr {
                            let Some(txt) = block
                                .pointer("/content/text")
                                .or_else(|| block.get("text"))
                                .and_then(Value::as_str)
                            else {
                                return false;
                            };
                            saw_text = true;
                            if !text_covered_by_detail(detail, txt) {
                                return false;
                            }
                        }
                        continue;
                    }
                }
                let Some(s) = v.as_str() else {
                    return false;
                };
                saw_text = true;
                if !text_covered_by_detail(detail, s) {
                    return false;
                }
            }
            return saw_text;
        }
    }
    false
}

fn json_byte_len(entry: &AcpTimelineEntry) -> usize {
    serde_json::to_string(entry).map(|s| s.len()).unwrap_or(0)
}

fn truncate_entry_detail_to_total_budget(entry: &mut AcpTimelineEntry, max_bytes: usize) -> bool {
    let Some(original) = entry.detail.clone() else {
        return false;
    };
    let cur_total = json_byte_len(entry);
    if cur_total <= max_bytes {
        return false;
    }
    let excess = cur_total - max_bytes;
    let mut budget = original.len().saturating_sub(excess);
    loop {
        let next = hub_contracts::acp::truncate_tool_detail_for_storage(&original, budget)
            .unwrap_or_else(|| original.clone());
        entry.detail = if next.is_empty() && budget == 0 {
            None
        } else {
            Some(next)
        };
        let next_total = json_byte_len(entry);
        if next_total <= max_bytes {
            return true;
        }
        if budget == 0 {
            entry.detail = None;
            return true;
        }
        let remaining_excess = next_total - max_bytes;
        budget = budget.saturating_sub(remaining_excess.max(1));
    }
}

fn shrink_payload_field_to_remaining_budget(
    entry: &mut AcpTimelineEntry,
    is_output: bool,
    max_bytes: usize,
) -> bool {
    let original = if is_output {
        entry.raw_output.take()
    } else {
        entry.raw_input.take()
    };
    let Some(val) = original else {
        return false;
    };
    let base_len = json_byte_len(entry);
    let field_overhead = 16; // key + quotes + colon + comma
    if base_len + field_overhead + 16 >= max_bytes {
        return true;
    }
    let mut budget = max_bytes - base_len - field_overhead;
    loop {
        let (candidate, _) = compact_tool_payload_for_storage(val.clone(), budget);
        if is_output {
            entry.raw_output = Some(candidate);
        } else {
            entry.raw_input = Some(candidate);
        }
        let total = json_byte_len(entry);
        if total <= max_bytes {
            return true;
        }
        if budget <= 16 {
            if is_output {
                entry.raw_output = None;
            } else {
                entry.raw_input = None;
            }
            return true;
        }
        let excess = total - max_bytes;
        budget = budget.saturating_sub(excess.max(1));
    }
}

/// Deduplicate redundant `raw_output` / `raw_input` against `detail` and strictly bound
/// the serialized JSON byte size of a `kind == Tool` timeline entry to `<= max_bytes`.
///
/// Preservation priority:
/// 1. Core metadata (`id`, `seq`, `kind`, `ts`, `toolCallId`, `title`, `status`, `toolKind`, `locations`)
/// 2. Compact artifact link metadata (`artifactId` / `widgetId` via `extract_compact_artifact_fields`)
/// 3. Head/tail truncated `detail`
/// 4. Non-redundant `raw_input` / `raw_output` (compacted to remaining budget or dropped if tight)
pub(super) fn enforce_tool_entry_storage_budget(
    entry: &mut AcpTimelineEntry,
    max_bytes: usize,
) -> bool {
    if entry.kind != AcpTimelineMessageKind::Tool {
        return false;
    }
    const LARGE_DUP_RAW_INPUT_BYTES: usize = 1024;
    let mut changed = false;

    // 1. Deduplicate raw_output when `detail` already carries its content (preserving artifact link fields).
    let raw_output_has_artifact = entry
        .raw_output
        .as_ref()
        .and_then(extract_compact_artifact_value)
        .is_some();
    if let Some(raw_out) = entry.raw_output.clone() {
        let compact_artifact = extract_compact_artifact_value(&raw_out);
        let covered = entry
            .detail
            .as_deref()
            .is_some_and(|d| raw_payload_covered_by_detail(d, &raw_out));
        let raw_out_len = serde_json::to_string(&raw_out)
            .map(|s| s.len())
            .unwrap_or(0);
        if covered {
            if entry.raw_output != compact_artifact {
                entry.raw_output = compact_artifact;
                changed = true;
            }
        } else if raw_out_len > max_bytes {
            if let Some(compact) = compact_artifact {
                if serde_json::to_string(&compact).is_ok_and(|s| s.len() <= max_bytes) {
                    entry.raw_output = Some(compact);
                    changed = true;
                }
            }
        }
    }

    // 2. Deduplicate oversized raw_input when `detail` already carries it (preserving artifact link fields).
    let raw_input_has_artifact = entry
        .raw_input
        .as_ref()
        .and_then(extract_compact_artifact_value)
        .is_some();
    if let Some(raw_in) = entry.raw_input.clone() {
        let compact_artifact = extract_compact_artifact_value(&raw_in);
        let raw_in_len = serde_json::to_string(&raw_in).map(|s| s.len()).unwrap_or(0);
        let covered_large = raw_in_len > LARGE_DUP_RAW_INPUT_BYTES
            && entry
                .detail
                .as_deref()
                .is_some_and(|d| raw_payload_covered_by_detail(d, &raw_in));
        if covered_large {
            if entry.raw_input != compact_artifact {
                entry.raw_input = compact_artifact;
                changed = true;
            }
        } else if raw_in_len > max_bytes {
            if let Some(compact) = compact_artifact {
                if serde_json::to_string(&compact).is_ok_and(|s| s.len() <= max_bytes) {
                    entry.raw_input = Some(compact);
                    changed = true;
                }
            }
        }
    }

    if json_byte_len(entry) <= max_bytes {
        return changed;
    }

    // 3. Total entry JSON still exceeds `max_bytes`: compact artifact payloads first,
    // then shed non-artifact large payloads and truncate `detail` to fit strictly.
    if let Some(ref raw_out) = entry.raw_output {
        if let Some(compact) = extract_compact_artifact_value(raw_out) {
            if entry.raw_output.as_ref() != Some(&compact) {
                entry.raw_output = Some(compact);
                changed = true;
            }
        }
    }
    if let Some(ref raw_in) = entry.raw_input {
        if let Some(compact) = extract_compact_artifact_value(raw_in) {
            if entry.raw_input.as_ref() != Some(&compact) {
                entry.raw_input = Some(compact);
                changed = true;
            }
        }
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }

    // Drop/shrink non-artifact raw_input before truncating detail (priority: metadata/artifact -> detail -> raw_input).
    if !raw_input_has_artifact && entry.raw_input.is_some() {
        let raw_in_len = entry
            .raw_input
            .as_ref()
            .and_then(|v| serde_json::to_string(v).ok())
            .map(|s| s.len())
            .unwrap_or(0);
        if raw_in_len > 512 || entry.detail.as_deref().is_some_and(|d| d.len() > 2048) {
            entry.raw_input = None;
            changed = true;
        }
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }

    // Handle non-artifact raw_output: when detail is small (e.g. "short summary"), keep head/tail of raw_output
    // within the remaining budget; when detail is substantial, prioritize detail and drop non-artifact raw_output.
    if !raw_output_has_artifact && entry.raw_output.is_some() {
        let detail_len = entry.detail.as_deref().map_or(0, str::len);
        if detail_len <= max_bytes / 4 {
            changed |= shrink_payload_field_to_remaining_budget(entry, true, max_bytes);
        } else {
            entry.raw_output = None;
            changed = true;
        }
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }

    // Trim detail against actual JSON byte length (accounting for JSON escaping overhead).
    changed |= truncate_entry_detail_to_total_budget(entry, max_bytes);
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }

    // Final safety passes for extreme cases (oversized non-artifact raw_input, locations, title, or artifact payloads).
    if !raw_input_has_artifact && entry.raw_input.take().is_some() {
        changed = true;
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }
    if !raw_output_has_artifact && entry.raw_output.take().is_some() {
        changed = true;
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }
    while !entry.locations.is_empty() && json_byte_len(entry) > max_bytes {
        entry.locations.pop();
        changed = true;
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }
    if entry.raw_input.take().is_some() {
        changed = true;
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }
    if entry.raw_output.take().is_some() {
        changed = true;
    }
    if json_byte_len(entry) <= max_bytes {
        return changed;
    }
    if let Some(title) = entry.title.take() {
        if let Some(trimmed) =
            hub_contracts::acp::truncate_tool_detail_for_storage(&title, max_bytes / 4)
        {
            entry.title = Some(trimmed);
            changed = true;
        } else {
            entry.title = Some(title);
        }
    }
    changed
}

/// Deep archival compaction for a `kind == Tool` row in an archived session or older than the
/// configured retention window. Truncates `detail` to `<= deep_detail_max_bytes` (default 1 KB),
/// strips redundant `raw_input` / `raw_output` while keeping compact artifact jump metadata
/// (`artifactId` / `widgetId`), and guarantees total JSON stays within `hard_max_bytes`.
pub(super) fn deep_compact_tool_entry_in_place(
    entry: &mut AcpTimelineEntry,
    deep_detail_max_bytes: usize,
    hard_max_bytes: usize,
) -> bool {
    if entry.kind != AcpTimelineMessageKind::Tool {
        return false;
    }
    let mut changed = false;

    if let Some(detail) = entry.detail.as_deref() {
        if let Some(trimmed) =
            hub_contracts::acp::truncate_tool_detail_for_storage(detail, deep_detail_max_bytes)
        {
            entry.detail = Some(trimmed);
            changed = true;
        }
    }

    if let Some(raw_in) = entry.raw_input.take() {
        let next = extract_compact_artifact_value(&raw_in);
        if next.as_ref() != Some(&raw_in) {
            changed = true;
        }
        entry.raw_input = next;
    }

    if let Some(raw_out) = entry.raw_output.take() {
        let next = extract_compact_artifact_value(&raw_out);
        if next.as_ref() != Some(&raw_out) {
            changed = true;
        }
        entry.raw_output = next;
    }

    changed |= enforce_tool_entry_storage_budget(entry, hard_max_bytes);
    changed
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
