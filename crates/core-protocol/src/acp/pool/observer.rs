use super::super::host::AcpHostKey;
use super::super::prompts::{build_observer_incremental_prompt, build_observer_system_prompt};
use super::super::protocol::{detect_available_agents, resolve_agent_command_for_engine};
use super::super::session::AcpSessionClient;
use super::super::types::{
    AcpClientOptions, AcpEngineCapabilitiesProbe, AcpError, AcpEvent, AcpSessionEvent,
    ACP_DRAWER_SESSION_ID,
};
use super::AcpSessionPool;
use core_bus::{
    normalize_engine_id, redact_sensitive_string, sanitize_context_value, EventBus, StateStore,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Notify};
use tracing::{debug, warn};
use widget_pkg::{
    detect_system_locale, is_acp_observer_session_id, AcpPermissionMode, AcpSessionStatus,
    AcpTimelineEntry, AcpTimelineMessageKind, CanvasObserverSettings, ResolvedLocale,
    WidgetArtifactKind, ACP_OBSERVER_SESSION_PREFIX,
};

const OBSERVER_EVENT_BATCH_THRESHOLD: u32 = 4;
const OBSERVER_PROMPT_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_OBSERVER_SKETCH_SHAPE_IDS: usize = 6;
const MAX_OBSERVER_SUMMARY_TOP_BLOCKS: usize = 10;
const MAX_OBSERVER_SUMMARY_FADED_BLOCKS: usize = 6;

pub const OBSERVER_DELIVER_AUTHOR: &str = "acp:canvas_deliver:observer";
pub const OBSERVER_BOARD_ARTIFACT_PREFIX: &str = "observer-";
pub const OBSERVER_GRAPH_ARTIFACT_PREFIX: &str = "observer-graph-";

pub const MAX_OBSERVER_DELTA_CHARS: usize = 24_000;
pub const OBSERVER_ROTATION_CHAR_THRESHOLD: usize = 180_000;
const MAX_FINAL_ANSWER_CHARS: usize = 20_000;
const MAX_INTERMEDIATE_ASSISTANT_CHARS: usize = 4_000;
const MAX_USER_CHARS: usize = 800;
const MAX_THOUGHT_CHARS: usize = 900;
const MAX_TOOL_OUTPUT_CHARS: usize = 1_600;
const MAX_TOOL_INPUT_CHARS: usize = 300;
const MAX_ERROR_CHARS: usize = 1_600;
const MAX_PERMISSION_CHARS: usize = 300;
const OMITTED_ACTIVITY_MARKER: &str = "… earlier activity left out …";

pub(crate) fn collect_sketch_summary_tags_recursive(
    blocks: &[Value],
    depth: usize,
    anon_idx: &mut usize,
    secret_plaintexts: &[String],
    out: &mut Vec<String>,
) {
    if depth > 16 {
        return;
    }
    for block in blocks {
        let Some(obj) = block.as_object() else {
            continue;
        };
        let block_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
        if block_type == "sketch" {
            let idx = *anon_idx;
            *anon_idx += 1;
            let raw_block_id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    if idx == 0 {
                        "sketch-main".to_string()
                    } else {
                        format!("sketch-{}", idx + 1)
                    }
                });
            let clean_block_id = redact_sensitive_string(&raw_block_id, secret_plaintexts);

            let mut shape_ids: Vec<String> = Vec::new();
            if let Some(shapes) = obj.get("shapes").and_then(Value::as_array) {
                for shape in shapes {
                    let Some(so) = shape.as_object() else {
                        continue;
                    };
                    let kind = so
                        .get("kind")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .map(str::to_ascii_lowercase)
                        .unwrap_or_default();
                    if matches!(kind.as_str(), "arrow" | "line" | "curve") {
                        continue;
                    }
                    if let Some(sid) = so
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        shape_ids.push(redact_sensitive_string(sid, secret_plaintexts));
                    }
                }
            }
            let start = shape_ids
                .len()
                .saturating_sub(MAX_OBSERVER_SKETCH_SHAPE_IDS);
            let tail = &shape_ids[start..];
            if tail.is_empty() {
                out.push(format!("[sketch blockId=\"{clean_block_id}\"]"));
            } else {
                out.push(format!(
                    "[sketch blockId=\"{clean_block_id}\" shapes=\"{}\"]",
                    tail.join(",")
                ));
            }
            continue;
        }

        for key in ["children", "blocks"] {
            if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                collect_sketch_summary_tags_recursive(
                    arr,
                    depth + 1,
                    anon_idx,
                    secret_plaintexts,
                    out,
                );
            }
        }
        if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
            for tab in tabs {
                if let Some(tab_blocks) = tab
                    .as_object()
                    .and_then(|t| t.get("blocks"))
                    .and_then(Value::as_array)
                {
                    collect_sketch_summary_tags_recursive(
                        tab_blocks,
                        depth + 1,
                        anon_idx,
                        secret_plaintexts,
                        out,
                    );
                }
            }
        }
    }
}

pub(crate) fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Deterministically normalize `raw` into a slug-safe artifact ID suffix matching
/// `tools_deliver::sanitize_artifact_slug` (max 72 chars, lowercase ASCII `[a-z0-9_.-]`).
pub(crate) fn normalize_artifact_slug_lossy(
    raw: &str,
    empty_fallback: impl FnOnce(&str) -> String,
) -> String {
    let trimmed = raw.trim();
    let mut slug = String::with_capacity(trimmed.len());
    let mut prev_dash = false;
    for ch in trimmed.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' {
            slug.push(lower);
            prev_dash = false;
        } else if lower == '.' || lower == '-' {
            if !slug.is_empty() && !prev_dash {
                slug.push(lower);
                prev_dash = lower == '-';
            }
        } else if !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }

    let trimmed_slug = slug.trim_matches(|c| c == '-' || c == '.').to_string();
    if trimmed_slug.is_empty() {
        return empty_fallback(trimmed);
    }
    if trimmed_slug.len() > 72 {
        let hash = fnv1a_64_hex(trimmed);
        return format!("{}-{}", &trimmed_slug[..56], &hash[..8]);
    }
    trimmed_slug
}

/// Canonical single whiteboard `artifactId` locked for a sidecar observer attached to
/// `main_session_id` (e.g. `observer-<main_session_id>`, slug-normalized).
pub fn canonical_observer_board_artifact_id(main_session_id: &str) -> String {
    let sid_slug = normalize_artifact_slug_lossy(main_session_id, |raw| {
        if raw.is_empty() {
            "session".to_string()
        } else {
            format!("s-{}", &fnv1a_64_hex(raw)[..8])
        }
    });
    let combined = format!("{OBSERVER_BOARD_ARTIFACT_PREFIX}{sid_slug}");
    normalize_artifact_slug_lossy(&combined, |_| {
        format!("{OBSERVER_BOARD_ARTIFACT_PREFIX}session")
    })
}

/// Canonical single Living Graph `artifactId` locked for a sidecar observer attached to
/// `main_session_id` (e.g. `observer-graph-<main_session_id>`, slug-normalized).
pub fn canonical_observer_graph_artifact_id(main_session_id: &str) -> String {
    let sid_slug = normalize_artifact_slug_lossy(main_session_id, |raw| {
        if raw.is_empty() {
            "session".to_string()
        } else {
            format!("s-{}", &fnv1a_64_hex(raw)[..8])
        }
    });
    let combined = format!("{OBSERVER_GRAPH_ARTIFACT_PREFIX}{sid_slug}");
    normalize_artifact_slug_lossy(&combined, |_| {
        format!("{OBSERVER_GRAPH_ARTIFACT_PREFIX}session")
    })
}

/// Collect top-level block summaries (`fadeable` active blocks with IDs, plus already-`faded` IDs)
/// for the canonical observer board so subsequent turns can precisely `update_block(faded: true)`.
pub(crate) fn collect_top_level_fade_summary(
    blocks: &[Value],
    secret_plaintexts: &[String],
) -> (Vec<String>, Vec<String>) {
    let mut fadeable = Vec::new();
    let mut faded = Vec::new();
    for block in blocks {
        let Some(obj) = block.as_object() else {
            continue;
        };
        let Some(raw_id) = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let clean_id = truncate_chars(&redact_sensitive_string(raw_id, secret_plaintexts), 40);
        let btype = obj
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("block");
        let is_faded = obj.get("faded").and_then(Value::as_bool) == Some(true);
        if is_faded {
            faded.push(clean_id);
        } else {
            fadeable.push(format!("{clean_id}({btype})"));
        }
    }
    (fadeable, faded)
}

fn format_compact_id_list(items: &[String], max_items: usize) -> String {
    if items.len() <= max_items {
        return items.join(",");
    }
    let start = items.len().saturating_sub(max_items);
    format!("+{} earlier,{}", start, items[start..].join(","))
}

/// Build the compact existing-artifacts summary passed to the sidecar observer prompt,
/// pinning the session's canonical observer board (and graph) at the top with fadeable top-level
/// `blockId`s and `sketch` `blockId`/`shapeId`s, distinct from main-session formal deliverables.
pub fn build_existing_artifacts_summary_for_session(
    store: &StateStore,
    main_session_id: &str,
    secret_plaintexts: &[String],
) -> String {
    let canonical_board_id = canonical_observer_board_artifact_id(main_session_id);
    let canonical_graph_id = canonical_observer_graph_artifact_id(main_session_id);

    let mut observer_boards: Vec<String> = Vec::new();
    let mut observer_graphs: Vec<String> = Vec::new();
    let mut main_artifacts: Vec<String> = Vec::new();

    for pkg in store.list_widgets().unwrap_or_default() {
        let Some(art) = pkg.manifest.artifact else {
            continue;
        };
        if art.archived_at.is_some() || art.source_session_id.as_deref() != Some(main_session_id) {
            continue;
        }
        let clean_title = redact_sensitive_string(&pkg.manifest.name, secret_plaintexts);
        let is_observer_authored = pkg.manifest.author == OBSERVER_DELIVER_AUTHOR;
        let is_canonical_board = art.kind == WidgetArtifactKind::Rich
            && (art.artifact_id == canonical_board_id || is_observer_authored);
        let is_canonical_graph = art.kind == WidgetArtifactKind::Graph
            && (art.artifact_id == canonical_graph_id || is_observer_authored);

        let mut sketch_tags = Vec::new();
        let mut fadeable_blocks = Vec::new();
        let mut faded_blocks = Vec::new();
        if let Ok(Some(st)) = store.get_widget_state(&pkg.manifest.id) {
            if let Some(arr) = st.state.get("blocks").and_then(Value::as_array) {
                let mut anon_idx = 0usize;
                collect_sketch_summary_tags_recursive(
                    arr,
                    0,
                    &mut anon_idx,
                    secret_plaintexts,
                    &mut sketch_tags,
                );
                if is_canonical_board {
                    (fadeable_blocks, faded_blocks) =
                        collect_top_level_fade_summary(arr, secret_plaintexts);
                }
            }
        }
        let sketch_suffix = if sketch_tags.is_empty() {
            String::new()
        } else {
            format!(" {}", sketch_tags.join(" "))
        };

        if is_canonical_board {
            let fadeable_suffix = if fadeable_blocks.is_empty() {
                String::new()
            } else {
                format!(
                    " fadeableBlockIds=[{}]",
                    format_compact_id_list(&fadeable_blocks, MAX_OBSERVER_SUMMARY_TOP_BLOCKS)
                )
            };
            let faded_suffix = if faded_blocks.is_empty() {
                String::new()
            } else {
                format!(
                    " fadedBlockIds=[{}]",
                    format_compact_id_list(&faded_blocks, MAX_OBSERVER_SUMMARY_FADED_BLOCKS)
                )
            };
            observer_boards.push(format!(
                "- [CANONICAL OBSERVER BOARD] artifactId=\"{}\" kind={} title=\"{}\" v{}{}{}{}",
                art.artifact_id,
                art.kind.as_str(),
                truncate_chars(&clean_title, 80),
                art.version,
                fadeable_suffix,
                faded_suffix,
                sketch_suffix
            ));
        } else if is_canonical_graph {
            observer_graphs.push(format!(
                "- [CANONICAL OBSERVER GRAPH] artifactId=\"{}\" kind={} title=\"{}\" v{}",
                art.artifact_id,
                art.kind.as_str(),
                truncate_chars(&clean_title, 80),
                art.version
            ));
        } else {
            main_artifacts.push(format!(
                "- [MAIN SESSION ARTIFACT] artifactId=\"{}\" kind={} title=\"{}\" v{}{}",
                art.artifact_id,
                art.kind.as_str(),
                truncate_chars(&clean_title, 80),
                art.version,
                sketch_suffix
            ));
        }
    }

    let mut ordered =
        Vec::with_capacity(observer_boards.len() + observer_graphs.len() + main_artifacts.len());
    ordered.extend(observer_boards);
    ordered.extend(observer_graphs);
    ordered.extend(main_artifacts);
    ordered.join("\n")
}

struct ActiveObserverClient {
    client: Arc<AcpSessionClient>,
    host_key: AcpHostKey,
    engine: String,
    model: Option<String>,
    thought_level: Option<String>,
    initialized_system_prompt: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TailSignature {
    seq: u64,
    text_len: usize,
    status: Option<String>,
    has_output: bool,
}

impl TailSignature {
    fn from_entry(entry: &AcpTimelineEntry) -> Self {
        let text_len = entry.text.as_ref().map(String::len).unwrap_or(0)
            + entry.detail.as_ref().map(String::len).unwrap_or(0);
        Self {
            seq: entry.seq,
            text_len,
            status: entry.status.clone(),
            has_output: entry.raw_output.is_some(),
        }
    }
}

struct MainSessionObserverState {
    observer_session_id: String,
    last_observed_seq: u64,
    last_observed_tail_sig: Option<TailSignature>,
    turn_generation: u64,
    turn_base_seq: u64,
    turn_active: bool,
    turn_started_at: Option<Instant>,
    turn_tool_call_ids: HashSet<String>,
    turn_tool_call_count: u32,
    turn_has_thought: bool,
    turn_last_thought_len: usize,
    events_since_last_refresh: u32,
    activated_this_turn: bool,
    updates_this_turn: u32,
    last_refresh_at: Option<Instant>,
    terminal_flushed_this_turn: bool,
    terminal_sleep_dispatched: bool,
    cumulative_prompt_chars: usize,
    rotation_count: u32,
    pending_rotation: bool,
    observer_status: String,
    last_error: Option<String>,
    resolved_engine: Option<String>,
    resolved_model: Option<String>,
    active_client: Option<ActiveObserverClient>,
    timer_running: bool,
    timer_wake: Arc<Notify>,
    dispatch_lock: Arc<Mutex<()>>,
}

impl MainSessionObserverState {
    fn new(main_session_id: &str) -> Self {
        Self {
            observer_session_id: format!("{ACP_OBSERVER_SESSION_PREFIX}{main_session_id}"),
            last_observed_seq: 0,
            last_observed_tail_sig: None,
            turn_generation: 0,
            turn_base_seq: 0,
            turn_active: false,
            turn_started_at: None,
            turn_tool_call_ids: HashSet::new(),
            turn_tool_call_count: 0,
            turn_has_thought: false,
            turn_last_thought_len: 0,
            events_since_last_refresh: 0,
            activated_this_turn: false,
            updates_this_turn: 0,
            last_refresh_at: None,
            terminal_flushed_this_turn: false,
            terminal_sleep_dispatched: false,
            cumulative_prompt_chars: 0,
            rotation_count: 0,
            pending_rotation: false,
            observer_status: "idle".to_string(),
            last_error: None,
            resolved_engine: None,
            resolved_model: None,
            active_client: None,
            timer_running: false,
            timer_wake: Arc::new(Notify::new()),
            dispatch_lock: Arc::new(Mutex::new(())),
        }
    }

    fn reset_turn(&mut self, base_seq: u64) {
        self.turn_generation = self.turn_generation.wrapping_add(1);
        self.turn_base_seq = base_seq;
        self.turn_active = true;
        self.turn_started_at = Some(Instant::now());
        self.turn_tool_call_ids.clear();
        self.turn_tool_call_count = 0;
        self.turn_has_thought = false;
        self.turn_last_thought_len = 0;
        self.events_since_last_refresh = 0;
        self.activated_this_turn = false;
        self.updates_this_turn = 0;
        self.last_refresh_at = None;
        self.terminal_flushed_this_turn = false;
        self.terminal_sleep_dispatched = false;
        // Never re-send entries from prior turns when a new turn starts.
        if self.last_observed_seq < base_seq {
            self.last_observed_seq = base_seq;
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpObserverSessionStatusSnapshot {
    pub session_id: String,
    pub observer_session_id: String,
    pub status: String,
    pub paused: bool,
    pub last_observed_seq: u64,
    pub updates_this_turn: u32,
    pub engine: Option<String>,
    pub model: Option<String>,
    pub last_error: Option<String>,
    pub cumulative_prompt_chars: usize,
    pub estimated_tokens: usize,
    pub rotation_count: u32,
    pub pending_rotation: bool,
}

#[derive(Default)]
pub(super) struct SidecarObserverManager {
    states: StdMutex<HashMap<String, MainSessionObserverState>>,
    shutdown: AtomicBool,
    rotation_char_threshold_override: AtomicUsize,
}

impl SidecarObserverManager {
    fn rotation_char_threshold(&self) -> usize {
        let custom = self.rotation_char_threshold_override.load(Ordering::SeqCst);
        if custom > 0 {
            custom
        } else {
            OBSERVER_ROTATION_CHAR_THRESHOLD
        }
    }
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let prefix: String = collapsed
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    format!("{prefix}…")
}

fn slice_head_tail_bytes(
    text: &str,
    total_chars: usize,
    head_chars: usize,
    tail_chars: usize,
) -> (&str, &str) {
    let head_end = if head_chars == 0 {
        0
    } else {
        text.char_indices()
            .nth(head_chars)
            .map(|(idx, _)| idx)
            .unwrap_or(text.len())
    };
    let tail_start = if tail_chars == 0 {
        text.len()
    } else {
        let skip = total_chars.saturating_sub(tail_chars);
        text.char_indices()
            .nth(skip)
            .map(|(idx, _)| idx)
            .unwrap_or(text.len())
    };
    (&text[..head_end], &text[tail_start..])
}

/// Shorten `text` to fit within `max_chars` while preserving original newline structure
/// and keeping the first ~35% plus an omission marker (with exact omitted char count)
/// plus the last ~65% so trailing errors, test summaries, and conclusions are retained.
pub fn shorten_head_tail(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let total_chars = text.chars().count();
    if total_chars <= max_chars {
        return text.to_string();
    }
    let max_digits = total_chars.to_string().len();
    // Marker template: "\n… (<digits> chars omitted) …\n" (22 fixed chars + digits).
    let marker_reserve = 22 + max_digits;
    if max_chars <= 36 || max_chars <= marker_reserve + 4 {
        let avail = max_chars.saturating_sub(1);
        let head_chars = (avail * 35) / 100;
        let tail_chars = avail.saturating_sub(head_chars);
        let (head, tail) = slice_head_tail_bytes(text, total_chars, head_chars, tail_chars);
        return format!("{head}…{tail}");
    }

    let content_budget = max_chars - marker_reserve;
    let head_chars = ((content_budget * 35) + 50) / 100;
    let head_chars = head_chars.clamp(1, content_budget.saturating_sub(1));
    let tail_chars = content_budget - head_chars;
    let omitted = total_chars.saturating_sub(head_chars + tail_chars);
    let (head, tail) = slice_head_tail_bytes(text, total_chars, head_chars, tail_chars);
    format!("{head}\n… ({omitted} chars omitted) …\n{tail}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ObserverNoteTier {
    MustKeep,
    Story,
    Activity,
}

struct FormattedObserverItem {
    text: String,
    char_len: usize,
    tier: ObserverNoteTier,
    is_final_answer: bool,
}

impl FormattedObserverItem {
    fn new(text: String, tier: ObserverNoteTier, is_final_answer: bool) -> Self {
        let char_len = text.chars().count();
        Self {
            text,
            char_len,
            tier,
            is_final_answer,
        }
    }
}

fn is_silent_write_tool(title: &str, tool_kind: Option<&str>) -> bool {
    let title_lower = title.trim().to_ascii_lowercase();
    let kind_lower = tool_kind.unwrap_or_default().trim().to_ascii_lowercase();
    let looks_like_exec = matches!(
        kind_lower.as_str(),
        "execute" | "bash" | "shell" | "terminal"
    ) || ["bash", "shell", "exec", "terminal", "run_command"]
        .iter()
        .any(|kw| title_lower.contains(kw));
    if looks_like_exec {
        return false;
    }

    let primary_token = title_lower
        .split(|c: char| c.is_whitespace() || matches!(c, ':' | '(' | '[' | ','))
        .next()
        .unwrap_or_default();
    let base_name = primary_token
        .rsplit(['/', '.'])
        .next()
        .unwrap_or(primary_token);

    if matches!(
        base_name,
        "write_file"
            | "edit_file"
            | "edit"
            | "write"
            | "todowrite"
            | "todo_write"
            | "multiedit"
            | "multi_edit"
            | "notebookedit"
            | "notebook_edit"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content"
            | "apply_patch"
            | "create_file"
            | "save_file"
    ) {
        return true;
    }

    if [
        "write_file",
        "edit_file",
        "todowrite",
        "write_to_file",
        "replace_file_content",
        "apply_patch",
    ]
    .iter()
    .any(|name| title_lower.contains(name))
    {
        return true;
    }

    matches!(kind_lower.as_str(), "edit" | "write")
}

fn is_tool_completed_success(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "completed" | "done" | "success" | "succeeded" | "ok"
    )
}

fn is_visual_artifact_tool(title: &str, locations: &[String]) -> bool {
    let lower = title.trim().to_ascii_lowercase();
    if ["canvas_deliver", "canvas_rich_patch", "canvas_graph_patch"]
        .iter()
        .any(|name| lower.contains(name))
    {
        return true;
    }
    locations.iter().any(|loc| {
        let p = loc.trim().to_ascii_lowercase();
        [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".html"]
            .iter()
            .any(|ext| p.ends_with(ext))
    })
}

fn format_sanitized_json_value(val: &Value, secret_plaintexts: &[String]) -> String {
    let empty_schema = json!({});
    let sanitized = sanitize_context_value(&empty_schema, val, secret_plaintexts);
    match sanitized {
        Value::Null => String::new(),
        Value::String(s) => s.trim().to_string(),
        Value::Object(ref map) if map.is_empty() => String::new(),
        other => serde_json::to_string(&other).unwrap_or_default(),
    }
}

fn extract_silent_tool_target(
    raw_input: Option<&Value>,
    locations: &[String],
    secret_plaintexts: &[String],
) -> Option<String> {
    let empty_schema = json!({});
    if let Some(Value::Object(map)) = raw_input {
        for key in ["path", "file_path", "filePath", "target_file", "targetFile"] {
            if let Some(Value::String(s)) = map.get(key) {
                let sanitized = sanitize_context_value(
                    &empty_schema,
                    &Value::String(s.clone()),
                    secret_plaintexts,
                );
                if let Value::String(clean) = sanitized {
                    let trimmed = clean.trim();
                    if !trimmed.is_empty() {
                        return Some(shorten_head_tail(trimmed, 160));
                    }
                }
            }
        }
    }
    locations
        .first()
        .map(|s| redact_sensitive_string(s.trim(), secret_plaintexts))
        .filter(|s| !s.is_empty())
        .map(|s| shorten_head_tail(&s, 160))
}

fn format_observer_entry_item(
    entry: &AcpTimelineEntry,
    is_final_answer: bool,
    secret_plaintexts: &[String],
) -> Option<FormattedObserverItem> {
    let redact = |s: &str| redact_sensitive_string(s, secret_plaintexts);
    match entry.kind {
        AcpTimelineMessageKind::User => {
            let clean = entry
                .text
                .as_deref()
                .map(widget_pkg::strip_injected_acp_prompt_context)
                .unwrap_or_default();
            let trimmed = clean.trim();
            if trimmed.is_empty() {
                return None;
            }
            let body = shorten_head_tail(&redact(trimmed), MAX_USER_CHARS);
            let text = if body.contains('\n') {
                format!("[seq={} User]\n{body}", entry.seq)
            } else {
                format!("[seq={} User] {body}", entry.seq)
            };
            Some(FormattedObserverItem::new(
                text,
                ObserverNoteTier::Story,
                false,
            ))
        }
        AcpTimelineMessageKind::Thought => {
            let raw = entry.text.as_deref()?.trim();
            if raw.is_empty() {
                return None;
            }
            let body = shorten_head_tail(&redact(raw), MAX_THOUGHT_CHARS);
            let text = if body.contains('\n') {
                format!("[seq={} Thought]\n{body}", entry.seq)
            } else {
                format!("[seq={} Thought] {body}", entry.seq)
            };
            Some(FormattedObserverItem::new(
                text,
                ObserverNoteTier::Activity,
                false,
            ))
        }
        AcpTimelineMessageKind::Tool => {
            let title = entry
                .title
                .as_deref()
                .map(redact)
                .unwrap_or_else(|| "tool".to_string());
            let status = entry.status.as_deref().unwrap_or("running");
            let silent_success = is_silent_write_tool(&title, entry.tool_kind.as_deref())
                && is_tool_completed_success(status);
            let tier = if is_visual_artifact_tool(&title, &entry.locations) {
                ObserverNoteTier::Story
            } else {
                ObserverNoteTier::Activity
            };

            let mut line = format!("[seq={} Tool: {} ({})]", entry.seq, title, status);
            if silent_success {
                if let Some(target) = extract_silent_tool_target(
                    entry.raw_input.as_ref(),
                    &entry.locations,
                    secret_plaintexts,
                ) {
                    line.push_str(&format!(" target={target}"));
                }
                return Some(FormattedObserverItem::new(line, tier, false));
            }

            if let Some(ref input) = entry.raw_input {
                let input_str = format_sanitized_json_value(input, secret_plaintexts);
                if !input_str.is_empty() {
                    let compact_input = shorten_head_tail(&input_str, MAX_TOOL_INPUT_CHARS);
                    line.push_str(&format!(" input={compact_input}"));
                }
            }
            if let Some(ref output) = entry.raw_output {
                let out_str = format_sanitized_json_value(output, secret_plaintexts);
                if !out_str.is_empty() {
                    let trimmed_out = shorten_head_tail(&out_str, MAX_TOOL_OUTPUT_CHARS);
                    if trimmed_out.contains('\n') {
                        line.push_str(&format!("\noutput=\n{trimmed_out}"));
                    } else {
                        line.push_str(&format!(" output={trimmed_out}"));
                    }
                }
            } else if let Some(ref detail) = entry.detail {
                let clean = detail.trim();
                if !clean.is_empty() {
                    let trimmed_detail = shorten_head_tail(&redact(clean), MAX_TOOL_OUTPUT_CHARS);
                    if trimmed_detail.contains('\n') {
                        line.push_str(&format!("\ndetail=\n{trimmed_detail}"));
                    } else {
                        line.push_str(&format!(" detail={trimmed_detail}"));
                    }
                }
            } else if let Some(ref err_sum) = entry.error_summary {
                let clean = err_sum.trim();
                if !clean.is_empty() {
                    let trimmed_err = shorten_head_tail(&redact(clean), MAX_TOOL_OUTPUT_CHARS);
                    line.push_str(&format!(" error={trimmed_err}"));
                }
            }
            Some(FormattedObserverItem::new(line, tier, false))
        }
        AcpTimelineMessageKind::Assistant => {
            let raw = entry.text.as_deref()?.trim();
            if raw.is_empty() {
                return None;
            }
            let redacted = redact(raw);
            if is_final_answer {
                let body = shorten_head_tail(&redacted, MAX_FINAL_ANSWER_CHARS);
                let text = format!("[seq={} Assistant] [FINAL ANSWER]\n{body}", entry.seq);
                Some(FormattedObserverItem::new(
                    text,
                    ObserverNoteTier::MustKeep,
                    true,
                ))
            } else {
                let body = shorten_head_tail(&redacted, MAX_INTERMEDIATE_ASSISTANT_CHARS);
                let text = if body.contains('\n') {
                    format!("[seq={} Assistant]\n{body}", entry.seq)
                } else {
                    format!("[seq={} Assistant] {body}", entry.seq)
                };
                Some(FormattedObserverItem::new(
                    text,
                    ObserverNoteTier::Story,
                    false,
                ))
            }
        }
        AcpTimelineMessageKind::Permission => {
            let title = entry
                .title
                .as_deref()
                .map(redact)
                .unwrap_or_else(|| "permission".to_string());
            let status = entry.status.as_deref().unwrap_or("pending");
            let text = shorten_head_tail(
                &format!("[seq={} Permission: {} ({})]", entry.seq, title, status),
                MAX_PERMISSION_CHARS,
            );
            Some(FormattedObserverItem::new(
                text,
                ObserverNoteTier::Activity,
                false,
            ))
        }
        AcpTimelineMessageKind::Error => {
            let msg = entry
                .error_summary
                .as_deref()
                .or(entry.detail.as_deref())
                .or(entry.text.as_deref())
                .unwrap_or("error");
            let body = shorten_head_tail(&redact(msg.trim()), MAX_ERROR_CHARS);
            let text = if body.contains('\n') {
                format!("[seq={} Error]\n{body}", entry.seq)
            } else {
                format!("[seq={} Error] {body}", entry.seq)
            };
            Some(FormattedObserverItem::new(
                text,
                ObserverNoteTier::MustKeep,
                false,
            ))
        }
    }
}

fn rendered_char_count(items: &[FormattedObserverItem], keep: &[bool]) -> usize {
    let marker_len = OMITTED_ACTIVITY_MARKER.chars().count();
    let mut parts_count = 0usize;
    let mut total_chars = 0usize;
    let mut in_omitted_gap = false;

    for (item, &is_kept) in items.iter().zip(keep.iter()) {
        if is_kept {
            if in_omitted_gap {
                parts_count += 1;
                total_chars += marker_len;
                in_omitted_gap = false;
            }
            parts_count += 1;
            total_chars += item.char_len;
        } else {
            in_omitted_gap = true;
        }
    }
    if in_omitted_gap {
        parts_count += 1;
        total_chars += marker_len;
    }
    if parts_count <= 1 {
        total_chars
    } else {
        total_chars + (parts_count - 1) * 2
    }
}

fn render_kept_items(items: &[FormattedObserverItem], keep: &[bool]) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let mut in_omitted_gap = false;
    for (item, &is_kept) in items.iter().zip(keep.iter()) {
        if is_kept {
            if in_omitted_gap {
                parts.push(OMITTED_ACTIVITY_MARKER);
                in_omitted_gap = false;
            }
            parts.push(item.text.as_str());
        } else {
            in_omitted_gap = true;
        }
    }
    if in_omitted_gap {
        parts.push(OMITTED_ACTIVITY_MARKER);
    }
    parts.join("\n\n")
}

/// Format and redact a batch of timeline entries for the sidecar visual observer,
/// enforcing `MAX_OBSERVER_DELTA_CHARS` (24,000) via 3-tier priority budgeting.
pub fn format_observer_delta_entries(
    entries: &[AcpTimelineEntry],
    is_terminal: bool,
    secret_plaintexts: &[String],
) -> String {
    format_observer_delta_entries_with_budget(
        entries,
        is_terminal,
        secret_plaintexts,
        MAX_OBSERVER_DELTA_CHARS,
    )
}

/// Format and redact a batch of timeline entries for the sidecar visual observer with an
/// explicit total character budget `max_chars`.
pub fn format_observer_delta_entries_with_budget(
    entries: &[AcpTimelineEntry],
    is_terminal: bool,
    secret_plaintexts: &[String],
    max_chars: usize,
) -> String {
    let final_assistant_idx = if is_terminal {
        entries.iter().rposition(|entry| {
            entry.kind == AcpTimelineMessageKind::Assistant
                && entry.text.as_deref().is_some_and(|t| !t.trim().is_empty())
        })
    } else {
        None
    };

    let items: Vec<FormattedObserverItem> = entries
        .iter()
        .enumerate()
        .filter_map(|(idx, entry)| {
            format_observer_entry_item(entry, Some(idx) == final_assistant_idx, secret_plaintexts)
        })
        .collect();

    if items.is_empty() || max_chars == 0 {
        return String::new();
    }

    let all_keep = vec![true; items.len()];
    if rendered_char_count(&items, &all_keep) <= max_chars {
        return render_kept_items(&items, &all_keep);
    }

    let mut keep = vec![false; items.len()];

    // Tier 1 (100% must-keep): FINAL ANSWER first, then Error entries (newest to oldest).
    for (idx, item) in items.iter().enumerate() {
        if item.is_final_answer {
            keep[idx] = true;
        }
    }
    for idx in (0..items.len()).rev() {
        if items[idx].tier == ObserverNoteTier::MustKeep && !items[idx].is_final_answer {
            keep[idx] = true;
            if rendered_char_count(&items, &keep) > max_chars {
                keep[idx] = false;
            }
        }
    }

    let tier1_used = rendered_char_count(&items, &keep);
    let remaining = max_chars.saturating_sub(tier1_used);
    let tier2_priority_cap = tier1_used.saturating_add(remaining / 2).min(max_chars);

    // Tier 2 (priority half of remaining budget): User prompts, intermediate Assistant replies, visual hints.
    for idx in (0..items.len()).rev() {
        if items[idx].tier == ObserverNoteTier::Story {
            keep[idx] = true;
            let len = rendered_char_count(&items, &keep);
            if len > tier2_priority_cap || len > max_chars {
                keep[idx] = false;
            }
        }
    }

    // Tier 3 (remaining budget for newest activity): keep contiguous tail of Thought / Tool / Permission.
    for idx in (0..items.len()).rev() {
        if items[idx].tier == ObserverNoteTier::Activity {
            keep[idx] = true;
            if rendered_char_count(&items, &keep) > max_chars {
                keep[idx] = false;
                break;
            }
        }
    }

    // Reclaim any unused leftover capacity for older Tier 2 story entries if Tier 3 used less than its half.
    for idx in (0..items.len()).rev() {
        if items[idx].tier == ObserverNoteTier::Story && !keep[idx] {
            keep[idx] = true;
            if rendered_char_count(&items, &keep) > max_chars {
                keep[idx] = false;
            }
        }
    }

    render_kept_items(&items, &keep)
}

fn should_skip_session(session_id: &str) -> bool {
    session_id == ACP_DRAWER_SESSION_ID || is_acp_observer_session_id(session_id)
}

fn is_terminal_status(status: AcpSessionStatus) -> bool {
    matches!(
        status,
        AcpSessionStatus::Done | AcpSessionStatus::Waiting | AcpSessionStatus::Error
    )
}

impl SidecarObserverManager {
    pub(super) async fn sleep_all(&self) {
        let clients: Vec<Arc<AcpSessionClient>> = if let Ok(mut guard) = self.states.lock() {
            guard
                .values_mut()
                .filter_map(|st| {
                    st.turn_active = false;
                    st.observer_status = "idle".to_string();
                    st.timer_wake.notify_waiters();
                    st.active_client.take().map(|c| c.client)
                })
                .collect()
        } else {
            Vec::new()
        };
        for client in clients {
            client.detach().await;
        }
    }

    pub(super) fn shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let clients: Vec<Arc<AcpSessionClient>> = if let Ok(mut guard) = self.states.lock() {
            guard
                .drain()
                .filter_map(|(_, mut st)| {
                    st.timer_wake.notify_waiters();
                    st.active_client.take().map(|c| c.client)
                })
                .collect()
        } else {
            Vec::new()
        };
        if !clients.is_empty() {
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn(async move {
                    for client in clients {
                        client.detach().await;
                    }
                });
            }
        }
    }
}

impl AcpSessionPool {
    #[allow(clippy::too_many_arguments)]
    fn emit_observer_status_event(
        &self,
        main_session_id: &str,
        main_engine: &str,
        status: &str,
        paused: Option<bool>,
        update_count: Option<u32>,
        last_observed_seq: Option<u64>,
        observer_engine: Option<String>,
        observer_model: Option<String>,
        message: Option<String>,
    ) {
        let seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
        let ts = EventBus::now_ms();
        let _ = self.events_tx.send(AcpSessionEvent {
            session_id: main_session_id.to_string(),
            engine: main_engine.to_string(),
            seq,
            ts,
            event: AcpEvent::ObserverStatusChanged {
                status: status.to_string(),
                paused,
                update_count,
                last_observed_seq,
                engine: observer_engine,
                model: observer_model,
                message,
            },
        });
    }

    fn resolve_observer_command(&self, engine: &str) -> Result<(String, Vec<String>), AcpError> {
        let normalized = normalize_engine_id(engine)
            .unwrap_or(engine.trim())
            .to_string();
        if let Ok(guard) = self.engine_overrides.lock() {
            if let Some(pair) = guard.get(&normalized) {
                return Ok(pair.clone());
            }
        }
        resolve_agent_command_for_engine(&normalized, None, None)
    }

    fn resolve_observer_engine_id(
        &self,
        config: &CanvasObserverSettings,
        main_engine: &str,
    ) -> String {
        if let Some(ref configured) = config.engine {
            let trimmed = configured.trim();
            if !trimmed.is_empty() {
                return normalize_engine_id(trimmed).unwrap_or(trimmed).to_string();
            }
        }
        let main_norm = normalize_engine_id(main_engine)
            .unwrap_or(main_engine.trim())
            .to_string();
        if let Ok(guard) = self.engine_overrides.lock() {
            if guard.contains_key(&main_norm) {
                return main_norm;
            }
            if let Some(first_override) = guard.keys().next() {
                return first_override.clone();
            }
        }
        let detected = detect_available_agents();
        if detected.iter().any(|a| a.id == main_norm && a.installed) {
            return main_norm;
        }
        detected
            .into_iter()
            .find(|a| a.installed)
            .map(|a| a.id)
            .unwrap_or(main_norm)
    }

    fn is_main_session_eligible_for_observer(
        &self,
        session_id: &str,
        settings: &CanvasObserverSettings,
    ) -> Option<(String, String, String, bool)> {
        if !settings.enabled || should_skip_session(session_id) {
            return None;
        }
        if let Some(live) = self.bus.acp_state().get_live_session(session_id) {
            if live.archived || !live.visible {
                return None;
            }
            return Some((
                live.engine,
                live.canvas_id,
                live.cwd,
                live.auto_deliver_artifacts && !live.observer_paused,
            ));
        }
        if let Ok(Some(rec)) = self
            .bus
            .store()
            .get_acp_session_with_timeline_limit(session_id, 0)
        {
            if rec.archived || rec.archived_at.is_some() || !rec.visible {
                return None;
            }
            return Some((
                rec.engine,
                rec.canvas_id,
                rec.cwd,
                rec.auto_deliver_artifacts && !rec.observer_paused,
            ));
        }
        None
    }

    /// Return whether the sidecar visual observer is actively attached to a main session
    /// (used to keep the main session's turn prompt lighter when the companion handles live cards).
    pub(super) fn is_observer_active_for_session(&self, session_id: &str) -> bool {
        let Ok(settings) = self.bus.store().load_desktop_settings() else {
            return false;
        };
        self.is_main_session_eligible_for_observer(session_id, &settings.canvas_observer)
            .is_some_and(|(_, _, _, eligible)| eligible)
    }

    /// Query diagnostic observer state for a main ACP session (for developer mode inspection).
    pub fn get_observer_status_snapshot(
        &self,
        session_id: &str,
    ) -> Option<AcpObserverSessionStatusSnapshot> {
        let paused = self
            .bus
            .acp_state()
            .get_live_session(session_id)
            .map(|m| m.observer_paused)
            .unwrap_or(false);
        let guard = self.observer_manager.states.lock().ok()?;
        let st = guard.get(session_id)?;
        Some(AcpObserverSessionStatusSnapshot {
            session_id: session_id.to_string(),
            observer_session_id: st.observer_session_id.clone(),
            status: st.observer_status.clone(),
            paused,
            last_observed_seq: st.last_observed_seq,
            updates_this_turn: st.updates_this_turn,
            engine: st.resolved_engine.clone(),
            model: st.resolved_model.clone(),
            last_error: st.last_error.clone(),
            cumulative_prompt_chars: st.cumulative_prompt_chars,
            estimated_tokens: st.cumulative_prompt_chars.div_ceil(4),
            rotation_count: st.rotation_count,
            pending_rotation: st.pending_rotation,
        })
    }

    /// Override the cumulative observer prompt character rotation threshold (used in integration tests).
    #[doc(hidden)]
    pub fn set_observer_rotation_char_threshold_for_test(&self, max_chars: usize) {
        self.observer_manager
            .rotation_char_threshold_override
            .store(max_chars, Ordering::SeqCst);
    }

    /// Notify the sidecar observer that a main ACP turn has started.
    pub(super) fn notify_observer_turn_started(&self, main_session_id: &str) {
        if self.observer_manager.shutdown.load(Ordering::SeqCst)
            || should_skip_session(main_session_id)
        {
            return;
        }
        let base_seq = self
            .bus
            .acp_state()
            .get_live_timeline_since(main_session_id, 0)
            .ok()
            .and_then(|items| {
                // Keep the newly recorded UserPrompt unobserved (seq - 1) so the observer sees it
                // if complexity thresholds trigger during this turn.
                items
                    .iter()
                    .rev()
                    .find(|e| e.kind == AcpTimelineMessageKind::User)
                    .map(|e| e.seq.saturating_sub(1))
                    .or_else(|| items.last().map(|e| e.seq))
            })
            .unwrap_or(0);

        let rotation_threshold = self.observer_manager.rotation_char_threshold();
        let (should_spawn_timer, rotated_cleanup) = {
            let Ok(mut guard) = self.observer_manager.states.lock() else {
                return;
            };
            let st = guard
                .entry(main_session_id.to_string())
                .or_insert_with(|| MainSessionObserverState::new(main_session_id));

            let mut rotated_cleanup = None;
            if st.pending_rotation || st.cumulative_prompt_chars >= rotation_threshold {
                st.rotation_count = st.rotation_count.saturating_add(1);
                st.observer_session_id = format!(
                    "{ACP_OBSERVER_SESSION_PREFIX}{main_session_id}-r{}",
                    st.rotation_count
                );
                st.cumulative_prompt_chars = 0;
                st.pending_rotation = false;
                if let Some(active) = st.active_client.take() {
                    rotated_cleanup =
                        Some((st.dispatch_lock.clone(), active.client, active.host_key));
                }
            }

            st.reset_turn(base_seq);
            st.last_error = None;
            st.timer_wake.notify_waiters();
            let spawn_timer = if !st.timer_running {
                st.timer_running = true;
                true
            } else {
                false
            };
            (spawn_timer, rotated_cleanup)
        };

        if let Some((dispatch_lock, old_client, old_host_key)) = rotated_cleanup {
            let pool = self.clone();
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn(async move {
                    let _serial = dispatch_lock.lock().await;
                    old_client.detach().await;
                    let _ = pool.host_pool.shutdown_if_idle(&old_host_key).await;
                });
            }
        }

        if should_spawn_timer {
            self.spawn_observer_turn_timer(main_session_id.to_string());
        }
    }

    /// Notify the sidecar observer about an incremental main ACP event or status transition.
    pub(super) fn notify_observer_event(&self, main_session_id: &str, event: &AcpEvent) {
        if self.observer_manager.shutdown.load(Ordering::SeqCst)
            || should_skip_session(main_session_id)
        {
            return;
        }
        let settings = self.bus.store().load_desktop_settings().unwrap_or_default();
        let obs_cfg = settings.canvas_observer;

        let Some((main_engine, _canvas_id, _cwd, eligible)) =
            self.is_main_session_eligible_for_observer(main_session_id, &obs_cfg)
        else {
            return;
        };

        enum Action {
            None,
            Refresh {
                turn_generation: u64,
                is_terminal: bool,
                terminal_status: Option<AcpSessionStatus>,
                update_index: u32,
                sleep_after: bool,
            },
            SleepOnly,
        }

        let mut emit_observing_badge = false;
        let action = {
            let Ok(mut guard) = self.observer_manager.states.lock() else {
                return;
            };
            let st = guard
                .entry(main_session_id.to_string())
                .or_insert_with(|| MainSessionObserverState::new(main_session_id));

            if !st.turn_active
                && !matches!(
                    event,
                    AcpEvent::StatusChanged {
                        status: AcpSessionStatus::Done
                            | AcpSessionStatus::Waiting
                            | AcpSessionStatus::Error,
                        ..
                    }
                )
            {
                return;
            }

            match event {
                AcpEvent::ToolCall {
                    tool_call_id,
                    title,
                    status,
                    ..
                } => {
                    if let Some(tcid) = tool_call_id.as_deref() {
                        if st.turn_tool_call_ids.insert(tcid.to_string()) {
                            st.turn_tool_call_count = st.turn_tool_call_count.saturating_add(1);
                        }
                    } else if !title.trim().is_empty() && status != "completed" {
                        st.turn_tool_call_count = st.turn_tool_call_count.saturating_add(1);
                    }
                    st.events_since_last_refresh = st.events_since_last_refresh.saturating_add(1);
                }
                AcpEvent::ThoughtChunk { text } if !text.trim().is_empty() => {
                    st.turn_has_thought = true;
                    st.turn_last_thought_len = st.turn_last_thought_len.saturating_add(text.len());
                    if st.turn_last_thought_len >= 240 {
                        st.turn_last_thought_len = 0;
                        st.events_since_last_refresh =
                            st.events_since_last_refresh.saturating_add(1);
                    }
                }
                AcpEvent::PermissionRequest { .. }
                | AcpEvent::PermissionResolved { .. }
                | AcpEvent::Error { .. } => {
                    st.events_since_last_refresh = st.events_since_last_refresh.saturating_add(1);
                }
                AcpEvent::StatusChanged { status, .. } if is_terminal_status(*status) => {
                    st.turn_active = false;
                    st.timer_wake.notify_waiters();
                }
                AcpEvent::StatusChanged {
                    status: AcpSessionStatus::Idle,
                    ..
                } => {
                    st.turn_active = false;
                    st.timer_wake.notify_waiters();
                }
                _ => {}
            }

            // Determine action based on updated turn state and event kind.
            if matches!(
                event,
                AcpEvent::ToolCall { .. }
                    | AcpEvent::ThoughtChunk { .. }
                    | AcpEvent::PermissionRequest { .. }
                    | AcpEvent::PermissionResolved { .. }
                    | AcpEvent::Error { .. }
            ) {
                if !eligible || !st.turn_active {
                    Action::None
                } else if !st.activated_this_turn {
                    let duration_met = st.turn_started_at.is_some_and(|t| {
                        t.elapsed() >= Duration::from_secs(u64::from(obs_cfg.min_duration_sec))
                    }) && (st.turn_tool_call_count > 0 || st.turn_has_thought);
                    let tools_met = st.turn_tool_call_count >= obs_cfg.min_tool_calls;
                    if (tools_met || duration_met)
                        && st.updates_this_turn < obs_cfg.max_updates_per_turn
                    {
                        st.activated_this_turn = true;
                        st.observer_status = "observing".to_string();
                        emit_observing_badge = true;
                        st.updates_this_turn = st.updates_this_turn.saturating_add(1);
                        st.events_since_last_refresh = 0;
                        st.last_refresh_at = Some(Instant::now());
                        st.timer_wake.notify_waiters();
                        Action::Refresh {
                            turn_generation: st.turn_generation,
                            is_terminal: false,
                            terminal_status: None,
                            update_index: st.updates_this_turn,
                            sleep_after: false,
                        }
                    } else {
                        Action::None
                    }
                } else {
                    // Reserve 1 update slot for the terminal wrap-up flush when budget >= 2.
                    let running_cap = if obs_cfg.max_updates_per_turn >= 2 {
                        obs_cfg.max_updates_per_turn - 1
                    } else {
                        obs_cfg.max_updates_per_turn
                    };
                    let throttle_elapsed = st.last_refresh_at.is_some_and(|t| {
                        t.elapsed() >= Duration::from_secs(u64::from(obs_cfg.throttle_sec))
                    });
                    if st.updates_this_turn < running_cap
                        && (st.events_since_last_refresh >= OBSERVER_EVENT_BATCH_THRESHOLD
                            || (st.events_since_last_refresh > 0 && throttle_elapsed))
                    {
                        st.updates_this_turn = st.updates_this_turn.saturating_add(1);
                        st.events_since_last_refresh = 0;
                        st.last_refresh_at = Some(Instant::now());
                        Action::Refresh {
                            turn_generation: st.turn_generation,
                            is_terminal: false,
                            terminal_status: None,
                            update_index: st.updates_this_turn,
                            sleep_after: false,
                        }
                    } else {
                        Action::None
                    }
                }
            } else {
                // Re-evaluate terminal / idle action captured in match above.
                match event {
                    AcpEvent::StatusChanged { status, .. } if is_terminal_status(*status) => {
                        if st.terminal_sleep_dispatched {
                            Action::None
                        } else if st.activated_this_turn
                            && !st.terminal_flushed_this_turn
                            && eligible
                        {
                            st.terminal_flushed_this_turn = true;
                            st.terminal_sleep_dispatched = true;
                            if st.updates_this_turn < obs_cfg.max_updates_per_turn {
                                st.updates_this_turn = st.updates_this_turn.saturating_add(1);
                                st.events_since_last_refresh = 0;
                                st.last_refresh_at = Some(Instant::now());
                                Action::Refresh {
                                    turn_generation: st.turn_generation,
                                    is_terminal: true,
                                    terminal_status: Some(*status),
                                    update_index: st.updates_this_turn,
                                    sleep_after: true,
                                }
                            } else {
                                Action::SleepOnly
                            }
                        } else if st.active_client.is_some() || st.observer_status != "idle" {
                            st.terminal_sleep_dispatched = true;
                            Action::SleepOnly
                        } else {
                            Action::None
                        }
                    }
                    AcpEvent::StatusChanged {
                        status: AcpSessionStatus::Idle,
                        ..
                    } if !st.terminal_sleep_dispatched
                        && (st.active_client.is_some() || st.observer_status != "idle") =>
                    {
                        st.terminal_sleep_dispatched = true;
                        Action::SleepOnly
                    }
                    _ => Action::None,
                }
            }
        };

        if emit_observing_badge {
            self.emit_observer_status_event(
                main_session_id,
                &main_engine,
                "observing",
                Some(false),
                None,
                None,
                None,
                None,
                None,
            );
        }

        match action {
            Action::None => {}
            Action::Refresh {
                turn_generation,
                is_terminal,
                terminal_status,
                update_index,
                sleep_after,
            } => {
                let pool = self.clone();
                let sid = main_session_id.to_string();
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    handle.spawn(async move {
                        pool.run_observer_refresh(
                            &sid,
                            turn_generation,
                            is_terminal,
                            terminal_status,
                            update_index,
                            sleep_after,
                        )
                        .await;
                    });
                }
            }
            Action::SleepOnly => {
                let pool = self.clone();
                let sid = main_session_id.to_string();
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    handle.spawn(async move {
                        pool.sleep_observer_session(&sid, false).await;
                    });
                }
            }
        }
    }

    /// Notify observer that a main session's `observerPaused` toggle changed.
    pub(super) async fn notify_observer_paused_changed(
        &self,
        main_session_id: &str,
        main_engine: &str,
        paused: bool,
    ) {
        if should_skip_session(main_session_id) {
            return;
        }
        if paused {
            self.sleep_observer_session(main_session_id, true).await;
        } else {
            let (turn_active, last_seq) = {
                let Ok(mut guard) = self.observer_manager.states.lock() else {
                    return;
                };
                let st = guard
                    .entry(main_session_id.to_string())
                    .or_insert_with(|| MainSessionObserverState::new(main_session_id));
                st.observer_status = "idle".to_string();
                (st.turn_active, st.last_observed_seq)
            };
            self.emit_observer_status_event(
                main_session_id,
                main_engine,
                if turn_active { "observing" } else { "idle" },
                Some(false),
                None,
                Some(last_seq),
                None,
                None,
                None,
            );
        }
    }

    /// Notify observer that a main session was archived, reset, or deleted.
    pub(super) async fn notify_observer_session_removed(&self, main_session_id: &str) {
        let client_opt = {
            let Ok(mut guard) = self.observer_manager.states.lock() else {
                return;
            };
            guard.remove(main_session_id).and_then(|mut st| {
                st.turn_active = false;
                st.timer_wake.notify_waiters();
                st.active_client.take().map(|c| (c.client, c.host_key))
            })
        };
        if let Some((client, host_key)) = client_opt {
            client.detach().await;
            let _ = self.host_pool.shutdown_if_idle(&host_key).await;
        }
    }

    fn spawn_observer_turn_timer(&self, main_session_id: String) {
        let pool = self.clone();
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        handle.spawn(async move {
            loop {
                let settings = pool.bus.store().load_desktop_settings().unwrap_or_default();
                let obs_cfg = settings.canvas_observer;

                let (next_wait, wake, action) = {
                    let Ok(mut guard) = pool.observer_manager.states.lock() else {
                        return;
                    };
                    let Some(st) = guard.get_mut(&main_session_id) else {
                        return;
                    };
                    if pool.observer_manager.shutdown.load(Ordering::SeqCst) || !st.turn_active {
                        st.timer_running = false;
                        return;
                    }
                    let wake = st.timer_wake.clone();
                    let eligible = pool
                        .is_main_session_eligible_for_observer(&main_session_id, &obs_cfg)
                        .is_some_and(|(_, _, _, ok)| ok);
                    if !eligible {
                        (Duration::from_secs(1), wake, None)
                    } else if !st.activated_this_turn {
                        let min_dur = Duration::from_secs(u64::from(obs_cfg.min_duration_sec));
                        let elapsed = st.turn_started_at.map(|t| t.elapsed()).unwrap_or_default();
                        if elapsed >= min_dur
                            && (st.turn_tool_call_count > 0 || st.turn_has_thought)
                            && st.updates_this_turn < obs_cfg.max_updates_per_turn
                        {
                            st.activated_this_turn = true;
                            st.observer_status = "observing".to_string();
                            st.updates_this_turn = st.updates_this_turn.saturating_add(1);
                            st.events_since_last_refresh = 0;
                            st.last_refresh_at = Some(Instant::now());
                            (
                                Duration::from_secs(u64::from(obs_cfg.throttle_sec)),
                                wake,
                                Some((st.turn_generation, st.updates_this_turn)),
                            )
                        } else {
                            let rem = min_dur
                                .saturating_sub(elapsed)
                                .max(Duration::from_millis(50));
                            (rem, wake, None)
                        }
                    } else {
                        let throttle = Duration::from_secs(u64::from(obs_cfg.throttle_sec));
                        let running_cap = if obs_cfg.max_updates_per_turn >= 2 {
                            obs_cfg.max_updates_per_turn - 1
                        } else {
                            obs_cfg.max_updates_per_turn
                        };
                        let elapsed = st.last_refresh_at.map(|t| t.elapsed()).unwrap_or(throttle);
                        if elapsed >= throttle
                            && st.events_since_last_refresh > 0
                            && st.updates_this_turn < running_cap
                        {
                            st.updates_this_turn = st.updates_this_turn.saturating_add(1);
                            st.events_since_last_refresh = 0;
                            st.last_refresh_at = Some(Instant::now());
                            (
                                throttle,
                                wake,
                                Some((st.turn_generation, st.updates_this_turn)),
                            )
                        } else {
                            let rem = throttle
                                .saturating_sub(elapsed)
                                .max(Duration::from_millis(100));
                            (rem, wake, None)
                        }
                    }
                };

                if let Some((turn_gen, update_index)) = action {
                    pool.run_observer_refresh(
                        &main_session_id,
                        turn_gen,
                        false,
                        None,
                        update_index,
                        false,
                    )
                    .await;
                }

                tokio::select! {
                    _ = tokio::time::sleep(next_wait) => {}
                    _ = wake.notified() => {}
                }
            }
        });
    }

    async fn sleep_observer_session(&self, main_session_id: &str, paused: bool) {
        let (client_opt, main_engine, last_seq) = {
            let Ok(mut guard) = self.observer_manager.states.lock() else {
                return;
            };
            let main_engine = self
                .bus
                .acp_state()
                .get_live_session(main_session_id)
                .map(|m| m.engine)
                .unwrap_or_else(|| "claude".to_string());
            let Some(st) = guard.get_mut(main_session_id) else {
                if paused {
                    drop(guard);
                    self.emit_observer_status_event(
                        main_session_id,
                        &main_engine,
                        "paused",
                        Some(true),
                        None,
                        None,
                        None,
                        None,
                        None,
                    );
                }
                return;
            };
            let keep_observing_status = !paused && st.turn_active && st.activated_this_turn;
            st.observer_status = if paused {
                "paused"
            } else if keep_observing_status {
                "observing"
            } else {
                "idle"
            }
            .to_string();
            let client = st.active_client.take().map(|c| (c.client, c.host_key));
            (client, main_engine, st.last_observed_seq)
        };
        if let Some((client, host_key)) = client_opt {
            client.detach().await;
            let _ = self.host_pool.shutdown_if_idle(&host_key).await;
        }
        self.emit_observer_status_event(
            main_session_id,
            &main_engine,
            if paused { "paused" } else { "idle" },
            Some(paused),
            None,
            Some(last_seq),
            None,
            None,
            None,
        );
    }

    async fn run_observer_refresh(
        &self,
        main_session_id: &str,
        turn_generation: u64,
        is_terminal: bool,
        terminal_status: Option<AcpSessionStatus>,
        update_index: u32,
        sleep_after: bool,
    ) {
        let dispatch_lock = {
            let Ok(guard) = self.observer_manager.states.lock() else {
                return;
            };
            let Some(st) = guard.get(main_session_id) else {
                return;
            };
            if st.turn_generation != turn_generation && !is_terminal {
                return;
            }
            st.dispatch_lock.clone()
        };
        let _serial = dispatch_lock.lock().await;

        let settings = self.bus.store().load_desktop_settings().unwrap_or_default();
        let obs_cfg = settings.canvas_observer;
        let locale: ResolvedLocale = settings.locale.resolve_with(detect_system_locale);

        let Some((main_engine, canvas_id, cwd, eligible)) =
            self.is_main_session_eligible_for_observer(main_session_id, &obs_cfg)
        else {
            if sleep_after {
                self.sleep_observer_session(main_session_id, false).await;
            }
            return;
        };
        if !eligible {
            if sleep_after {
                self.sleep_observer_session(main_session_id, true).await;
            }
            return;
        }

        let (observer_session_id, prev_seq, prev_tail_sig, turn_base_seq, rotation_gen) = {
            let Ok(guard) = self.observer_manager.states.lock() else {
                return;
            };
            let Some(st) = guard.get(main_session_id) else {
                return;
            };
            (
                st.observer_session_id.clone(),
                st.last_observed_seq,
                st.last_observed_tail_sig.clone(),
                st.turn_base_seq,
                st.rotation_count,
            )
        };

        let raw_entries = self
            .bus
            .acp_state()
            .get_live_timeline_since(main_session_id, prev_seq)
            .unwrap_or_default();

        let mut delta_entries: Vec<AcpTimelineEntry> = raw_entries
            .into_iter()
            .filter(|entry| {
                if entry.seq > prev_seq {
                    return true;
                }
                if entry.seq == prev_seq {
                    if let Some(ref prev_sig) = prev_tail_sig {
                        return TailSignature::from_entry(entry) != *prev_sig;
                    }
                    return prev_seq == 0;
                }
                false
            })
            .collect();

        if delta_entries.is_empty() && !is_terminal {
            return;
        }

        let new_max_seq = delta_entries
            .last()
            .map(|e| e.seq)
            .unwrap_or(prev_seq)
            .max(prev_seq);
        let new_tail_sig = delta_entries
            .last()
            .map(TailSignature::from_entry)
            .or(prev_tail_sig);

        // On terminal wrap-up, ensure the turn's final non-empty Assistant reply is present so
        // earlier running refreshes cannot cause [FINAL ANSWER] to be omitted.
        if is_terminal
            && !delta_entries.iter().any(|entry| {
                entry.kind == AcpTimelineMessageKind::Assistant
                    && entry.text.as_deref().is_some_and(|t| !t.trim().is_empty())
            })
        {
            if let Ok(turn_entries) = self
                .bus
                .acp_state()
                .get_live_timeline_since(main_session_id, turn_base_seq)
            {
                if let Some(final_assistant) = turn_entries.into_iter().rev().find(|entry| {
                    entry.seq > turn_base_seq
                        && entry.kind == AcpTimelineMessageKind::Assistant
                        && entry.text.as_deref().is_some_and(|t| !t.trim().is_empty())
                }) {
                    delta_entries.push(final_assistant);
                }
            }
        }

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let mut formatted_delta =
            format_observer_delta_entries(&delta_entries, is_terminal, &secret_plaintexts);
        if formatted_delta.is_empty() {
            if is_terminal {
                formatted_delta = format!(
                    "[status={}]",
                    terminal_status.unwrap_or(AcpSessionStatus::Done).as_str()
                );
            } else {
                if let Ok(mut guard) = self.observer_manager.states.lock() {
                    if let Some(st) = guard.get_mut(main_session_id) {
                        st.last_observed_seq = new_max_seq;
                        st.last_observed_tail_sig = new_tail_sig;
                    }
                }
                return;
            }
        }

        let existing_artifacts_summary = build_existing_artifacts_summary_for_session(
            self.bus.store(),
            main_session_id,
            &secret_plaintexts,
        );

        let target_status_str = terminal_status
            .or_else(|| {
                self.bus
                    .acp_state()
                    .get_live_session(main_session_id)
                    .map(|m| m.status)
            })
            .unwrap_or(AcpSessionStatus::Running)
            .as_str()
            .to_string();

        let delta_prompt = build_observer_incremental_prompt(
            main_session_id,
            &canvas_id,
            &target_status_str,
            prev_seq,
            new_max_seq,
            &existing_artifacts_summary,
            &formatted_delta,
            update_index,
            obs_cfg.max_updates_per_turn,
            is_terminal,
            locale,
        );

        let target_engine = self.resolve_observer_engine_id(&obs_cfg, &main_engine);
        let desired_model = obs_cfg.model.clone();
        let desired_thought = obs_cfg.thought_level.clone();

        self.emit_observer_status_event(
            main_session_id,
            &main_engine,
            "updating",
            Some(false),
            Some(update_index),
            Some(prev_seq),
            Some(target_engine.clone()),
            desired_model.clone(),
            None,
        );

        let client_res = self
            .ensure_observer_client(
                main_session_id,
                &observer_session_id,
                &canvas_id,
                &cwd,
                &target_engine,
                desired_model.as_deref(),
                desired_thought.as_deref(),
                locale,
            )
            .await;

        let (client, host_key, need_system_prefix, active_engine, active_model) = match client_res {
            Ok(tuple) => tuple,
            Err(err) => {
                warn!(
                    session_id = %main_session_id,
                    observer_session_id = %observer_session_id,
                    error = %err,
                    "failed to start sidecar observer ACP session"
                );
                if let Ok(mut guard) = self.observer_manager.states.lock() {
                    if let Some(st) = guard.get_mut(main_session_id) {
                        st.observer_status = "error".to_string();
                        st.last_error = Some(err.to_string());
                    }
                }
                self.emit_observer_status_event(
                    main_session_id,
                    &main_engine,
                    "error",
                    Some(false),
                    Some(update_index),
                    Some(prev_seq),
                    Some(target_engine),
                    desired_model,
                    Some(err.to_string()),
                );
                return;
            }
        };

        let wire_prompt = if need_system_prefix {
            format!(
                "{}\n\n{}",
                build_observer_system_prompt(main_session_id, &canvas_id, locale),
                delta_prompt
            )
        } else {
            delta_prompt
        };
        let wire_prompt_chars = wire_prompt.chars().count();
        let rotation_threshold = self.observer_manager.rotation_char_threshold();

        match tokio::time::timeout(OBSERVER_PROMPT_TIMEOUT, client.prompt(&wire_prompt)).await {
            Ok(Ok(_)) => {
                if let Ok(mut guard) = self.observer_manager.states.lock() {
                    if let Some(st) = guard.get_mut(main_session_id) {
                        st.last_observed_seq = new_max_seq;
                        st.last_observed_tail_sig = new_tail_sig;
                        st.last_error = None;
                        st.resolved_engine = Some(active_engine.clone());
                        st.resolved_model = active_model.clone();
                        if st.rotation_count == rotation_gen {
                            st.cumulative_prompt_chars =
                                st.cumulative_prompt_chars.saturating_add(wire_prompt_chars);
                            if st.cumulative_prompt_chars >= rotation_threshold {
                                st.pending_rotation = true;
                            }
                        }
                        if let Some(ref mut active) = st.active_client {
                            active.initialized_system_prompt = true;
                        }
                        if !sleep_after {
                            st.observer_status = "observing".to_string();
                        }
                    }
                }
                if sleep_after {
                    self.sleep_observer_session(main_session_id, false).await;
                } else {
                    self.emit_observer_status_event(
                        main_session_id,
                        &main_engine,
                        "observing",
                        Some(false),
                        Some(update_index),
                        Some(new_max_seq),
                        Some(active_engine),
                        active_model,
                        None,
                    );
                }
            }
            Ok(Err(err)) => {
                debug!(
                    session_id = %main_session_id,
                    observer_session_id = %observer_session_id,
                    error = %err,
                    "sidecar observer ACP prompt failed"
                );
                if let Ok(mut guard) = self.observer_manager.states.lock() {
                    if let Some(st) = guard.get_mut(main_session_id) {
                        st.observer_status = "error".to_string();
                        st.last_error = Some(err.to_string());
                        st.active_client = None;
                    }
                }
                client.detach().await;
                let _ = self.host_pool.shutdown_if_idle(&host_key).await;
                if sleep_after {
                    self.sleep_observer_session(main_session_id, false).await;
                } else {
                    self.emit_observer_status_event(
                        main_session_id,
                        &main_engine,
                        "error",
                        Some(false),
                        Some(update_index),
                        Some(prev_seq),
                        Some(active_engine),
                        active_model,
                        Some(err.to_string()),
                    );
                }
            }
            Err(_) => {
                warn!(
                    session_id = %main_session_id,
                    observer_session_id = %observer_session_id,
                    "sidecar observer ACP prompt timed out"
                );
                let _ = client.cancel().await;
                if let Ok(mut guard) = self.observer_manager.states.lock() {
                    if let Some(st) = guard.get_mut(main_session_id) {
                        st.active_client = None;
                    }
                }
                client.detach().await;
                let _ = self.host_pool.shutdown_if_idle(&host_key).await;
                if sleep_after {
                    self.sleep_observer_session(main_session_id, false).await;
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn ensure_observer_client(
        &self,
        main_session_id: &str,
        observer_session_id: &str,
        _canvas_id: &str,
        cwd: &str,
        engine: &str,
        desired_model: Option<&str>,
        desired_thought: Option<&str>,
        _locale: ResolvedLocale,
    ) -> Result<
        (
            Arc<AcpSessionClient>,
            AcpHostKey,
            bool,
            String,
            Option<String>,
        ),
        AcpError,
    > {
        let existing_stale_client = {
            let mut guard = self
                .observer_manager
                .states
                .lock()
                .map_err(|_| AcpError::Rpc("observer lock poisoned".into()))?;
            if let Some(st) = guard.get_mut(main_session_id) {
                if let Some(ref active) = st.active_client {
                    let config_matches = active.engine == engine
                        && active.model.as_deref() == desired_model
                        && active.thought_level.as_deref() == desired_thought;
                    if config_matches && active.client.is_alive() {
                        return Ok((
                            active.client.clone(),
                            active.host_key.clone(),
                            !active.initialized_system_prompt,
                            active.engine.clone(),
                            active.client.model().or_else(|| active.model.clone()),
                        ));
                    }
                    st.active_client.take().map(|a| (a.client, a.host_key))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((old, old_host_key)) = existing_stale_client {
            old.detach().await;
            let _ = self.host_pool.shutdown_if_idle(&old_host_key).await;
        }

        if !Path::new(cwd).is_dir() {
            return Err(AcpError::InvalidCwd(cwd.to_string()));
        }

        let (raw_cmd, raw_args) = self.resolve_observer_command(engine)?;
        let host_key = AcpHostKey::new(engine, &raw_cmd, raw_args);
        let host = self.host_pool.get_or_start(&host_key).await?;
        let client = Arc::new(AcpSessionClient::attach(
            host,
            AcpClientOptions {
                interactive_permissions: false,
                permission_mode: Some(AcpPermissionMode::ReadOnly),
                observer_zero_write: true,
            },
        ));

        let snap = client
            .start_observer_session_with_snapshot(
                cwd,
                &self.mcp_url,
                &self.mcp_token,
                observer_session_id,
                main_session_id,
            )
            .await?;

        let mut resolved_model = snap.current_model_id.clone();
        if let Some(pref_model) = desired_model.map(str::trim).filter(|s| !s.is_empty()) {
            if resolved_model.as_deref() != Some(pref_model) {
                match client.set_model(pref_model).await {
                    Ok(res) if res.supported => {
                        resolved_model = res
                            .current_model_id
                            .or_else(|| Some(pref_model.to_string()));
                    }
                    Ok(res) => {
                        if res.current_model_id.is_some() {
                            resolved_model = res.current_model_id;
                        }
                    }
                    Err(err) => {
                        debug!(
                            session_id = %main_session_id,
                            model_id = %pref_model,
                            error = %err,
                            "observer model preference could not be applied"
                        );
                    }
                }
            }
        }

        if let Some(pref_thought) = desired_thought.map(str::trim).filter(|s| !s.is_empty()) {
            let caps = client.capabilities_snapshot();
            if caps.current_thought_level.as_deref() != Some(pref_thought) {
                let _ = client.set_thought_level(pref_thought).await;
            }
        }

        let active_model = client
            .model()
            .or(resolved_model)
            .or_else(|| desired_model.map(ToString::to_string));

        if let Ok(mut guard) = self.observer_manager.states.lock() {
            let st = guard
                .entry(main_session_id.to_string())
                .or_insert_with(|| MainSessionObserverState::new(main_session_id));
            st.resolved_engine = Some(engine.to_string());
            st.resolved_model = active_model.clone();
            st.active_client = Some(ActiveObserverClient {
                client: client.clone(),
                host_key: host_key.clone(),
                engine: engine.to_string(),
                model: desired_model.map(ToString::to_string),
                thought_level: desired_thought.map(ToString::to_string),
                initialized_system_prompt: false,
            });
        }

        Ok((client, host_key, true, engine.to_string(), active_model))
    }

    /// Probe available models and thought levels for `engine` using existing cached session
    /// metadata first, or a transient `session/new` handshake on the shared host if needed.
    pub async fn probe_engine_capabilities(
        &self,
        engine: &str,
        cwd: Option<&str>,
    ) -> Result<AcpEngineCapabilitiesProbe, AcpError> {
        let normalized = normalize_engine_id(engine)
            .unwrap_or(engine.trim())
            .to_string();
        if normalized.is_empty() {
            return Err(AcpError::InvalidParams("engine cannot be empty".into()));
        }

        // Fast path: reuse capabilities already discovered by any live or stored session on this engine.
        {
            let guard = self.sessions.lock().await;
            for sess in guard.values() {
                let (sess_engine, _, _) = sess.snapshot_meta();
                if normalize_engine_id(&sess_engine).unwrap_or(sess_engine.as_str()) == normalized {
                    let (cur_model, avail_models, _) = sess.current_model_state();
                    let (cur_tl, avail_tl, _) = sess.current_thought_level_state();
                    if !avail_models.is_empty() || !avail_tl.is_empty() {
                        return Ok(AcpEngineCapabilitiesProbe {
                            engine: normalized,
                            available_models: avail_models,
                            current_model_id: cur_model,
                            available_thought_levels: avail_tl,
                            current_thought_level: cur_tl,
                        });
                    }
                }
            }
        }
        if let Ok(records) = self
            .bus
            .store()
            .list_acp_sessions_with_timeline_limit(None, 0)
        {
            for rec in records {
                if normalize_engine_id(&rec.engine).unwrap_or(rec.engine.as_str()) == normalized
                    && (!rec.available_models.is_empty()
                        || !rec.available_thought_levels.is_empty())
                {
                    return Ok(AcpEngineCapabilitiesProbe {
                        engine: normalized,
                        available_models: rec.available_models,
                        current_model_id: rec.model_id.or(rec.model),
                        available_thought_levels: rec.available_thought_levels,
                        current_thought_level: rec.thought_level,
                    });
                }
            }
        }

        let probe_cwd = cwd
            .map(str::trim)
            .filter(|s| !s.is_empty() && Path::new(s).is_dir())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                super::super::host::resolve_shared_host_base_cwd()
                    .to_string_lossy()
                    .to_string()
            });

        let (raw_cmd, raw_args) = self.resolve_observer_command(&normalized)?;
        let host_key = AcpHostKey::new(&normalized, &raw_cmd, raw_args);
        let host = self.host_pool.get_or_start(&host_key).await?;
        let client = AcpSessionClient::attach(
            host,
            AcpClientOptions {
                interactive_permissions: false,
                permission_mode: Some(AcpPermissionMode::ReadOnly),
                observer_zero_write: true,
            },
        );
        let snap_res = client
            .start_session_with_snapshot(&probe_cwd, &self.mcp_url, &self.mcp_token)
            .await;
        client.detach().await;
        // Reclaim the transient shared host when no active session/observer is attached so
        // capability probing never leaves idle external agent subprocesses running.
        let _ = self.host_pool.shutdown_if_idle(&host_key).await;
        let snap = snap_res?;
        Ok(AcpEngineCapabilitiesProbe {
            engine: normalized,
            available_models: snap.available_models,
            current_model_id: snap.current_model_id,
            available_thought_levels: snap.available_thought_levels,
            current_thought_level: snap.current_thought_level,
        })
    }
}
