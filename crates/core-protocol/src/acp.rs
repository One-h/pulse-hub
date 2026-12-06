use crate::layout::{
    compute_acp_card_rendered_box, compute_rendered_box, find_non_overlapping_card_slot,
};
use core_bus::{
    normalize_engine_id, AcpLiveSessionMeta, AcpPermissionDelta, AcpRouteDeliverer,
    AcpRouteDeliveryOutcome, AcpToolCallDelta, BusError, EventBus,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex, Notify};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};
use uuid::Uuid;
use widget_pkg::{
    acp_permission_mode_is_interactive, derive_default_acp_title,
    strip_injected_acp_prompt_context, AcpDispatchSource, AcpModelOption, AcpPermissionDecision,
    AcpPermissionMode, AcpPermissionOption, AcpRouteDispatchEvent, AcpSessionStatus,
    AcpTimelineEntry, AcpTimelineItem, AcpTimelineMessageKind, RenderedBox,
    DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
};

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
            rename = "permissionMode",
            skip_serializing_if = "Option::is_none"
        )]
        permission_mode: Option<AcpPermissionMode>,
        #[serde(default, rename = "modeId", skip_serializing_if = "Option::is_none")]
        mode_id: Option<String>,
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

/// Resolve a CLI binary across standard user bin directories (critical for macOS/Windows GUI apps).
pub fn resolve_command_path(cmd: &str) -> String {
    let candidate = Path::new(cmd);
    if candidate.is_absolute() && candidate.exists() {
        return cmd.to_string();
    }

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let h = PathBuf::from(home);
        search_dirs.push(h.join(".opencode").join("bin"));
        search_dirs.push(h.join(".local").join("bin"));
        search_dirs.push(h.join(".cargo").join("bin"));
        // Include NVM node bin directories so macOS/Linux GUI apps find npm-installed ACP adapters
        let nvm_versions = h.join(".nvm").join("versions").join("node");
        if let Ok(entries) = std::fs::read_dir(nvm_versions) {
            let mut dirs: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            dirs.sort();
            dirs.reverse();
            search_dirs.extend(dirs);
        }
    }
    search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
    search_dirs.push(PathBuf::from("/usr/local/bin"));

    if let Ok(path_env) = std::env::var("PATH") {
        search_dirs.extend(std::env::split_paths(&path_env));
    }

    for dir in search_dirs {
        let full = dir.join(cmd);
        if full.is_file() {
            return full.to_string_lossy().to_string();
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{cmd}.{ext}"));
                if with_ext.is_file() {
                    return with_ext.to_string_lossy().to_string();
                }
            }
        }
    }

    cmd.to_string()
}

/// Detect installed local ACP-compatible agents (agy, claude, codex, opencode)
/// so the UI offers working presets out of the box.
pub fn detect_available_agents() -> Vec<DetectedAcpAgent> {
    let mut out = Vec::new();

    // 1. Antigravity (agy acp)
    let agy_cmd = resolve_command_path("agy");
    out.push(DetectedAcpAgent {
        id: "agy".into(),
        label: "Antigravity (agy)".into(),
        installed: Path::new(&agy_cmd).is_file(),
        command: agy_cmd,
        args: vec!["acp".into()],
    });

    // 2. Claude Code (@agentclientprotocol/claude-agent-acp)
    let claude_bin = resolve_command_path("claude-agent-acp");
    if Path::new(&claude_bin).is_file() {
        out.push(DetectedAcpAgent {
            id: "claude".into(),
            label: "Claude Code (ACP)".into(),
            installed: true,
            command: claude_bin,
            args: vec![],
        });
    } else {
        let npx = resolve_command_path("npx");
        out.push(DetectedAcpAgent {
            id: "claude".into(),
            label: "Claude Code (ACP)".into(),
            installed: Path::new(&npx).is_file()
                && Path::new(&resolve_command_path("claude")).is_file(),
            command: npx,
            args: vec!["-y".into(), "@agentclientprotocol/claude-agent-acp".into()],
        });
    }

    // 3. Codex (@agentclientprotocol/codex-acp)
    let codex_bin = resolve_command_path("codex-acp");
    if Path::new(&codex_bin).is_file() {
        out.push(DetectedAcpAgent {
            id: "codex".into(),
            label: "Codex (ACP)".into(),
            installed: true,
            command: codex_bin,
            args: vec![],
        });
    } else {
        let npx = resolve_command_path("npx");
        out.push(DetectedAcpAgent {
            id: "codex".into(),
            label: "Codex (ACP)".into(),
            installed: Path::new(&npx).is_file()
                && Path::new(&resolve_command_path("codex")).is_file(),
            command: npx,
            args: vec!["-y".into(), "@agentclientprotocol/codex-acp".into()],
        });
    }

    // 4. OpenCode (opencode acp)
    let opencode_cmd = resolve_command_path("opencode");
    out.push(DetectedAcpAgent {
        id: "opencode".into(),
        label: "OpenCode (ACP)".into(),
        installed: Path::new(&opencode_cmd).is_file(),
        command: opencode_cmd,
        args: vec!["acp".into()],
    });

    out
}

pub fn infer_acp_engine(command: &str, args: &[String]) -> Option<&'static str> {
    let base = Path::new(command)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(command);
    if let Some(engine) = normalize_engine_id(base) {
        return Some(engine);
    }
    for arg in args {
        let lower = arg.to_ascii_lowercase();
        if lower.contains("claude") {
            return Some("claude");
        }
        if lower.contains("codex") {
            return Some("codex");
        }
        if lower.contains("opencode") {
            return Some("opencode");
        }
        if lower.contains("agy") || lower.contains("antigravity") {
            return Some("agy");
        }
    }
    None
}

pub fn resolve_agent_command_for_engine(
    engine: &str,
    custom_command: Option<&str>,
    custom_args: Option<&[String]>,
) -> Result<(String, Vec<String>), AcpError> {
    if let Some(cmd) = custom_command.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok((cmd.to_string(), custom_args.unwrap_or(&[]).to_vec()));
    }
    let normalized = normalize_engine_id(engine).unwrap_or(engine.trim());
    let detected = detect_available_agents();
    if let Some(found) = detected.into_iter().find(|a| a.id == normalized) {
        return Ok((found.command, found.args));
    }
    Err(AcpError::Rpc(format!("unknown ACP engine '{engine}'")))
}

fn parse_permission_options(params: &Value) -> Vec<AcpPermissionOption> {
    let mut out = Vec::new();
    if let Some(arr) = params.get("options").and_then(Value::as_array) {
        for item in arr {
            let Some(option_id) = item.get("optionId").and_then(Value::as_str) else {
                continue;
            };
            let kind = item
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("allow_once")
                .to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(option_id)
                .to_string();
            out.push(AcpPermissionOption {
                option_id: option_id.to_string(),
                name,
                kind,
            });
        }
    }
    out
}

fn select_permission_outcome(
    options: &[AcpPermissionOption],
    decision: AcpPermissionDecision,
) -> Value {
    match decision {
        AcpPermissionDecision::AllowOnce => {
            let opt_id = options
                .iter()
                .find(|o| o.kind == "allow_once")
                .or_else(|| options.iter().find(|o| o.kind.starts_with("allow")))
                .or_else(|| options.first())
                .map(|o| o.option_id.as_str())
                .unwrap_or("allow_once");
            json!({
                "outcome": {
                    "outcome": "selected",
                    "optionId": opt_id
                }
            })
        }
        AcpPermissionDecision::AllowSession => {
            let opt_id = options
                .iter()
                .find(|o| o.kind == "allow_always" || o.kind == "allow_session")
                .or_else(|| options.iter().find(|o| o.kind.starts_with("allow")))
                .or_else(|| options.first())
                .map(|o| o.option_id.as_str())
                .unwrap_or("allow_always");
            json!({
                "outcome": {
                    "outcome": "selected",
                    "optionId": opt_id
                }
            })
        }
        AcpPermissionDecision::Reject => {
            if let Some(reject_opt) = options.iter().find(|o| o.kind.starts_with("reject")) {
                json!({
                    "outcome": {
                        "outcome": "selected",
                        "optionId": reject_opt.option_id
                    }
                })
            } else {
                json!({
                    "outcome": {
                        "outcome": "cancelled"
                    }
                })
            }
        }
    }
}

fn format_tool_detail(update: &Value) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(raw_input) = update.get("rawInput").filter(|v| !v.is_null()) {
        if let Some(s) = raw_input.as_str() {
            let clean = s.trim();
            if !clean.is_empty() {
                parts.push(clean.to_string());
            }
        } else if let Ok(pretty) = serde_json::to_string_pretty(raw_input) {
            if pretty != "{}" && pretty != "[]" {
                parts.push(pretty);
            }
        }
    }
    if let Some(raw_output) = update.get("rawOutput").filter(|v| !v.is_null()) {
        if let Some(s) = raw_output.as_str() {
            let clean = s.trim();
            if !clean.is_empty() {
                parts.push(clean.to_string());
            }
        } else if let Ok(pretty) = serde_json::to_string_pretty(raw_output) {
            if pretty != "{}" && pretty != "[]" {
                parts.push(pretty);
            }
        }
    } else if let Some(content) = update.get("content").and_then(Value::as_array) {
        for block in content {
            if let Some(txt) = block
                .pointer("/content/text")
                .or_else(|| block.get("text"))
                .and_then(Value::as_str)
            {
                let clean = txt.trim();
                if !clean.is_empty() {
                    parts.push(clean.to_string());
                }
            }
        }
    }
    if let Some(locs) = update.get("locations").and_then(Value::as_array) {
        let loc_strs: Vec<String> = locs
            .iter()
            .filter_map(|l| {
                l.get("path")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            })
            .collect();
        if !loc_strs.is_empty() {
            parts.push(loc_strs.join("\n"));
        }
    }
    if parts.is_empty() {
        return None;
    }
    let joined = parts.join("\n---\n");
    const MAX_DETAIL_CHARS: usize = 1200;
    if joined.chars().count() <= MAX_DETAIL_CHARS {
        Some(joined)
    } else {
        let truncated: String = joined.chars().take(MAX_DETAIL_CHARS - 1).collect();
        Some(format!("{truncated}…"))
    }
}

fn non_empty_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn extract_model_from_value(value: &Value) -> Option<String> {
    for ptr in [
        "/modelId",
        "/currentModelId",
        "/model/id",
        "/model/modelId",
        "/model/name",
        "/model",
        "/models/currentModelId",
        "/agentInfo/model",
    ] {
        if let Some(m) = non_empty_str(value.pointer(ptr)) {
            return Some(m);
        }
    }
    if let Some(opts) = value.get("configOptions").and_then(Value::as_array) {
        for opt in opts {
            let category = opt
                .get("category")
                .or_else(|| opt.get("id"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_ascii_lowercase();
            if category == "model" {
                if let Some(m) = non_empty_str(
                    opt.get("currentValue")
                        .or_else(|| opt.get("value"))
                        .or_else(|| opt.get("current")),
                ) {
                    return Some(m);
                }
            }
        }
    }
    None
}

pub fn infer_turn_finished_status(stop_reason: &str, assistant_text: &str) -> AcpSessionStatus {
    let reason = stop_reason.trim().to_ascii_lowercase();
    if reason == "cancelled" || reason == "canceled" {
        return AcpSessionStatus::Idle;
    }
    if matches!(
        reason.as_str(),
        "waiting" | "pause_turn" | "requires_action" | "input_required"
    ) {
        return AcpSessionStatus::Waiting;
    }

    let trimmed = assistant_text.trim();
    if trimmed.is_empty() {
        return AcpSessionStatus::Done;
    }
    let last_line = trimmed
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(trimmed)
        .trim();
    if last_line.ends_with('?') || last_line.ends_with('？') {
        return AcpSessionStatus::Waiting;
    }

    let tail_lower = trimmed
        .chars()
        .rev()
        .take(240)
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>()
        .to_ascii_lowercase();
    const QUESTION_CUES: &[&str] = &[
        "请确认",
        "请选择",
        "请告诉我",
        "请回复",
        "是否继续",
        "是否需要",
        "接下来想",
        "would you like",
        "do you want",
        "should i",
        "please confirm",
        "let me know",
        "waiting for your",
    ];
    if QUESTION_CUES.iter().any(|cue| tail_lower.contains(cue)) {
        AcpSessionStatus::Waiting
    } else {
        AcpSessionStatus::Done
    }
}

fn parse_model_option_value(item: &Value) -> Option<AcpModelOption> {
    let model_id = item
        .get("modelId")
        .or_else(|| item.get("id"))
        .or_else(|| item.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let name = item
        .get("name")
        .or_else(|| item.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&model_id)
        .to_string();
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Some(AcpModelOption {
        model_id,
        name,
        description,
    })
}

fn flatten_config_option_entries(options_val: &Value) -> Vec<&Value> {
    let mut out = Vec::new();
    let Some(arr) = options_val.as_array() else {
        return out;
    };
    for item in arr {
        if let Some(sub) = item.get("options").and_then(Value::as_array) {
            out.extend(sub.iter());
        } else {
            out.push(item);
        }
    }
    out
}

fn find_config_option<'a>(root: &'a Value, category_name: &str) -> Option<&'a Value> {
    let candidates: Vec<&'a Value> =
        if let Some(arr) = root.get("configOptions").and_then(Value::as_array) {
            arr.iter().collect()
        } else if root.get("category").is_some() && root.get("id").is_some() {
            vec![root]
        } else if let Some(single) = root.get("configOption") {
            vec![single]
        } else {
            Vec::new()
        };

    candidates.into_iter().find(|opt| {
        opt.get("category")
            .and_then(Value::as_str)
            .is_some_and(|c| c.eq_ignore_ascii_case(category_name))
    })
}

#[derive(Debug, Default)]
struct ParsedModelSnapshot {
    current_model_id: Option<String>,
    available_models: Option<Vec<AcpModelOption>>,
    model_config_id: Option<String>,
}

fn parse_models_snapshot(val: &Value) -> Option<ParsedModelSnapshot> {
    let mut snapshot = ParsedModelSnapshot::default();
    let mut found = false;

    let model_root = val.get("models").unwrap_or(val);
    if let Some(cur) = model_root
        .get("currentModelId")
        .or_else(|| model_root.get("modelId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        snapshot.current_model_id = Some(cur.to_string());
        found = true;
    }

    if let Some(arr) = model_root.get("availableModels").and_then(Value::as_array) {
        let mut parsed = Vec::new();
        for item in arr {
            if let Some(opt) = parse_model_option_value(item) {
                if !parsed
                    .iter()
                    .any(|existing: &AcpModelOption| existing.model_id == opt.model_id)
                {
                    parsed.push(opt);
                }
            }
        }
        snapshot.available_models = Some(parsed);
        found = true;
    }

    if let Some(cfg) = find_config_option(val, "model") {
        found = true;
        if let Some(id) = cfg
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.model_config_id = Some(id.to_string());
        }
        if snapshot.current_model_id.is_none() {
            if let Some(cur) = cfg
                .get("currentValue")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                snapshot.current_model_id = Some(cur.to_string());
            }
        }
        if snapshot.available_models.is_none() {
            if let Some(opts) = cfg.get("options") {
                let mut parsed = Vec::new();
                for item in flatten_config_option_entries(opts) {
                    if let Some(opt) = parse_model_option_value(item) {
                        if !parsed
                            .iter()
                            .any(|existing: &AcpModelOption| existing.model_id == opt.model_id)
                        {
                            parsed.push(opt);
                        }
                    }
                }
                snapshot.available_models = Some(parsed);
            }
        }
    }

    found.then_some(snapshot)
}

#[derive(Debug, Default)]
struct ParsedModeSnapshot {
    current_mode_id: Option<String>,
    available_modes: Option<Vec<AcpModeOption>>,
    mode_config_id: Option<String>,
}

fn parse_mode_option_value(item: &Value) -> Option<AcpModeOption> {
    let mode_id = item
        .get("id")
        .or_else(|| item.get("modeId"))
        .or_else(|| item.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let name = item
        .get("name")
        .or_else(|| item.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&mode_id)
        .to_string();
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Some(AcpModeOption {
        mode_id,
        name,
        description,
    })
}

fn parse_modes_snapshot(val: &Value) -> Option<ParsedModeSnapshot> {
    let mut snapshot = ParsedModeSnapshot::default();
    let mut found = false;

    let mode_root = val.get("modes").unwrap_or(val);
    if let Some(cur) = mode_root
        .get("currentModeId")
        .or_else(|| mode_root.get("modeId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        snapshot.current_mode_id = Some(cur.to_string());
        found = true;
    }

    if let Some(arr) = mode_root.get("availableModes").and_then(Value::as_array) {
        let mut parsed = Vec::new();
        for item in arr {
            if let Some(opt) = parse_mode_option_value(item) {
                if !parsed
                    .iter()
                    .any(|existing: &AcpModeOption| existing.mode_id == opt.mode_id)
                {
                    parsed.push(opt);
                }
            }
        }
        snapshot.available_modes = Some(parsed);
        found = true;
    }

    if let Some(cfg) = find_config_option(val, "mode") {
        found = true;
        if let Some(id) = cfg
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            snapshot.mode_config_id = Some(id.to_string());
        }
        if snapshot.current_mode_id.is_none() {
            if let Some(cur) = cfg
                .get("currentValue")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                snapshot.current_mode_id = Some(cur.to_string());
            }
        }
        if snapshot.available_modes.is_none() {
            if let Some(opts) = cfg.get("options") {
                let mut parsed = Vec::new();
                for item in flatten_config_option_entries(opts) {
                    if let Some(opt) = parse_mode_option_value(item) {
                        if !parsed
                            .iter()
                            .any(|existing: &AcpModeOption| existing.mode_id == opt.mode_id)
                        {
                            parsed.push(opt);
                        }
                    }
                }
                snapshot.available_modes = Some(parsed);
            }
        }
    }

    found.then_some(snapshot)
}

pub fn permission_mode_for_acp_mode_id(mode_id: &str) -> Option<AcpPermissionMode> {
    let lower = mode_id.trim().to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "plan" | "read-only" | "readonly" | "read_only" | "architect"
    ) {
        return Some(AcpPermissionMode::ReadOnly);
    }
    if matches!(
        lower.as_str(),
        "acceptedits"
            | "accept-edits"
            | "accept_edits"
            | "auto"
            | "auto_session"
            | "autosession"
            | "agent"
            | "agent-full-access"
            | "full-access"
            | "bypasspermissions"
            | "bypass-permissions"
            | "bypass_permissions"
            | "dontask"
    ) {
        return Some(AcpPermissionMode::AutoSession);
    }
    if matches!(
        lower.as_str(),
        "default" | "ask" | "manual" | "interactive" | "workspace-write" | "code" | "normal"
    ) {
        return Some(AcpPermissionMode::Ask);
    }
    None
}

pub fn resolve_acp_mode_id_for_permission(
    mode: AcpPermissionMode,
    available_modes: &[AcpModeOption],
) -> String {
    let preferred: &[&str] = match mode {
        AcpPermissionMode::Ask => &[
            "default",
            "ask",
            "manual",
            "interactive",
            "workspace-write",
            "code",
            "normal",
        ],
        AcpPermissionMode::AutoSession => &[
            "acceptEdits",
            "auto",
            "agent",
            "auto_session",
            "bypassPermissions",
            "agent-full-access",
            "full-access",
        ],
        AcpPermissionMode::ReadOnly => &["plan", "read-only", "readonly", "read_only", "architect"],
    };

    for candidate in preferred {
        if let Some(found) = available_modes
            .iter()
            .find(|item| item.mode_id.eq_ignore_ascii_case(candidate))
        {
            return found.mode_id.clone();
        }
    }

    if let Some(found) = available_modes
        .iter()
        .find(|item| permission_mode_for_acp_mode_id(&item.mode_id) == Some(mode))
    {
        return found.mode_id.clone();
    }

    preferred[0].to_string()
}

fn is_method_unsupported_error(err: &AcpError) -> bool {
    match err {
        AcpError::Rpc(msg) => {
            let lower = msg.to_ascii_lowercase();
            lower.contains("-32601")
                || lower.contains("method not found")
                || lower.contains("unknown method")
                || lower.contains("not supported")
                || lower.contains("unsupported")
                || lower.contains("not implemented")
        }
        _ => false,
    }
}

fn is_readonly_safe_tool(title: &str, tool_kind: Option<&str>, raw_input: Option<&Value>) -> bool {
    let kind_lower = tool_kind.unwrap_or_default().trim().to_ascii_lowercase();
    if matches!(
        kind_lower.as_str(),
        "edit" | "write" | "delete" | "move" | "execute"
    ) {
        return false;
    }
    if matches!(kind_lower.as_str(), "read" | "search" | "fetch" | "think") {
        return true;
    }
    let title_lower = title.trim().to_ascii_lowercase();
    let has_mutating_keyword = [
        "write", "edit", "delete", "remove", "rm ", "mv ", "cp ", "mkdir", "bash", "shell",
        "terminal", "command", "exec", "run ", "patch", "apply",
    ]
    .iter()
    .any(|kw| title_lower.contains(kw));
    if has_mutating_keyword {
        return false;
    }
    let _ = raw_input;
    matches!(
        title_lower.as_str(),
        s if s.starts_with("read")
            || s.starts_with("search")
            || s.starts_with("grep")
            || s.starts_with("glob")
            || s.starts_with("list")
            || s.starts_with("find")
            || s.starts_with("view")
    )
}

const MAX_TIMELINE_ITEMS: usize = 200;

fn push_timeline_item(timeline: &mut Vec<AcpTimelineItem>, item: AcpTimelineItem) {
    timeline.push(item);
    if timeline.len() > MAX_TIMELINE_ITEMS {
        let excess = timeline.len() - MAX_TIMELINE_ITEMS;
        timeline.drain(..excess);
    }
}

fn summarize_raw_input(raw_input: Option<&Value>) -> Option<String> {
    let val = raw_input?;
    if val.is_null() {
        return None;
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        return (!trimmed.is_empty()).then(|| trimmed.chars().take(160).collect());
    }
    if let Some(cmd) = val.get("command").and_then(Value::as_str) {
        return Some(cmd.chars().take(160).collect());
    }
    serde_json::to_string(val)
        .ok()
        .filter(|s| s != "{}" && s != "[]")
        .map(|s| s.chars().take(160).collect())
}

fn apply_event_to_timeline(
    timeline: &mut Vec<AcpTimelineItem>,
    session_id: &str,
    evt: &AcpEvent,
    seq: u64,
    ts: i64,
) {
    match evt {
        AcpEvent::TextChunk { text } => {
            if let Some(AcpTimelineItem::Assistant { text: prev, .. }) = timeline.last_mut() {
                prev.push_str(text);
                return;
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Assistant {
                    id: format!("{session_id}-msg-{seq}"),
                    text: text.clone(),
                    ts,
                },
            );
        }
        AcpEvent::ThoughtChunk { text } => {
            if let Some(AcpTimelineItem::Thought { text: prev, .. }) = timeline.last_mut() {
                prev.push_str(text);
                return;
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Thought {
                    id: format!("{session_id}-thought-{seq}"),
                    text: text.clone(),
                    ts,
                },
            );
        }
        AcpEvent::ToolCall {
            tool_call_id,
            title,
            status,
            tool_kind,
            detail,
            ..
        } => {
            if let Some(tcid) = tool_call_id.as_deref() {
                if let Some(AcpTimelineItem::Tool {
                    title: cur_title,
                    status: cur_status,
                    tool_kind: cur_kind,
                    detail: cur_detail,
                    ..
                }) = timeline.iter_mut().rev().find(|item| {
                    matches!(item, AcpTimelineItem::Tool { tool_call_id: Some(id), .. } if id == tcid)
                }) {
                    *cur_title = title.clone();
                    *cur_status = status.clone();
                    if tool_kind.is_some() {
                        *cur_kind = tool_kind.clone();
                    }
                    if let Some(d) = detail {
                        *cur_detail = Some(d.clone());
                    }
                    return;
                }
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Tool {
                    id: format!("{session_id}-tool-{seq}"),
                    tool_call_id: tool_call_id.clone(),
                    title: title.clone(),
                    status: status.clone(),
                    tool_kind: tool_kind.clone(),
                    detail: detail.clone(),
                    ts,
                },
            );
        }
        AcpEvent::PermissionRequest {
            request_id,
            title,
            tool_kind,
            raw_input,
            options,
            ..
        } => {
            push_timeline_item(
                timeline,
                AcpTimelineItem::Permission {
                    id: format!("{session_id}-perm-{request_id}"),
                    request_id: request_id.clone(),
                    title: title.clone(),
                    tool_kind: tool_kind.clone(),
                    raw_input_summary: summarize_raw_input(raw_input.as_ref()),
                    options: options.clone(),
                    resolution: None,
                    ts,
                },
            );
        }
        AcpEvent::PermissionResolved {
            request_id,
            decision,
            title,
        } => {
            if let Some(AcpTimelineItem::Permission { resolution, .. }) =
                timeline.iter_mut().rev().find(|item| {
                    matches!(item, AcpTimelineItem::Permission { request_id: id, .. } if id == request_id)
                })
            {
                *resolution = Some(*decision);
                return;
            }
            push_timeline_item(
                timeline,
                AcpTimelineItem::Permission {
                    id: format!("{session_id}-perm-{seq}"),
                    request_id: request_id.clone(),
                    title: title.clone(),
                    tool_kind: None,
                    raw_input_summary: None,
                    options: Vec::new(),
                    resolution: Some(*decision),
                    ts,
                },
            );
        }
        AcpEvent::Error { message } => {
            push_timeline_item(
                timeline,
                AcpTimelineItem::Error {
                    id: format!("{session_id}-err-{seq}"),
                    summary: message.clone(),
                    hint: String::new(),
                    detail: message.clone(),
                    ts,
                },
            );
        }
        AcpEvent::PermissionApproved { .. }
        | AcpEvent::TurnFinished { .. }
        | AcpEvent::SessionMetaUpdated { .. }
        | AcpEvent::ModelUpdated { .. }
        | AcpEvent::StatusChanged { .. }
        | AcpEvent::UserPrompt { .. }
        | AcpEvent::QueueUpdated { .. } => {}
    }
}

pub fn build_restored_context_prompt(timeline: &[AcpTimelineItem], user_prompt: &str) -> String {
    let entries: Vec<String> = timeline
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItem::User { text, .. } => {
                let clean = text.trim();
                (!clean.is_empty()).then(|| format!("User: {clean}"))
            }
            AcpTimelineItem::Assistant { text, .. } => {
                let clean = text.trim();
                (!clean.is_empty()).then(|| format!("Assistant: {clean}"))
            }
            AcpTimelineItem::Tool { title, status, .. } => {
                let clean = title.trim();
                (!clean.is_empty()).then(|| format!("[Tool: {clean} ({status})]"))
            }
            AcpTimelineItem::Thought { .. }
            | AcpTimelineItem::Permission { .. }
            | AcpTimelineItem::Error { .. } => None,
        })
        .collect();

    if entries.is_empty() {
        return user_prompt.to_string();
    }

    let recent_start = entries.len().saturating_sub(8);
    let mut history = entries[recent_start..].join("\n\n");
    const MAX_CONTEXT_CHARS: usize = 3600;
    if history.chars().count() > MAX_CONTEXT_CHARS {
        let skipped = history.chars().count() - MAX_CONTEXT_CHARS;
        history = format!("…{}", history.chars().skip(skipped).collect::<String>());
    }

    format!(
        "[Resumed session context from earlier messages]\n{history}\n\n[Current user request]\n{user_prompt}"
    )
}

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, AcpError>>>>>;

struct PendingPermissionEntry {
    rpc_id: Value,
    title: String,
    options: Vec<AcpPermissionOption>,
}

type PendingPermissionMap = Arc<Mutex<HashMap<String, PendingPermissionEntry>>>;

pub struct AcpClient {
    child: Arc<Mutex<Option<Child>>>,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingMap,
    pending_permissions: PendingPermissionMap,
    permission_mode: Arc<StdMutex<AcpPermissionMode>>,
    session_auto_allow: Arc<AtomicBool>,
    suppress_replay_updates: Arc<AtomicBool>,
    capabilities: Arc<StdMutex<AcpSessionCapabilitiesSnapshot>>,
    events_tx: broadcast::Sender<AcpEvent>,
    reader_task: StdMutex<Option<JoinHandle<()>>>,
    next_id: AtomicU64,
    session_id: StdMutex<Option<String>>,
    supports_load_session: AtomicBool,
    model: Arc<StdMutex<Option<String>>>,
}

impl AcpClient {
    /// Build the standard ACP `session/new` JSON-RPC payload with injected local MCP server.
    pub fn build_session_new_params(cwd: &str, mcp_url: &str, mcp_token: &str) -> Value {
        json!({
            "cwd": cwd,
            "mcpServers": [
                {
                    "name": "pulse-hub",
                    "type": "http",
                    "url": mcp_url,
                    "headers": [
                        { "name": "Authorization", "value": format!("Bearer {mcp_token}") }
                    ]
                }
            ]
        })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AcpEvent> {
        self.events_tx.subscribe()
    }

    pub async fn spawn(config: &AcpAgentConfig) -> Result<Self, AcpError> {
        Self::spawn_with_options(config, AcpClientOptions::default()).await
    }

    pub async fn spawn_with_options(
        config: &AcpAgentConfig,
        options: AcpClientOptions,
    ) -> Result<Self, AcpError> {
        let resolved_cmd = resolve_command_path(&config.command);
        let mut cmd = Command::new(&resolved_cmd);
        cmd.args(&config.args)
            .current_dir(&config.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|e| AcpError::Spawn(resolved_cmd.clone(), e))?;
        let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or(AcpError::Closed)?));
        let stdout = child.stdout.take().ok_or(AcpError::Closed)?;
        let initial_mode = options
            .permission_mode
            .unwrap_or(if options.interactive_permissions {
                AcpPermissionMode::Ask
            } else {
                AcpPermissionMode::AutoSession
            });
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let pending_permissions: PendingPermissionMap = Arc::new(Mutex::new(HashMap::new()));
        let permission_mode = Arc::new(StdMutex::new(initial_mode));
        let session_auto_allow = Arc::new(AtomicBool::new(
            initial_mode == AcpPermissionMode::AutoSession,
        ));
        let suppress_replay_updates = Arc::new(AtomicBool::new(false));
        let capabilities = Arc::new(StdMutex::new(AcpSessionCapabilitiesSnapshot::default()));
        let (events_tx, _) = broadcast::channel(512);
        let model = Arc::new(StdMutex::new(None::<String>));
        let reader_tool_titles: Arc<StdMutex<HashMap<String, String>>> =
            Arc::new(StdMutex::new(HashMap::new()));

        let reader_pending = pending.clone();
        let reader_perms = pending_permissions.clone();
        let reader_perm_mode = permission_mode.clone();
        let reader_auto_allow = session_auto_allow.clone();
        let reader_suppress_replay = suppress_replay_updates.clone();
        let reader_caps = capabilities.clone();
        let reader_stdin = stdin.clone();
        let reader_events = events_tx.clone();
        let reader_model = model.clone();

        let reader_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() || !trimmed.starts_with('{') {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                    debug!(raw = %trimmed, "ignoring non-JSON ACP stdout line");
                    continue;
                };

                // 1. Response to one of our pending requests (has `id`, no `method`)
                if msg.get("method").is_none() {
                    if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                        let tx = reader_pending.lock().await.remove(&id);
                        if let Some(sender) = tx {
                            if let Some(err) = msg.get("error") {
                                let _ = sender.send(Err(AcpError::Rpc(err.to_string())));
                            } else {
                                let _ = sender
                                    .send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                            }
                        }
                    }
                    continue;
                }

                let method = msg
                    .get("method")
                    .and_then(Value::as_str)
                    .unwrap_or_default();

                // 2. Agent -> Client reverse request (has both `id` and `method`)
                if let Some(req_id) = msg.get("id").cloned() {
                    if method == "session/request_permission" {
                        let params = msg.get("params").cloned().unwrap_or(Value::Null);
                        let title = params
                            .pointer("/toolCall/title")
                            .or_else(|| params.get("title"))
                            .and_then(Value::as_str)
                            .unwrap_or("tool call")
                            .to_string();
                        let tool_call_id = params
                            .pointer("/toolCall/toolCallId")
                            .and_then(Value::as_str)
                            .map(ToString::to_string);
                        let kind = params
                            .pointer("/toolCall/kind")
                            .and_then(Value::as_str)
                            .map(ToString::to_string);
                        let raw_input = params.pointer("/toolCall/rawInput").cloned();
                        let perm_options = parse_permission_options(&params);
                        let current_mode = reader_perm_mode
                            .lock()
                            .map(|g| *g)
                            .unwrap_or(AcpPermissionMode::Ask);

                        if current_mode == AcpPermissionMode::ReadOnly {
                            if is_readonly_safe_tool(&title, kind.as_deref(), raw_input.as_ref()) {
                                let outcome = select_permission_outcome(
                                    &perm_options,
                                    AcpPermissionDecision::AllowOnce,
                                );
                                let reply = json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "result": outcome
                                });
                                if let Ok(mut raw) = serde_json::to_string(&reply) {
                                    raw.push('\n');
                                    let mut guard = reader_stdin.lock().await;
                                    let _ = guard.write_all(raw.as_bytes()).await;
                                    let _ = guard.flush().await;
                                }
                                let _ = reader_events.send(AcpEvent::PermissionApproved { title });
                            } else {
                                let outcome = select_permission_outcome(
                                    &perm_options,
                                    AcpPermissionDecision::Reject,
                                );
                                let reply = json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "result": outcome
                                });
                                if let Ok(mut raw) = serde_json::to_string(&reply) {
                                    raw.push('\n');
                                    let mut guard = reader_stdin.lock().await;
                                    let _ = guard.write_all(raw.as_bytes()).await;
                                    let _ = guard.flush().await;
                                }
                                let _ = reader_events.send(AcpEvent::PermissionResolved {
                                    request_id: format!(
                                        "readonly-{}",
                                        &Uuid::new_v4().simple().to_string()[..8]
                                    ),
                                    decision: AcpPermissionDecision::Reject,
                                    title,
                                });
                            }
                        } else if current_mode == AcpPermissionMode::AutoSession
                            || reader_auto_allow.load(Ordering::SeqCst)
                        {
                            let outcome = select_permission_outcome(
                                &perm_options,
                                AcpPermissionDecision::AllowOnce,
                            );
                            let reply = json!({
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "result": outcome
                            });
                            if let Ok(mut raw) = serde_json::to_string(&reply) {
                                raw.push('\n');
                                let mut guard = reader_stdin.lock().await;
                                let _ = guard.write_all(raw.as_bytes()).await;
                                let _ = guard.flush().await;
                            }
                            let _ = reader_events.send(AcpEvent::PermissionApproved { title });
                        } else {
                            let request_id =
                                format!("perm-{}", &Uuid::new_v4().simple().to_string()[..12]);
                            reader_perms.lock().await.insert(
                                request_id.clone(),
                                PendingPermissionEntry {
                                    rpc_id: req_id,
                                    title: title.clone(),
                                    options: perm_options.clone(),
                                },
                            );
                            let _ = reader_events.send(AcpEvent::PermissionRequest {
                                request_id,
                                tool_call_id,
                                title,
                                tool_kind: kind,
                                raw_input,
                                options: perm_options,
                            });
                        }
                    }
                    continue;
                }

                // 3. Notifications (e.g. `session/update`)
                if method == "session/update" {
                    let suppress_replay = reader_suppress_replay.load(Ordering::SeqCst);
                    if let Some(update) = msg.pointer("/params/update") {
                        let kind = update
                            .get("sessionUpdate")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        match kind {
                            "agent_message_chunk" if !suppress_replay => {
                                if let Some(text) =
                                    update.pointer("/content/text").and_then(Value::as_str)
                                {
                                    let _ = reader_events.send(AcpEvent::TextChunk {
                                        text: text.to_string(),
                                    });
                                }
                            }
                            "agent_thought_chunk" if !suppress_replay => {
                                if let Some(text) =
                                    update.pointer("/content/text").and_then(Value::as_str)
                                {
                                    let _ = reader_events.send(AcpEvent::ThoughtChunk {
                                        text: text.to_string(),
                                    });
                                }
                            }
                            "tool_call" | "tool_call_update" if !suppress_replay => {
                                let tool_call_id = update
                                    .get("toolCallId")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                let explicit_title = update
                                    .get("title")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(ToString::to_string);
                                let title = match (&tool_call_id, explicit_title) {
                                    (Some(tc_id), Some(t)) => {
                                        if let Ok(mut guard) = reader_tool_titles.lock() {
                                            guard.insert(tc_id.clone(), t.clone());
                                        }
                                        t
                                    }
                                    (Some(tc_id), None) => reader_tool_titles
                                        .lock()
                                        .ok()
                                        .and_then(|g| g.get(tc_id).cloned())
                                        .unwrap_or_else(|| tc_id.clone()),
                                    (None, Some(t)) => t,
                                    (None, None) => "tool".to_string(),
                                };
                                let status = update
                                    .get("status")
                                    .and_then(Value::as_str)
                                    .unwrap_or("running")
                                    .to_string();
                                let tool_kind = update
                                    .get("kind")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                let detail = format_tool_detail(update);
                                let raw_input =
                                    update.get("rawInput").filter(|v| !v.is_null()).cloned();
                                let raw_output =
                                    update.get("rawOutput").filter(|v| !v.is_null()).cloned();
                                let locations: Vec<String> = update
                                    .get("locations")
                                    .and_then(Value::as_array)
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|l| {
                                                l.get("path")
                                                    .and_then(Value::as_str)
                                                    .map(ToString::to_string)
                                            })
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                let _ = reader_events.send(AcpEvent::ToolCall {
                                    tool_call_id,
                                    title,
                                    status,
                                    tool_kind,
                                    detail,
                                    raw_input,
                                    raw_output,
                                    locations,
                                });
                            }
                            "current_model_update"
                            | "models_update"
                            | "available_models_update"
                            | "current_mode_update"
                            | "modes_update"
                            | "config_option_update"
                            | "session_info_update" => {
                                let parsed_models = parse_models_snapshot(update);
                                let parsed_modes = parse_modes_snapshot(update);
                                let fallback_model = extract_model_from_value(update);
                                if let Some(ref detected_model) = parsed_models
                                    .as_ref()
                                    .and_then(|ms| ms.current_model_id.clone())
                                    .or(fallback_model.clone())
                                {
                                    let changed = reader_model
                                        .lock()
                                        .map(|mut g| {
                                            if g.as_deref() != Some(detected_model.as_str()) {
                                                *g = Some(detected_model.clone());
                                                true
                                            } else {
                                                false
                                            }
                                        })
                                        .unwrap_or(false);
                                    if changed && parsed_models.is_none() && parsed_modes.is_none()
                                    {
                                        let _ = reader_events.send(AcpEvent::ModelUpdated {
                                            model: detected_model.clone(),
                                        });
                                    }
                                }
                                if parsed_models.is_some() || parsed_modes.is_some() {
                                    let mut emit_models = Vec::new();
                                    let mut emit_model_id = None;
                                    let mut emit_switch_supported = None;
                                    let mut emit_mode_id = None;
                                    let mut emit_perm_mode = None;
                                    let mut emit_remote_id = None;
                                    if let Ok(mut caps) = reader_caps.lock() {
                                        if let Some(ms) = parsed_models {
                                            if let Some(mid) = ms.current_model_id {
                                                caps.current_model_id = Some(mid);
                                            }
                                            if let Some(avail) = ms.available_models {
                                                caps.available_models = avail;
                                            }
                                            if let Some(cid) = ms.model_config_id {
                                                caps.model_config_id = Some(cid);
                                            }
                                            emit_model_id = caps.current_model_id.clone();
                                            emit_models = caps.available_models.clone();
                                            emit_switch_supported = Some(
                                                caps.available_models.len() > 1
                                                    || caps.model_config_id.is_some(),
                                            );
                                        }
                                        if let Some(md) = parsed_modes {
                                            if let Some(mid) = md.current_mode_id {
                                                caps.current_mode_id = Some(mid.clone());
                                                emit_perm_mode =
                                                    permission_mode_for_acp_mode_id(&mid);
                                                emit_mode_id = Some(mid);
                                            }
                                            if let Some(avail) = md.available_modes {
                                                caps.available_modes = avail;
                                            }
                                            if let Some(cid) = md.mode_config_id {
                                                caps.mode_config_id = Some(cid);
                                            }
                                        }
                                        if !caps.remote_session_id.is_empty() {
                                            emit_remote_id = Some(caps.remote_session_id.clone());
                                        }
                                    }
                                    if let Some(pm) = emit_perm_mode {
                                        if let Ok(mut g) = reader_perm_mode.lock() {
                                            *g = pm;
                                        }
                                        reader_auto_allow.store(
                                            pm == AcpPermissionMode::AutoSession,
                                            Ordering::SeqCst,
                                        );
                                    }
                                    let _ = reader_events.send(AcpEvent::SessionMetaUpdated {
                                        remote_session_id: emit_remote_id,
                                        model_id: emit_model_id,
                                        available_models: emit_models,
                                        model_switch_supported: emit_switch_supported,
                                        permission_mode: emit_perm_mode,
                                        mode_id: emit_mode_id,
                                    });
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }

            // Fail any remaining waiters if stdout closes
            let mut guard = reader_pending.lock().await;
            for (_, tx) in guard.drain() {
                let _ = tx.send(Err(AcpError::Closed));
            }
            reader_perms.lock().await.clear();
            warn!("ACP agent stdout reader exited");
        });

        info!(command = %resolved_cmd, cwd = %config.cwd, "spawned external ACP agent subprocess");
        Ok(Self {
            child: Arc::new(Mutex::new(Some(child))),
            stdin,
            pending,
            pending_permissions,
            permission_mode,
            session_auto_allow,
            suppress_replay_updates,
            capabilities,
            events_tx,
            reader_task: StdMutex::new(Some(reader_task)),
            next_id: AtomicU64::new(1),
            session_id: StdMutex::new(None),
            supports_load_session: AtomicBool::new(false),
            model,
        })
    }

    async fn write_json_line(&self, value: &Value) -> Result<(), AcpError> {
        let mut line = serde_json::to_string(value)?;
        line.push('\n');
        let mut guard = self.stdin.lock().await;
        guard.write_all(line.as_bytes()).await?;
        guard.flush().await?;
        Ok(())
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, AcpError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        if let Err(err) = self.write_json_line(&req).await {
            self.pending.lock().await.remove(&id);
            return Err(err);
        }

        rx.await.map_err(|_| AcpError::Closed)?
    }

    pub async fn initialize(&mut self) -> Result<Value, AcpError> {
        let result = self
            .call(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {}
                }),
            )
            .await?;
        let supports_load = result
            .pointer("/agentCapabilities/loadSession")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.supports_load_session
            .store(supports_load, Ordering::SeqCst);
        if let Some(detected_model) = extract_model_from_value(&result) {
            if let Ok(mut guard) = self.model.lock() {
                *guard = Some(detected_model);
            }
        }
        Ok(result)
    }

    pub fn supports_load_session(&self) -> bool {
        self.supports_load_session.load(Ordering::SeqCst)
    }

    pub fn set_suppress_replay_updates(&self, suppress: bool) {
        self.suppress_replay_updates
            .store(suppress, Ordering::SeqCst);
    }

    pub fn capabilities_snapshot(&self) -> AcpSessionCapabilitiesSnapshot {
        self.capabilities
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn record_session_response(&self, sid: &str, result: &Value) -> AcpSessionCapabilitiesSnapshot {
        if let Ok(mut guard) = self.session_id.lock() {
            *guard = Some(sid.to_string());
        }
        let parsed_models = parse_models_snapshot(result);
        let parsed_modes = parse_modes_snapshot(result);
        let fallback_model = extract_model_from_value(result);
        let mut snapshot = AcpSessionCapabilitiesSnapshot {
            remote_session_id: sid.to_string(),
            ..AcpSessionCapabilitiesSnapshot::default()
        };
        if let Ok(mut caps) = self.capabilities.lock() {
            caps.remote_session_id = sid.to_string();
            if let Some(ms) = parsed_models {
                if let Some(cur) = ms.current_model_id {
                    caps.current_model_id = Some(cur);
                }
                if let Some(avail) = ms.available_models {
                    caps.available_models = avail;
                }
                if let Some(cid) = ms.model_config_id {
                    caps.model_config_id = Some(cid);
                }
            }
            if caps.current_model_id.is_none() {
                caps.current_model_id = fallback_model;
            }
            if let Some(md) = parsed_modes {
                if let Some(cur) = md.current_mode_id {
                    caps.current_mode_id = Some(cur);
                }
                if let Some(avail) = md.available_modes {
                    caps.available_modes = avail;
                }
                if let Some(cid) = md.mode_config_id {
                    caps.mode_config_id = Some(cid);
                }
            }
            snapshot = caps.clone();
        }
        if let Some(ref cur_model) = snapshot.current_model_id {
            if let Ok(mut guard) = self.model.lock() {
                *guard = Some(cur_model.clone());
            }
        }
        snapshot
    }

    pub async fn start_session_with_snapshot(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        let params = Self::build_session_new_params(cwd, mcp_url, mcp_token);
        let result = self.call("session/new", params).await?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string();
        Ok(self.record_session_response(&sid, &result))
    }

    pub async fn start_session(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<String, AcpError> {
        let snap = self
            .start_session_with_snapshot(cwd, mcp_url, mcp_token)
            .await?;
        Ok(snap.remote_session_id)
    }

    pub async fn load_session(
        &mut self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        let mut params = Self::build_session_new_params(cwd, mcp_url, mcp_token);
        if let Some(obj) = params.as_object_mut() {
            obj.insert("sessionId".into(), json!(remote_session_id));
        }
        let result = self.call("session/load", params).await?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or(remote_session_id)
            .to_string();
        Ok(self.record_session_response(&sid, &result))
    }

    pub async fn set_model(&self, model_id: &str) -> Result<AcpModelSetResult, AcpError> {
        let clean_model = model_id.trim();
        if clean_model.is_empty() {
            return Err(AcpError::Rpc("modelId must not be empty".into()));
        }
        let sid = self
            .remote_session_id()
            .ok_or_else(|| AcpError::Rpc("session not started".into()))?;
        let caps = self.capabilities_snapshot();

        match self
            .call(
                "session/set_model",
                json!({
                    "sessionId": sid,
                    "modelId": clean_model
                }),
            )
            .await
        {
            Ok(_) => {
                if let Ok(mut guard) = self.capabilities.lock() {
                    guard.current_model_id = Some(clean_model.to_string());
                }
                if let Ok(mut guard) = self.model.lock() {
                    *guard = Some(clean_model.to_string());
                }
                Ok(AcpModelSetResult {
                    supported: true,
                    applied_live: true,
                    current_model_id: Some(clean_model.to_string()),
                    message: None,
                })
            }
            Err(err) if is_method_unsupported_error(&err) => {
                if let Some(config_id) = caps.model_config_id {
                    match self
                        .call(
                            "session/set_config_option",
                            json!({
                                "sessionId": sid,
                                "configId": config_id,
                                "value": clean_model
                            }),
                        )
                        .await
                    {
                        Ok(_) => {
                            if let Ok(mut guard) = self.capabilities.lock() {
                                guard.current_model_id = Some(clean_model.to_string());
                            }
                            if let Ok(mut guard) = self.model.lock() {
                                *guard = Some(clean_model.to_string());
                            }
                            return Ok(AcpModelSetResult {
                                supported: true,
                                applied_live: true,
                                current_model_id: Some(clean_model.to_string()),
                                message: None,
                            });
                        }
                        Err(cfg_err) if is_method_unsupported_error(&cfg_err) => {}
                        Err(cfg_err) => return Err(cfg_err),
                    }
                }
                Ok(AcpModelSetResult {
                    supported: false,
                    applied_live: false,
                    current_model_id: caps.current_model_id,
                    message: Some(err.to_string()),
                })
            }
            Err(err) => Err(err),
        }
    }

    pub async fn set_mode(&self, mode_id: &str) -> Result<bool, AcpError> {
        let clean_mode = mode_id.trim();
        if clean_mode.is_empty() {
            return Ok(false);
        }
        let sid = self
            .remote_session_id()
            .ok_or_else(|| AcpError::Rpc("session not started".into()))?;
        let caps = self.capabilities_snapshot();

        match self
            .call(
                "session/set_mode",
                json!({
                    "sessionId": sid,
                    "modeId": clean_mode
                }),
            )
            .await
        {
            Ok(_) => {
                if let Ok(mut guard) = self.capabilities.lock() {
                    guard.current_mode_id = Some(clean_mode.to_string());
                }
                Ok(true)
            }
            Err(err) if is_method_unsupported_error(&err) => {
                if let Some(config_id) = caps.mode_config_id {
                    match self
                        .call(
                            "session/set_config_option",
                            json!({
                                "sessionId": sid,
                                "configId": config_id,
                                "value": clean_mode
                            }),
                        )
                        .await
                    {
                        Ok(_) => {
                            if let Ok(mut guard) = self.capabilities.lock() {
                                guard.current_mode_id = Some(clean_mode.to_string());
                            }
                            return Ok(true);
                        }
                        Err(cfg_err) if is_method_unsupported_error(&cfg_err) => return Ok(false),
                        Err(cfg_err) => return Err(cfg_err),
                    }
                }
                Ok(false)
            }
            Err(err) => {
                // Unknown modeId on a server without declared availableModes should degrade gracefully.
                let msg = err.to_string().to_ascii_lowercase();
                if msg.contains("-32602") || msg.contains("invalid") || msg.contains("unknown mode")
                {
                    debug!(mode_id = %clean_mode, error = %err, "ACP agent rejected modeId; keeping local permission policy");
                    return Ok(false);
                }
                Err(err)
            }
        }
    }

    pub async fn set_permission_mode(
        &self,
        mode: AcpPermissionMode,
    ) -> Result<Option<String>, AcpError> {
        if let Ok(mut guard) = self.permission_mode.lock() {
            *guard = mode;
        }
        self.session_auto_allow
            .store(mode == AcpPermissionMode::AutoSession, Ordering::SeqCst);

        match mode {
            AcpPermissionMode::AutoSession => {
                let queued: Vec<(String, PendingPermissionEntry)> = {
                    let mut guard = self.pending_permissions.lock().await;
                    guard.drain().collect()
                };
                for (qid, qentry) in queued {
                    let qoutcome = select_permission_outcome(
                        &qentry.options,
                        AcpPermissionDecision::AllowSession,
                    );
                    let qreply = json!({
                        "jsonrpc": "2.0",
                        "id": qentry.rpc_id,
                        "result": qoutcome
                    });
                    let _ = self.write_json_line(&qreply).await;
                    let _ = self.events_tx.send(AcpEvent::PermissionResolved {
                        request_id: qid,
                        decision: AcpPermissionDecision::AllowSession,
                        title: qentry.title,
                    });
                }
            }
            AcpPermissionMode::ReadOnly => {
                self.cancel_pending_permissions().await;
            }
            AcpPermissionMode::Ask => {}
        }

        let caps = self.capabilities_snapshot();
        if self.remote_session_id().is_some() {
            let target_mode = resolve_acp_mode_id_for_permission(mode, &caps.available_modes);
            let should_sync_remote = !caps.available_modes.is_empty()
                || caps.mode_config_id.is_some()
                || mode != AcpPermissionMode::Ask;
            if should_sync_remote && self.set_mode(&target_mode).await? {
                return Ok(Some(target_mode));
            }
        }
        Ok(None)
    }

    pub fn current_permission_mode(&self) -> AcpPermissionMode {
        self.permission_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(AcpPermissionMode::Ask)
    }

    pub fn current_auto_allow(&self) -> bool {
        self.session_auto_allow.load(Ordering::SeqCst)
    }

    pub fn remote_session_id(&self) -> Option<String> {
        self.session_id.lock().ok().and_then(|g| g.clone())
    }

    pub fn model(&self) -> Option<String> {
        self.model.lock().ok().and_then(|g| g.clone())
    }

    pub async fn prompt(&self, text: &str) -> Result<Value, AcpError> {
        let sid = self
            .remote_session_id()
            .ok_or_else(|| AcpError::Rpc("session not started".into()))?;
        let result = self
            .call(
                "session/prompt",
                json!({
                    "sessionId": sid,
                    "prompt": [{ "type": "text", "text": text }]
                }),
            )
            .await?;
        let stop_reason = result
            .get("stopReason")
            .and_then(Value::as_str)
            .unwrap_or("end_turn")
            .to_string();
        let _ = self.events_tx.send(AcpEvent::TurnFinished { stop_reason });
        Ok(result)
    }

    pub async fn cancel(&self) -> Result<(), AcpError> {
        self.cancel_pending_permissions().await;
        if let Some(sid) = self.remote_session_id() {
            let notif = json!({
                "jsonrpc": "2.0",
                "method": "session/cancel",
                "params": { "sessionId": sid }
            });
            self.write_json_line(&notif).await?;
        }
        Ok(())
    }

    pub async fn has_pending_permissions(&self) -> bool {
        !self.pending_permissions.lock().await.is_empty()
    }

    pub async fn cancel_pending_permissions(&self) {
        let entries: Vec<(String, PendingPermissionEntry)> = {
            let mut guard = self.pending_permissions.lock().await;
            guard.drain().collect()
        };
        for (request_id, entry) in entries {
            let outcome = select_permission_outcome(&entry.options, AcpPermissionDecision::Reject);
            let reply = json!({
                "jsonrpc": "2.0",
                "id": entry.rpc_id,
                "result": outcome
            });
            let _ = self.write_json_line(&reply).await;
            let _ = self.events_tx.send(AcpEvent::PermissionResolved {
                request_id,
                decision: AcpPermissionDecision::Reject,
                title: entry.title,
            });
        }
    }

    pub async fn respond_permission(
        &self,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), AcpError> {
        let entry = self
            .pending_permissions
            .lock()
            .await
            .remove(request_id)
            .ok_or_else(|| AcpError::Rpc(format!("permission request '{request_id}' not found")))?;

        if decision == AcpPermissionDecision::AllowSession {
            self.session_auto_allow.store(true, Ordering::SeqCst);
            if let Ok(mut guard) = self.permission_mode.lock() {
                *guard = AcpPermissionMode::AutoSession;
            }
        }

        let outcome = select_permission_outcome(&entry.options, decision);
        let reply = json!({
            "jsonrpc": "2.0",
            "id": entry.rpc_id,
            "result": outcome
        });
        self.write_json_line(&reply).await?;
        let _ = self.events_tx.send(AcpEvent::PermissionResolved {
            request_id: request_id.to_string(),
            decision,
            title: entry.title.clone(),
        });

        // If AllowSession was selected while additional requests were queued, approve them too.
        if decision == AcpPermissionDecision::AllowSession {
            let queued: Vec<(String, PendingPermissionEntry)> = {
                let mut guard = self.pending_permissions.lock().await;
                guard.drain().collect()
            };
            for (qid, qentry) in queued {
                let qoutcome =
                    select_permission_outcome(&qentry.options, AcpPermissionDecision::AllowSession);
                let qreply = json!({
                    "jsonrpc": "2.0",
                    "id": qentry.rpc_id,
                    "result": qoutcome
                });
                let _ = self.write_json_line(&qreply).await;
                let _ = self.events_tx.send(AcpEvent::PermissionResolved {
                    request_id: qid,
                    decision: AcpPermissionDecision::AllowSession,
                    title: qentry.title,
                });
            }
        }

        Ok(())
    }

    pub async fn shutdown_ref(&self) -> Result<(), AcpError> {
        if let Ok(mut task_guard) = self.reader_task.lock() {
            if let Some(handle) = task_guard.take() {
                handle.abort();
            }
        }
        {
            let mut guard = self.pending.lock().await;
            for (_, tx) in guard.drain() {
                let _ = tx.send(Err(AcpError::Closed));
            }
        }
        self.pending_permissions.lock().await.clear();
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = child.kill().await;
        }
        Ok(())
    }

    /// Gracefully terminate external ACP agent subprocess so idle footprint returns to 0 MB.
    pub async fn shutdown(self) -> Result<(), AcpError> {
        self.shutdown_ref().await
    }
}

#[derive(Debug, Clone)]
pub struct AcpSessionSpec {
    pub session_id: String,
    pub engine: String,
    pub title: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: String,
    pub interactive_permissions: bool,
    pub permission_mode: AcpPermissionMode,
    pub model_id: Option<String>,
    pub available_models: Vec<AcpModelOption>,
    pub model_switch_supported: Option<bool>,
    pub remote_session_id: Option<String>,
    pub timeline: Vec<AcpTimelineItem>,
    pub parent_session_id: Option<String>,
}

impl Default for AcpSessionSpec {
    fn default() -> Self {
        Self {
            session_id: String::new(),
            engine: String::new(),
            title: String::new(),
            command: None,
            args: Vec::new(),
            cwd: String::new(),
            interactive_permissions: true,
            permission_mode: AcpPermissionMode::Ask,
            model_id: None,
            available_models: Vec::new(),
            model_switch_supported: None,
            remote_session_id: None,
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
    #[serde(default)]
    pub permission_mode: AcpPermissionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_session_id: Option<String>,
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
    pub permission_mode: Option<AcpPermissionMode>,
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

fn timeline_entry_to_snapshot_record(entry: AcpTimelineEntry) -> AcpTimelineItemRecord {
    match entry.kind {
        AcpTimelineMessageKind::User => AcpTimelineItemRecord::User {
            id: entry.id,
            prompt_id: entry.prompt_id,
            text: entry.text.unwrap_or_default(),
            source: entry.source,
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

struct QueuedTurnEntry {
    id: String,
    wire_text: String,
    display_text: String,
    source: Option<AcpDispatchSource>,
}

impl QueuedTurnEntry {
    fn to_public_item(&self) -> AcpQueuedPromptItem {
        AcpQueuedPromptItem {
            id: self.id.clone(),
            text: self.display_text.clone(),
            source: self.source.clone(),
        }
    }
}

struct ActiveClientHandle {
    client: Arc<AcpClient>,
    forwarder: JoinHandle<()>,
}

#[derive(Default)]
struct SessionTurnState {
    active: bool,
    queue: VecDeque<QueuedTurnEntry>,
}

struct QueuedRoutedPrompt {
    text: String,
    source_label: Option<String>,
}

struct ManagedAcpSession {
    session_id: String,
    engine: StdMutex<String>,
    title: StdMutex<String>,
    command: StdMutex<Option<String>>,
    args: StdMutex<Vec<String>>,
    cwd: StdMutex<String>,
    interactive_permissions: StdMutex<bool>,
    permission_mode: StdMutex<AcpPermissionMode>,
    model_id: StdMutex<Option<String>>,
    available_models: StdMutex<Vec<AcpModelOption>>,
    model_switch_supported: StdMutex<Option<bool>>,
    remote_session_id: StdMutex<Option<String>>,
    timeline: StdMutex<Vec<AcpTimelineItem>>,
    parent_session_id: StdMutex<Option<String>>,
    needs_context_bootstrap: AtomicBool,
    status: StdMutex<AcpSessionStatus>,
    last_error: StdMutex<Option<String>>,
    last_active: StdMutex<Instant>,
    destroyed: AtomicBool,
    turn_cancelled: AtomicBool,
    turn_text: StdMutex<String>,
    client: Mutex<Option<ActiveClientHandle>>,
    prompt_turn_lock: Mutex<()>,
    turn_state: Mutex<SessionTurnState>,
    route_tx: StdMutex<Option<tokio::sync::mpsc::UnboundedSender<QueuedRoutedPrompt>>>,
    cancel_tx: StdMutex<Option<oneshot::Sender<()>>>,
    turn_settled_notify: Arc<Notify>,
    turn_idle_notify: Arc<Notify>,
    last_recorded_seq: AtomicU64,
}

impl ManagedAcpSession {
    fn from_record(rec: widget_pkg::AcpSessionCardRecord) -> Self {
        let spec = AcpSessionSpec {
            session_id: rec.session_id,
            engine: rec.engine,
            title: rec.title,
            command: rec.command,
            args: rec.args,
            cwd: rec.cwd,
            interactive_permissions: rec.permission_mode != AcpPermissionMode::AutoSession,
            permission_mode: rec.permission_mode,
            model_id: rec.model_id.or(rec.model),
            available_models: rec.available_models,
            model_switch_supported: Some(rec.model_switch_supported),
            remote_session_id: rec.remote_session_id,
            timeline: rec.timeline,
            parent_session_id: rec.parent_session_id,
        };
        let sess = Self::new(spec);
        sess.set_status_state(rec.status, rec.last_error);
        sess
    }

    fn new(spec: AcpSessionSpec) -> Self {
        let clean_title = if spec.title.trim().is_empty() {
            derive_default_acp_title(&spec.engine, &spec.cwd)
        } else {
            spec.title.trim().to_string()
        };
        let initial_perm_mode =
            if !spec.interactive_permissions && spec.permission_mode == AcpPermissionMode::Ask {
                AcpPermissionMode::AutoSession
            } else {
                spec.permission_mode
            };
        Self {
            session_id: spec.session_id,
            engine: StdMutex::new(spec.engine),
            title: StdMutex::new(clean_title),
            command: StdMutex::new(spec.command),
            args: StdMutex::new(spec.args),
            cwd: StdMutex::new(spec.cwd),
            interactive_permissions: StdMutex::new(acp_permission_mode_is_interactive(
                initial_perm_mode,
            )),
            permission_mode: StdMutex::new(initial_perm_mode),
            model_id: StdMutex::new(spec.model_id),
            available_models: StdMutex::new(spec.available_models),
            model_switch_supported: StdMutex::new(spec.model_switch_supported),
            remote_session_id: StdMutex::new(spec.remote_session_id),
            timeline: StdMutex::new(spec.timeline),
            parent_session_id: StdMutex::new(spec.parent_session_id),
            needs_context_bootstrap: AtomicBool::new(false),
            status: StdMutex::new(AcpSessionStatus::Idle),
            last_error: StdMutex::new(None),
            last_active: StdMutex::new(Instant::now()),
            destroyed: AtomicBool::new(false),
            turn_cancelled: AtomicBool::new(false),
            turn_text: StdMutex::new(String::new()),
            client: Mutex::new(None),
            prompt_turn_lock: Mutex::new(()),
            turn_state: Mutex::new(SessionTurnState::default()),
            route_tx: StdMutex::new(None),
            cancel_tx: StdMutex::new(None),
            turn_settled_notify: Arc::new(Notify::new()),
            turn_idle_notify: Arc::new(Notify::new()),
            last_recorded_seq: AtomicU64::new(0),
        }
    }

    fn snapshot_meta(&self) -> (String, String, String) {
        let engine = self.engine.lock().map(|g| g.clone()).unwrap_or_default();
        let title = self.title.lock().map(|g| g.clone()).unwrap_or_default();
        let cwd = self.cwd.lock().map(|g| g.clone()).unwrap_or_default();
        (engine, title, cwd)
    }

    fn current_permission_mode(&self) -> AcpPermissionMode {
        self.permission_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(AcpPermissionMode::Ask)
    }

    fn current_model_state(&self) -> (Option<String>, Vec<AcpModelOption>, Option<bool>) {
        let model_id = self.model_id.lock().ok().and_then(|g| g.clone());
        let avail = self
            .available_models
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let supported = self.model_switch_supported.lock().ok().and_then(|g| *g);
        (model_id, avail, supported)
    }

    fn current_remote_session_id(&self) -> Option<String> {
        self.remote_session_id.lock().ok().and_then(|g| g.clone())
    }

    fn timeline_snapshot(&self) -> Vec<AcpTimelineItem> {
        self.timeline.lock().map(|g| g.clone()).unwrap_or_default()
    }

    fn record_timeline_item(&self, item: AcpTimelineItem) {
        if let Ok(mut guard) = self.timeline.lock() {
            push_timeline_item(&mut guard, item);
        }
    }

    fn apply_timeline_event(&self, evt: &AcpEvent, seq: u64, ts: i64) {
        if let Ok(mut guard) = self.timeline.lock() {
            apply_event_to_timeline(&mut guard, &self.session_id, evt, seq, ts);
        }
    }

    fn current_status(&self) -> AcpSessionStatus {
        self.status
            .lock()
            .map(|g| *g)
            .unwrap_or(AcpSessionStatus::Idle)
    }

    fn current_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
    }

    fn touch_active(&self) {
        if let Ok(mut g) = self.last_active.lock() {
            *g = Instant::now();
        }
    }

    fn set_status_state(&self, status: AcpSessionStatus, error: Option<String>) {
        if let Ok(mut g) = self.status.lock() {
            *g = status;
        }
        if let Ok(mut g) = self.last_error.lock() {
            *g = error;
        }
    }

    fn update_config(&self, spec: &AcpSessionSpec) {
        if let Ok(mut g) = self.engine.lock() {
            *g = spec.engine.clone();
        }
        if let Ok(mut g) = self.title.lock() {
            *g = if spec.title.trim().is_empty() {
                derive_default_acp_title(&spec.engine, &spec.cwd)
            } else {
                spec.title.trim().to_string()
            };
        }
        if let Ok(mut g) = self.command.lock() {
            *g = spec.command.clone();
        }
        if let Ok(mut g) = self.args.lock() {
            *g = spec.args.clone();
        }
        if let Ok(mut g) = self.cwd.lock() {
            *g = spec.cwd.clone();
        }
        if spec.parent_session_id.is_some() {
            if let Ok(mut g) = self.parent_session_id.lock() {
                *g = spec.parent_session_id.clone();
            }
        }
        if spec.model_id.is_some() {
            if let Ok(mut g) = self.model_id.lock() {
                *g = spec.model_id.clone();
            }
        }
        if !spec.available_models.is_empty() {
            if let Ok(mut g) = self.available_models.lock() {
                *g = spec.available_models.clone();
            }
        }
        if spec.model_switch_supported.is_some() {
            if let Ok(mut g) = self.model_switch_supported.lock() {
                *g = spec.model_switch_supported;
            }
        }
        if spec.permission_mode != AcpPermissionMode::Ask || !spec.interactive_permissions {
            let mode = if !spec.interactive_permissions
                && spec.permission_mode == AcpPermissionMode::Ask
            {
                AcpPermissionMode::AutoSession
            } else {
                spec.permission_mode
            };
            if let Ok(mut g) = self.permission_mode.lock() {
                *g = mode;
            }
            if let Ok(mut g) = self.interactive_permissions.lock() {
                *g = acp_permission_mode_is_interactive(mode);
            }
        }
        if spec.remote_session_id.is_some() {
            if let Ok(mut g) = self.remote_session_id.lock() {
                *g = spec.remote_session_id.clone();
            }
        }
        if !spec.timeline.is_empty() {
            if let Ok(mut g) = self.timeline.lock() {
                *g = spec.timeline.clone();
            }
        }
    }

    fn to_status_info(&self, connected: bool, mcp_url: &str) -> AcpSessionStatusInfo {
        let (engine, title, cwd) = self.snapshot_meta();
        let (model_id, available_models, model_switch_supported) = self.current_model_state();
        AcpSessionStatusInfo {
            session_id: self.session_id.clone(),
            engine,
            title,
            cwd,
            connected,
            status: self.current_status(),
            last_error: self.current_error(),
            mcp_url: mcp_url.to_string(),
            model_id,
            available_models,
            model_switch_supported,
            permission_mode: self.current_permission_mode(),
            remote_session_id: self.current_remote_session_id(),
        }
    }
}

type EngineCommandOverrides = Arc<StdMutex<HashMap<String, (String, Vec<String>)>>>;

#[derive(Clone)]
pub struct AcpSessionPool {
    sessions: Arc<Mutex<HashMap<String, Arc<ManagedAcpSession>>>>,
    engine_overrides: EngineCommandOverrides,
    spawn_gate: Arc<Mutex<()>>,
    events_tx: broadcast::Sender<AcpSessionEvent>,
    event_seq: Arc<AtomicU64>,
    bus: EventBus,
    mcp_url: String,
    mcp_token: String,
}

impl AcpSessionPool {
    pub fn new(bus: EventBus, mcp_url: String, mcp_token: String) -> Self {
        let (events_tx, _) = broadcast::channel(1024);
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            engine_overrides: Arc::new(StdMutex::new(HashMap::new())),
            spawn_gate: Arc::new(Mutex::new(())),
            events_tx,
            event_seq: Arc::new(AtomicU64::new(1)),
            bus,
            mcp_url,
            mcp_token,
        }
    }

    /// Override command resolution for a given engine ID (used in integration tests).
    pub fn set_engine_command_override(
        &self,
        engine: &str,
        command: impl Into<String>,
        args: Vec<String>,
    ) {
        let key = normalize_engine_id(engine)
            .unwrap_or(engine.trim())
            .to_string();
        if let Ok(mut guard) = self.engine_overrides.lock() {
            guard.insert(key, (command.into(), args));
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AcpSessionEvent> {
        self.events_tx.subscribe()
    }

    pub fn mcp_url(&self) -> &str {
        &self.mcp_url
    }

    fn emit_event_recorded(&self, session: &ManagedAcpSession, engine: &str, event: AcpEvent) {
        let seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
        let ts = EventBus::now_ms();
        session.last_recorded_seq.store(seq, Ordering::SeqCst);
        let _ = self.events_tx.send(AcpSessionEvent {
            session_id: session.session_id.clone(),
            engine: engine.to_string(),
            seq,
            ts,
            event,
        });
    }

    fn emit_user_prompt_recorded(
        &self,
        session: &ManagedAcpSession,
        engine: &str,
        prompt_id: String,
        display_text: String,
        source: Option<AcpDispatchSource>,
    ) {
        let ts = EventBus::now_ms();
        self.bus.acp_state().append_user_prompt_with_source(
            &session.session_id,
            &display_text,
            Some(&prompt_id),
            source.clone(),
            ts,
        );
        session.record_timeline_item(AcpTimelineItem::User {
            id: prompt_id.clone(),
            text: display_text.clone(),
            ts,
        });
        let updated_tl = session.timeline_snapshot();
        let _ = self
            .bus
            .store()
            .update_acp_session_timeline(&session.session_id, &updated_tl, ts);
        self.emit_event_recorded(
            session,
            engine,
            AcpEvent::UserPrompt {
                prompt_id: Some(prompt_id),
                text: display_text,
                source,
                source_label: None,
            },
        );
    }

    fn emit_event(&self, session_id: &str, engine: &str, event: AcpEvent) {
        let seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
        let ts = EventBus::now_ms();
        let _ = self.events_tx.send(AcpSessionEvent {
            session_id: session_id.to_string(),
            engine: engine.to_string(),
            seq,
            ts,
            event,
        });
    }

    fn sync_status(
        bus: &EventBus,
        events_tx: &broadcast::Sender<AcpSessionEvent>,
        event_seq: &AtomicU64,
        session: &ManagedAcpSession,
        status: AcpSessionStatus,
        error_message: Option<String>,
        emit_status_event: bool,
    ) {
        if session.destroyed.load(Ordering::SeqCst) {
            return;
        }
        let prev = session.current_status();
        let prev_err = session.current_error();
        session.set_status_state(status, error_message.clone());

        let now_ms = EventBus::now_ms();
        let (engine, title, cwd) = session.snapshot_meta();
        let _ = bus.store().update_acp_session_status(
            &session.session_id,
            status,
            error_message.as_deref(),
            now_ms,
        );
        bus.acp_state().update_status(
            &session.session_id,
            status,
            error_message.as_deref(),
            now_ms,
        );

        if prev != status || prev_err != error_message {
            bus.publish_acp_session_status(
                &session.session_id,
                &engine,
                &cwd,
                &title,
                status,
                error_message.as_deref(),
            );
            if emit_status_event {
                let seq = event_seq.fetch_add(1, Ordering::Relaxed);
                let _ = events_tx.send(AcpSessionEvent {
                    session_id: session.session_id.clone(),
                    engine,
                    seq,
                    ts: now_ms,
                    event: AcpEvent::StatusChanged {
                        status,
                        message: error_message,
                    },
                });
            }
        }
    }

    fn build_live_meta(
        &self,
        session: &ManagedAcpSession,
        connected: bool,
        canvas_override: Option<&str>,
    ) -> AcpLiveSessionMeta {
        let session_id = &session.session_id;
        let (engine, title, cwd) = session.snapshot_meta();
        let status = session.current_status();
        let last_error = session.current_error();
        let now_ms = EventBus::now_ms();
        let stored = self.bus.store().get_acp_session(session_id).ok().flatten();
        let existing = self.bus.acp_state().get_live_session(session_id);
        let active_canvas = self
            .bus
            .store()
            .load_desktop_settings()
            .map(|s| s.active_canvas_id)
            .unwrap_or_else(|_| "default".to_string());
        let is_drawer = session_id == ACP_DRAWER_SESSION_ID;
        let canvas_id = canvas_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| stored.as_ref().map(|r| r.canvas_id.clone()))
            .or_else(|| existing.as_ref().map(|m| m.canvas_id.clone()))
            .unwrap_or(active_canvas);
        AcpLiveSessionMeta {
            session_id: session_id.to_string(),
            canvas_id,
            title,
            engine,
            model: stored
                .as_ref()
                .and_then(|r| r.model.clone().or_else(|| r.model_id.clone()))
                .or_else(|| session.current_model_state().0)
                .or_else(|| existing.as_ref().and_then(|m| m.model.clone())),
            permission_mode: stored
                .as_ref()
                .map(|r| r.permission_mode)
                .or_else(|| existing.as_ref().map(|m| m.permission_mode))
                .unwrap_or_else(|| session.current_permission_mode()),
            cwd,
            remote_session_id: stored
                .as_ref()
                .and_then(|r| r.remote_session_id.clone())
                .or_else(|| session.current_remote_session_id())
                .or_else(|| existing.as_ref().and_then(|m| m.remote_session_id.clone())),
            status,
            last_error,
            archived: stored
                .as_ref()
                .is_some_and(|r| r.archived || r.archived_at.is_some()),
            visible: stored.as_ref().is_none_or(|r| r.visible),
            connected,
            is_drawer,
            created_at: stored
                .as_ref()
                .map(|r| r.created_at)
                .or_else(|| existing.as_ref().map(|m| m.created_at))
                .unwrap_or(now_ms),
            updated_at: stored
                .as_ref()
                .map(|r| r.updated_at)
                .or_else(|| existing.as_ref().map(|m| m.updated_at))
                .unwrap_or(now_ms),
        }
    }

    pub async fn register_session(&self, spec: AcpSessionSpec) -> AcpSessionStatusInfo {
        self.register_session_in_canvas(spec, None).await
    }

    pub async fn register_session_in_canvas(
        &self,
        spec: AcpSessionSpec,
        canvas_id: Option<&str>,
    ) -> AcpSessionStatusInfo {
        let mut guard = self.sessions.lock().await;
        let session = if let Some(existing) = guard.get(&spec.session_id) {
            existing.update_config(&spec);
            existing.clone()
        } else {
            let created = Arc::new(ManagedAcpSession::new(spec));
            guard.insert(created.session_id.clone(), created.clone());
            created
        };
        drop(guard);

        let connected = session.client.lock().await.is_some();
        let meta = self.build_live_meta(&session, connected, canvas_id);
        self.bus.acp_state().register_session(meta);
        session.to_status_info(connected, &self.mcp_url)
    }

    pub async fn set_session_canvas(&self, session_id: &str, canvas_id: &str) {
        let Some(sess) = self.sessions.lock().await.get(session_id).cloned() else {
            return;
        };
        let connected = sess.client.lock().await.is_some();
        let meta = self.build_live_meta(&sess, connected, Some(canvas_id));
        self.bus.acp_state().register_session(meta);
    }

    pub async fn hydrate_from_store(&self) {
        let Ok(records) = self.bus.store().list_acp_sessions(None) else {
            return;
        };
        for mut rec in records {
            if matches!(
                rec.status,
                AcpSessionStatus::Running | AcpSessionStatus::Waiting
            ) {
                rec.status = AcpSessionStatus::Idle;
                let _ = self.bus.store().update_acp_session_status(
                    &rec.session_id,
                    AcpSessionStatus::Idle,
                    rec.last_error.as_deref(),
                    EventBus::now_ms(),
                );
            }
            let live_meta = AcpLiveSessionMeta {
                session_id: rec.session_id.clone(),
                canvas_id: rec.canvas_id.clone(),
                title: rec.title.clone(),
                engine: rec.engine.clone(),
                model: rec.model.clone().or_else(|| rec.model_id.clone()),
                permission_mode: rec.permission_mode,
                cwd: rec.cwd.clone(),
                remote_session_id: rec.remote_session_id.clone(),
                status: rec.status,
                last_error: rec.last_error.clone(),
                archived: rec.archived || rec.archived_at.is_some(),
                visible: rec.visible,
                connected: false,
                is_drawer: rec.session_id == ACP_DRAWER_SESSION_ID,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            };
            self.bus.acp_state().register_session(live_meta);

            if !rec.visible || rec.archived || rec.archived_at.is_some() {
                continue;
            }
            let sid = rec.session_id.clone();
            let session = Arc::new(ManagedAcpSession::from_record(rec));
            self.sessions.lock().await.insert(sid, session);
        }
    }

    async fn get_or_load_session(
        &self,
        session_id: &str,
    ) -> Result<Arc<ManagedAcpSession>, AcpError> {
        if let Some(sess) = self.sessions.lock().await.get(session_id).cloned() {
            return Ok(sess);
        }
        if let Ok(Some(rec)) = self.bus.store().get_acp_session(session_id) {
            let live_meta = AcpLiveSessionMeta {
                session_id: rec.session_id.clone(),
                canvas_id: rec.canvas_id.clone(),
                title: rec.title.clone(),
                engine: rec.engine.clone(),
                model: rec.model.clone().or_else(|| rec.model_id.clone()),
                permission_mode: rec.permission_mode,
                cwd: rec.cwd.clone(),
                remote_session_id: rec.remote_session_id.clone(),
                status: rec.status,
                last_error: rec.last_error.clone(),
                archived: rec.archived || rec.archived_at.is_some(),
                visible: rec.visible,
                connected: false,
                is_drawer: rec.session_id == ACP_DRAWER_SESSION_ID,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            };
            self.bus.acp_state().register_session(live_meta);

            let sess = Arc::new(ManagedAcpSession::from_record(rec));
            let mut guard = self.sessions.lock().await;
            return Ok(guard.entry(session_id.to_string()).or_insert(sess).clone());
        }
        Err(AcpError::SessionNotFound(session_id.to_string()))
    }

    fn resolve_session_command(
        &self,
        session: &ManagedAcpSession,
        engine: &str,
    ) -> Result<(String, Vec<String>), AcpError> {
        let cmd_opt = session.command.lock().ok().and_then(|g| g.clone());
        let args_val = session.args.lock().map(|g| g.clone()).unwrap_or_default();
        if cmd_opt
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
        {
            return resolve_agent_command_for_engine(engine, cmd_opt.as_deref(), Some(&args_val));
        }
        let norm_key = normalize_engine_id(engine).unwrap_or(engine.trim());
        if let Ok(overrides) = self.engine_overrides.lock() {
            if let Some((cmd, args)) = overrides
                .get(norm_key)
                .or_else(|| overrides.get(engine.trim()))
            {
                return Ok((cmd.clone(), args.clone()));
            }
        }
        resolve_agent_command_for_engine(engine, None, Some(&args_val))
    }

    async fn ensure_started(
        &self,
        session: &Arc<ManagedAcpSession>,
    ) -> Result<Arc<AcpClient>, AcpError> {
        let mut client_guard = session.client.lock().await;
        if let Some(existing) = client_guard.as_ref() {
            if !existing.forwarder.is_finished() {
                return Ok(existing.client.clone());
            }
            let _ = existing.client.shutdown_ref().await;
            *client_guard = None;
        }

        let (engine, _, cwd) = session.snapshot_meta();
        if !Path::new(&cwd).is_dir() {
            return Err(AcpError::InvalidCwd(cwd));
        }

        let (raw_cmd, raw_args) = self.resolve_session_command(session, &engine)?;
        let perm_mode = session.current_permission_mode();
        let mut client = AcpClient::spawn_with_options(
            &AcpAgentConfig {
                command: raw_cmd,
                args: raw_args,
                cwd: cwd.clone(),
            },
            AcpClientOptions {
                interactive_permissions: acp_permission_mode_is_interactive(perm_mode),
                permission_mode: Some(perm_mode),
            },
        )
        .await?;

        client.initialize().await?;
        let existing_remote = session.current_remote_session_id();
        let tl_snapshot = session.timeline_snapshot();
        let has_timeline = tl_snapshot.len() > 1
            || tl_snapshot
                .iter()
                .any(|item| !matches!(item, AcpTimelineItem::User { .. }));
        let mut used_load = false;
        let snap = if let Some(ref rid) = existing_remote {
            if client.supports_load_session() {
                client.set_suppress_replay_updates(has_timeline);
                let loaded = client
                    .load_session(rid, &cwd, &self.mcp_url, &self.mcp_token)
                    .await;
                client.set_suppress_replay_updates(false);
                match loaded {
                    Ok(s) => {
                        used_load = true;
                        s
                    }
                    Err(err) => {
                        debug!(
                            session_id = %session.session_id,
                            remote_session_id = %rid,
                            error = %err,
                            "session/load unavailable or rejected; starting fresh remote session with context"
                        );
                        client
                            .start_session_with_snapshot(&cwd, &self.mcp_url, &self.mcp_token)
                            .await?
                    }
                }
            } else {
                client
                    .start_session_with_snapshot(&cwd, &self.mcp_url, &self.mcp_token)
                    .await?
            }
        } else {
            client
                .start_session_with_snapshot(&cwd, &self.mcp_url, &self.mcp_token)
                .await?
        };

        if !used_load && has_timeline {
            session
                .needs_context_bootstrap
                .store(true, Ordering::SeqCst);
        } else if used_load {
            session
                .needs_context_bootstrap
                .store(false, Ordering::SeqCst);
        }

        // Apply previously persisted/chosen model preference if the agent supports it.
        let desired_model = session.model_id.lock().ok().and_then(|g| g.clone());
        let mut final_model = snap.current_model_id.clone();
        let mut final_switch_supported =
            if snap.available_models.is_empty() && snap.model_config_id.is_none() {
                session.model_switch_supported.lock().ok().and_then(|g| *g)
            } else {
                Some(snap.available_models.len() > 1 || snap.model_config_id.is_some())
            };

        if let Some(pref_model) = desired_model {
            let differs = final_model.as_deref() != Some(pref_model.as_str());
            let in_list = snap.available_models.is_empty()
                || snap
                    .available_models
                    .iter()
                    .any(|m| m.model_id == pref_model);
            if differs && in_list {
                match client.set_model(&pref_model).await {
                    Ok(res) if res.supported => {
                        final_model = res.current_model_id.or(Some(pref_model));
                    }
                    Ok(res) => {
                        final_switch_supported = Some(false);
                        if res.current_model_id.is_some() {
                            final_model = res.current_model_id;
                        }
                    }
                    Err(err) => {
                        debug!(
                            session_id = %session.session_id,
                            model_id = %pref_model,
                            error = %err,
                            "initial model preference could not be applied"
                        );
                    }
                }
            } else if final_model.is_none() {
                final_model = Some(pref_model);
            }
        }

        // Apply permission mode to engine if not default Ask or agent supports modes.
        let mut active_mode_id = snap.current_mode_id.clone();
        if perm_mode != AcpPermissionMode::Ask
            || !snap.available_modes.is_empty()
            || snap.mode_config_id.is_some()
        {
            if let Ok(Some(applied_mode)) = client.set_permission_mode(perm_mode).await {
                active_mode_id = Some(applied_mode);
            }
        }

        let now = EventBus::now_ms();
        if let Ok(mut g) = session.remote_session_id.lock() {
            *g = Some(snap.remote_session_id.clone());
        }
        if final_model.is_some() {
            if let Ok(mut g) = session.model_id.lock() {
                *g = final_model.clone();
            }
        }
        if !snap.available_models.is_empty() {
            if let Ok(mut g) = session.available_models.lock() {
                *g = snap.available_models.clone();
            }
        }
        if let Ok(mut g) = session.model_switch_supported.lock() {
            *g = final_switch_supported;
        }
        let persisted_models = session
            .available_models
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let _ = self.bus.store().update_acp_session_remote_id(
            &session.session_id,
            Some(&snap.remote_session_id),
            now,
        );
        let _ = self.bus.store().update_acp_session_model(
            &session.session_id,
            final_model.as_deref(),
            &persisted_models,
            final_switch_supported.unwrap_or(true),
            now,
        );
        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: Some(snap.remote_session_id.clone()),
                model_id: final_model.clone(),
                available_models: persisted_models,
                model_switch_supported: final_switch_supported,
                permission_mode: Some(perm_mode),
                mode_id: active_mode_id,
            },
        );

        let started_ts = EventBus::now_ms();
        if self
            .bus
            .acp_state()
            .get_live_session(&session.session_id)
            .is_none()
        {
            let meta = self.build_live_meta(session, true, None);
            self.bus.acp_state().register_session(meta);
        } else {
            self.bus
                .acp_state()
                .set_connected(&session.session_id, true, started_ts);
        }
        let client_model = client.model();
        self.bus.acp_state().update_remote_meta(
            &session.session_id,
            client.remote_session_id().as_deref(),
            final_model.as_deref().or(client_model.as_deref()),
            started_ts,
        );
        self.bus
            .acp_state()
            .set_permission_mode(&session.session_id, perm_mode, started_ts);

        let client_arc = Arc::new(client);
        let mut rx = client_arc.subscribe();
        let fwd_session = session.clone();
        let fwd_client = client_arc.clone();
        let fwd_bus = self.bus.clone();
        let pool_events_tx = self.events_tx.clone();
        let seq_counter = self.event_seq.clone();

        let forwarder = tokio::spawn(async move {
            while let Ok(evt) = rx.recv().await {
                if fwd_session.destroyed.load(Ordering::SeqCst) {
                    break;
                }
                fwd_session.touch_active();
                let seq = seq_counter.fetch_add(1, Ordering::Relaxed);
                let (cur_engine, _, _) = fwd_session.snapshot_meta();
                let now_ms = EventBus::now_ms();

                match &evt {
                    AcpEvent::TextChunk { text } => {
                        if let Ok(mut buf) = fwd_session.turn_text.lock() {
                            buf.push_str(text);
                        }
                        fwd_bus.acp_state().append_text_chunk(
                            &fwd_session.session_id,
                            text,
                            now_ms,
                        );
                    }
                    AcpEvent::ThoughtChunk { text } => {
                        fwd_bus.acp_state().append_thought_chunk(
                            &fwd_session.session_id,
                            text,
                            now_ms,
                        );
                    }
                    AcpEvent::ToolCall {
                        tool_call_id,
                        title,
                        status,
                        tool_kind,
                        detail,
                        raw_input,
                        raw_output,
                        locations,
                    } => {
                        let title_explicit =
                            title != "tool" && tool_call_id.as_deref() != Some(title.as_str());
                        fwd_bus.acp_state().record_tool_call(
                            &fwd_session.session_id,
                            AcpToolCallDelta {
                                tool_call_id: tool_call_id.clone(),
                                title: title.clone(),
                                title_explicit,
                                status: status.clone(),
                                tool_kind: tool_kind.clone(),
                                detail: detail.clone(),
                                raw_input: raw_input.clone(),
                                raw_output: raw_output.clone(),
                                locations: locations.clone(),
                            },
                            now_ms,
                        );
                    }
                    AcpEvent::PermissionRequest {
                        request_id,
                        tool_call_id,
                        title,
                        tool_kind,
                        raw_input,
                        options,
                    } => {
                        fwd_bus.acp_state().record_permission_request(
                            &fwd_session.session_id,
                            AcpPermissionDelta {
                                request_id: request_id.clone(),
                                tool_call_id: tool_call_id.clone(),
                                title: title.clone(),
                                tool_kind: tool_kind.clone(),
                                raw_input: raw_input.clone(),
                                options: options.clone(),
                            },
                            now_ms,
                        );
                        Self::sync_status(
                            &fwd_bus,
                            &pool_events_tx,
                            &seq_counter,
                            &fwd_session,
                            AcpSessionStatus::Waiting,
                            None,
                            true,
                        );
                    }
                    AcpEvent::PermissionResolved {
                        request_id,
                        decision,
                        ..
                    } => {
                        fwd_bus.acp_state().record_permission_resolved(
                            &fwd_session.session_id,
                            request_id,
                            *decision,
                            now_ms,
                        );
                        if !fwd_client.has_pending_permissions().await
                            && fwd_session.current_status() == AcpSessionStatus::Waiting
                        {
                            Self::sync_status(
                                &fwd_bus,
                                &pool_events_tx,
                                &seq_counter,
                                &fwd_session,
                                AcpSessionStatus::Running,
                                None,
                                true,
                            );
                        }
                    }
                    AcpEvent::ModelUpdated { model } => {
                        fwd_bus.acp_state().update_remote_meta(
                            &fwd_session.session_id,
                            None,
                            Some(model),
                            now_ms,
                        );
                    }
                    AcpEvent::SessionMetaUpdated {
                        remote_session_id,
                        model_id,
                        available_models,
                        model_switch_supported,
                        permission_mode,
                        ..
                    } => {
                        if let Some(rid) = remote_session_id {
                            if let Ok(mut g) = fwd_session.remote_session_id.lock() {
                                *g = Some(rid.clone());
                            }
                            let _ = fwd_bus.store().update_acp_session_remote_id(
                                &fwd_session.session_id,
                                Some(rid),
                                now_ms,
                            );
                        }
                        if model_id.is_some()
                            || !available_models.is_empty()
                            || model_switch_supported.is_some()
                        {
                            if let Some(mid) = model_id {
                                if let Ok(mut g) = fwd_session.model_id.lock() {
                                    *g = Some(mid.clone());
                                }
                            }
                            if !available_models.is_empty() {
                                if let Ok(mut g) = fwd_session.available_models.lock() {
                                    *g = available_models.clone();
                                }
                            }
                            if let Some(sup) = model_switch_supported {
                                if let Ok(mut g) = fwd_session.model_switch_supported.lock() {
                                    *g = Some(*sup);
                                }
                            }
                            let cur_avail = fwd_session
                                .available_models
                                .lock()
                                .map(|g| g.clone())
                                .unwrap_or_default();
                            let cur_mid = fwd_session.model_id.lock().ok().and_then(|g| g.clone());
                            let cur_sup = fwd_session
                                .model_switch_supported
                                .lock()
                                .ok()
                                .and_then(|g| *g);
                            let _ = fwd_bus.store().update_acp_session_model(
                                &fwd_session.session_id,
                                cur_mid.as_deref(),
                                &cur_avail,
                                cur_sup.unwrap_or(true),
                                now_ms,
                            );
                        }
                        fwd_bus.acp_state().update_remote_meta(
                            &fwd_session.session_id,
                            remote_session_id.as_deref(),
                            model_id.as_deref(),
                            now_ms,
                        );
                        if let Some(pm) = permission_mode {
                            if let Ok(mut g) = fwd_session.permission_mode.lock() {
                                *g = *pm;
                            }
                            fwd_bus.acp_state().set_permission_mode(
                                &fwd_session.session_id,
                                *pm,
                                now_ms,
                            );
                        }
                    }
                    AcpEvent::Error { message } => {
                        fwd_bus.acp_state().record_error(
                            &fwd_session.session_id,
                            message,
                            message,
                            now_ms,
                        );
                    }
                    AcpEvent::TurnFinished { .. } => {
                        fwd_bus.acp_state().flush_session(&fwd_session.session_id);
                    }
                    AcpEvent::PermissionApproved { .. }
                    | AcpEvent::StatusChanged { .. }
                    | AcpEvent::UserPrompt { .. }
                    | AcpEvent::QueueUpdated { .. } => {}
                }

                fwd_session.apply_timeline_event(&evt, seq, now_ms);
                let should_flush_timeline = matches!(
                    &evt,
                    AcpEvent::TurnFinished { .. }
                        | AcpEvent::PermissionRequest { .. }
                        | AcpEvent::PermissionResolved { .. }
                        | AcpEvent::Error { .. }
                );

                let is_turn_finished = matches!(&evt, AcpEvent::TurnFinished { .. });
                let stop_reason_copy = match &evt {
                    AcpEvent::TurnFinished { stop_reason } => Some(stop_reason.clone()),
                    _ => None,
                };

                fwd_session.last_recorded_seq.store(seq, Ordering::SeqCst);
                let _ = pool_events_tx.send(AcpSessionEvent {
                    session_id: fwd_session.session_id.clone(),
                    engine: cur_engine,
                    seq,
                    ts: now_ms,
                    event: evt,
                });

                if is_turn_finished {
                    let was_cancelled = fwd_session.turn_cancelled.load(Ordering::SeqCst);
                    let turn_text = fwd_session
                        .turn_text
                        .lock()
                        .map(|mut g| std::mem::take(&mut *g))
                        .unwrap_or_default();
                    let next_status = if was_cancelled {
                        AcpSessionStatus::Idle
                    } else {
                        infer_turn_finished_status(
                            stop_reason_copy.as_deref().unwrap_or("end_turn"),
                            &turn_text,
                        )
                    };
                    Self::sync_status(
                        &fwd_bus,
                        &pool_events_tx,
                        &seq_counter,
                        &fwd_session,
                        next_status,
                        None,
                        true,
                    );
                    fwd_session.turn_settled_notify.notify_waiters();
                }

                if should_flush_timeline {
                    let tl = fwd_session.timeline_snapshot();
                    let _ = fwd_bus.store().update_acp_session_timeline(
                        &fwd_session.session_id,
                        &tl,
                        now_ms,
                    );
                }
            }
            fwd_bus
                .acp_state()
                .set_connected(&fwd_session.session_id, false, EventBus::now_ms());
            fwd_bus.acp_state().flush_session(&fwd_session.session_id);
        });

        *client_guard = Some(ActiveClientHandle {
            client: client_arc.clone(),
            forwarder,
        });

        Ok(client_arc)
    }

    pub async fn connect_session(
        &self,
        spec: AcpSessionSpec,
    ) -> Result<AcpSessionStatusInfo, AcpError> {
        self.connect_session_in_canvas(spec, None).await
    }

    pub async fn connect_session_in_canvas(
        &self,
        spec: AcpSessionSpec,
        canvas_id: Option<&str>,
    ) -> Result<AcpSessionStatusInfo, AcpError> {
        let info = self.register_session_in_canvas(spec, canvas_id).await;
        let session = self.get_or_load_session(&info.session_id).await?;
        let _ = self.ensure_started(&session).await?;
        Self::sync_status(
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Idle,
            None,
            true,
        );
        Ok(session.to_status_info(true, &self.mcp_url))
    }

    pub async fn active_running_session_count(&self) -> usize {
        let mut running_ids = HashSet::new();
        {
            let guard = self.sessions.lock().await;
            for (sid, sess) in guard.iter() {
                if sid == ACP_DRAWER_SESSION_ID || sess.destroyed.load(Ordering::SeqCst) {
                    continue;
                }
                if sess.current_status() == AcpSessionStatus::Running {
                    running_ids.insert(sid.clone());
                }
            }
        }
        if let Ok(records) = self.bus.store().list_acp_sessions(None) {
            let live_guard = self.sessions.lock().await;
            for rec in records {
                if rec.session_id == ACP_DRAWER_SESSION_ID
                    || live_guard.contains_key(&rec.session_id)
                {
                    continue;
                }
                if rec.status == AcpSessionStatus::Running {
                    running_ids.insert(rec.session_id);
                }
            }
        }
        running_ids.len()
    }

    /// Spawn a new ACP session card on `params.canvas_id`, placing it cleanly via outer
    /// `RenderedBox` geometry and enforcing `DesktopSettings.max_concurrent_acp_sessions`.
    pub async fn spawn_session_card(
        &self,
        params: AcpSpawnParams,
    ) -> Result<AcpSpawnOutcome, AcpError> {
        let _gate = self.spawn_gate.lock().await;

        let settings = self.bus.store().load_desktop_settings().unwrap_or_default();
        let limit = settings.max_concurrent_acp_sessions.max(1) as usize;
        let running = self.active_running_session_count().await;
        if running >= limit {
            return Err(AcpError::ConcurrencyLimitReached { running, limit });
        }

        let store = self.bus.store();
        let mut occupied: Vec<RenderedBox> = Vec::new();
        let mut max_z: i32 = 0;

        if let Ok(layouts) = store.list_layouts_for_canvas(&params.canvas_id) {
            for layout in layouts {
                if !layout.visible {
                    continue;
                }
                let pkg = store.get_widget(&layout.widget_id).ok().flatten();
                occupied.push(compute_rendered_box(&layout, pkg.as_ref()));
                max_z = max_z.max(layout.z_index);
            }
        }
        if let Ok(acp_cards) = store.list_acp_sessions(Some(&params.canvas_id)) {
            for card in acp_cards {
                if !card.visible || card.archived {
                    continue;
                }
                occupied.push(compute_acp_card_rendered_box(&card));
                max_z = max_z.max(card.z_index);
            }
        }

        let (x, y) = find_non_overlapping_card_slot(
            &occupied,
            DEFAULT_ACP_CARD_WIDTH,
            DEFAULT_ACP_CARD_HEIGHT,
            0.0,
            None,
        );
        let z_index = max_z + 1;

        let initial_prompt = params
            .initial_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let initial_status = if initial_prompt.is_some() {
            AcpSessionStatus::Running
        } else {
            AcpSessionStatus::Idle
        };

        let session_id = format!("acp-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = EventBus::now_ms();
        let perm_mode = params.permission_mode.unwrap_or_default();
        let record = widget_pkg::AcpSessionCardRecord {
            session_id: session_id.clone(),
            canvas_id: params.canvas_id.clone(),
            title: params.title.clone(),
            engine: params.engine.clone(),
            command: None,
            args: Vec::new(),
            cwd: params.cwd.clone(),
            remote_session_id: None,
            model: params.model.clone(),
            parent_session_id: params.parent_session_id.clone(),
            archived: false,
            x,
            y,
            w: DEFAULT_ACP_CARD_WIDTH,
            h: DEFAULT_ACP_CARD_HEIGHT,
            visible: true,
            z_index,
            pinned: false,
            status: initial_status,
            last_error: None,
            model_id: params.model.clone(),
            available_models: Vec::new(),
            model_switch_supported: true,
            permission_mode: perm_mode,
            timeline: Vec::new(),
            archived_at: None,
            created_at: now,
            updated_at: now,
        };
        record
            .validate()
            .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
        store
            .upsert_acp_session(&record)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;

        let interactive = acp_permission_mode_is_interactive(perm_mode);
        let session = Arc::new(ManagedAcpSession::new(AcpSessionSpec {
            session_id: session_id.clone(),
            engine: params.engine.clone(),
            title: params.title.clone(),
            command: None,
            args: Vec::new(),
            cwd: params.cwd.clone(),
            interactive_permissions: interactive,
            permission_mode: perm_mode,
            model_id: params.model.clone(),
            available_models: Vec::new(),
            model_switch_supported: None,
            remote_session_id: None,
            timeline: Vec::new(),
            parent_session_id: params.parent_session_id.clone(),
        }));
        session.set_status_state(initial_status, None);

        let live_meta = self.build_live_meta(&session, false, Some(&params.canvas_id));
        self.bus.acp_state().register_session(live_meta);

        if let Some(ref prompt_text) = initial_prompt {
            let mut ts = session.turn_state.lock().await;
            ts.active = true;
            drop(ts);
            let source = AcpDispatchSource {
                kind: "acp.spawn".to_string(),
                session_id: params.parent_session_id.clone(),
                label: params.parent_label.clone(),
            };
            let prompt_id = format!("prompt-{}", &Uuid::new_v4().simple().to_string()[..12]);
            self.emit_user_prompt_recorded(
                &session,
                &params.engine,
                prompt_id,
                prompt_text.clone(),
                Some(source),
            );
            self.bus.publish_acp_session_status(
                &session_id,
                &params.engine,
                &params.cwd,
                &params.title,
                AcpSessionStatus::Running,
                None,
            );
            self.emit_event(
                &session_id,
                &params.engine,
                AcpEvent::StatusChanged {
                    status: AcpSessionStatus::Running,
                    message: None,
                },
            );
        }

        self.sessions
            .lock()
            .await
            .insert(session_id.clone(), session.clone());

        self.bus.publish(
            "hub.acp.updated",
            json!({
                "action": "spawned",
                "sessionId": session_id,
                "canvasId": params.canvas_id,
            }),
            "mcp:acp.spawn",
        );

        let rendered_box = compute_acp_card_rendered_box(&record);

        if let Some(prompt_text) = initial_prompt {
            let pool = self.clone();
            tokio::spawn(async move {
                pool.run_turn_loop(session, prompt_text).await;
            });
        }

        Ok(AcpSpawnOutcome {
            session_id: record.session_id,
            canvas_id: record.canvas_id,
            status: initial_status,
            layout: AcpSpawnLayout {
                canvas_id: params.canvas_id,
                x: record.x,
                y: record.y,
                w: record.w,
                h: record.h,
                visible: record.visible,
                z_index: record.z_index,
                rendered_box,
            },
        })
    }

    pub async fn send_prompt(
        &self,
        session_id: &str,
        text: &str,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpError> {
        self.send_prompt_with_display(session_id, text, None, source)
            .await
    }

    pub async fn send_prompt_with_display(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpError> {
        let clean = text.trim();
        if clean.is_empty() {
            return Err(AcpError::InvalidParams("prompt cannot be empty".into()));
        }
        let stored_prompt = display_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| strip_injected_acp_prompt_context(clean));
        let display_val = if stored_prompt.is_empty() {
            clean.to_string()
        } else {
            stored_prompt
        };

        let session = self.get_or_load_session(session_id).await?;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }

        let prompt_id = format!("prompt-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let (engine, _, _) = session.snapshot_meta();
        let mut ts = session.turn_state.lock().await;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        if ts.active {
            ts.queue.push_back(QueuedTurnEntry {
                id: prompt_id.clone(),
                wire_text: clean.to_string(),
                display_text: display_val,
                source,
            });
            let snapshot: Vec<AcpQueuedPromptItem> = ts
                .queue
                .iter()
                .map(QueuedTurnEntry::to_public_item)
                .collect();
            drop(ts);
            self.emit_event(
                &session.session_id,
                &engine,
                AcpEvent::QueueUpdated {
                    queued_prompts: snapshot,
                },
            );
            return Ok(AcpSendOutcome {
                ok: true,
                session_id: session.session_id.clone(),
                queued: true,
                status: session.current_status(),
                prompt_id,
            });
        }

        ts.active = true;
        drop(ts);

        session.touch_active();
        session.turn_cancelled.store(false, Ordering::SeqCst);
        self.emit_user_prompt_recorded(&session, &engine, prompt_id.clone(), display_val, source);
        Self::sync_status(
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Running,
            None,
            true,
        );

        let pool = self.clone();
        let sess_clone = session.clone();
        let text_owned = clean.to_string();
        tokio::spawn(async move {
            pool.run_turn_loop(sess_clone, text_owned).await;
        });

        Ok(AcpSendOutcome {
            ok: true,
            session_id: session.session_id.clone(),
            queued: false,
            status: AcpSessionStatus::Running,
            prompt_id,
        })
    }

    pub async fn remove_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<bool, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        let mut ts = session.turn_state.lock().await;
        if index >= ts.queue.len() {
            return Ok(false);
        }
        ts.queue.remove(index);
        let snapshot: Vec<AcpQueuedPromptItem> = ts
            .queue
            .iter()
            .map(QueuedTurnEntry::to_public_item)
            .collect();
        drop(ts);
        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::QueueUpdated {
                queued_prompts: snapshot,
            },
        );
        Ok(true)
    }

    pub async fn run_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<Option<AcpSendOutcome>, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        let mut ts = session.turn_state.lock().await;
        if ts.active || index >= ts.queue.len() {
            return Ok(None);
        }
        let Some(item) = ts.queue.remove(index) else {
            return Ok(None);
        };
        ts.active = true;
        let snapshot: Vec<AcpQueuedPromptItem> = ts
            .queue
            .iter()
            .map(QueuedTurnEntry::to_public_item)
            .collect();
        drop(ts);

        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::QueueUpdated {
                queued_prompts: snapshot,
            },
        );
        session.touch_active();
        session.turn_cancelled.store(false, Ordering::SeqCst);
        self.emit_user_prompt_recorded(
            &session,
            &engine,
            item.id.clone(),
            item.display_text,
            item.source,
        );
        Self::sync_status(
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Running,
            None,
            true,
        );

        let pool = self.clone();
        let sess_clone = session.clone();
        let prompt_id = item.id;
        let text_owned = item.wire_text;
        tokio::spawn(async move {
            pool.run_turn_loop(sess_clone, text_owned).await;
        });

        Ok(Some(AcpSendOutcome {
            ok: true,
            session_id: session.session_id.clone(),
            queued: false,
            status: AcpSessionStatus::Running,
            prompt_id,
        }))
    }

    pub async fn get_session_timeline(
        &self,
        session_id: &str,
    ) -> Result<AcpSessionTimelineSnapshot, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let entries = self
            .bus
            .acp_state()
            .get_timeline(&session.session_id)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        let items = entries
            .into_iter()
            .map(timeline_entry_to_snapshot_record)
            .collect();
        let queued_prompts = session
            .turn_state
            .lock()
            .await
            .queue
            .iter()
            .map(QueuedTurnEntry::to_public_item)
            .collect();
        Ok(AcpSessionTimelineSnapshot {
            session_id: session.session_id.clone(),
            status: session.current_status(),
            last_error: session.current_error(),
            items,
            queued_prompts,
            last_seq: session.last_recorded_seq.load(Ordering::SeqCst),
        })
    }

    async fn run_turn_loop(&self, session: Arc<ManagedAcpSession>, initial_text: String) {
        let mut current_text = initial_text;
        loop {
            let _ = self.run_single_turn(&session, &current_text).await;
            let was_cancelled = session.turn_cancelled.load(Ordering::SeqCst);
            let status_now = session.current_status();
            let has_pending_perm = {
                let client_opt = session
                    .client
                    .lock()
                    .await
                    .as_ref()
                    .map(|h| h.client.clone());
                match client_opt {
                    Some(c) => c.has_pending_permissions().await,
                    None => false,
                }
            };

            let mut ts = session.turn_state.lock().await;
            if session.destroyed.load(Ordering::SeqCst)
                || was_cancelled
                || has_pending_perm
                || !matches!(status_now, AcpSessionStatus::Done | AcpSessionStatus::Idle)
            {
                ts.active = false;
                session.turn_idle_notify.notify_waiters();
                break;
            }

            if let Some(next_item) = ts.queue.pop_front() {
                let snapshot: Vec<AcpQueuedPromptItem> = ts
                    .queue
                    .iter()
                    .map(QueuedTurnEntry::to_public_item)
                    .collect();
                drop(ts);

                let (engine, _, _) = session.snapshot_meta();
                self.emit_event(
                    &session.session_id,
                    &engine,
                    AcpEvent::QueueUpdated {
                        queued_prompts: snapshot,
                    },
                );
                session.touch_active();
                session.turn_cancelled.store(false, Ordering::SeqCst);
                self.emit_user_prompt_recorded(
                    &session,
                    &engine,
                    next_item.id,
                    next_item.display_text,
                    next_item.source,
                );
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Running,
                    None,
                    true,
                );
                current_text = next_item.wire_text;
            } else {
                ts.active = false;
                session.turn_idle_notify.notify_waiters();
                break;
            }
        }
    }

    async fn run_single_turn(
        &self,
        session: &Arc<ManagedAcpSession>,
        text: &str,
    ) -> Result<Value, AcpError> {
        let _turn_guard = session.prompt_turn_lock.lock().await;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session.session_id.clone()));
        }
        if session.turn_cancelled.load(Ordering::SeqCst) {
            self.bus.acp_state().flush_session(&session.session_id);
            let (engine, _, _) = session.snapshot_meta();
            self.emit_event_recorded(
                session,
                &engine,
                AcpEvent::TurnFinished {
                    stop_reason: "cancelled".into(),
                },
            );
            Self::sync_status(
                &self.bus,
                &self.events_tx,
                &self.event_seq,
                session,
                AcpSessionStatus::Idle,
                None,
                true,
            );
            return Ok(json!({ "stopReason": "cancelled" }));
        }

        session.touch_active();
        if let Ok(mut buf) = session.turn_text.lock() {
            buf.clear();
        }

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        if let Ok(mut g) = session.cancel_tx.lock() {
            *g = Some(cancel_tx);
        }

        let client = tokio::select! {
            res = self.ensure_started(session) => match res {
                Ok(c) => c,
                Err(err) => {
                    if let Ok(mut g) = session.cancel_tx.lock() {
                        *g = None;
                    }
                    if session.turn_cancelled.load(Ordering::SeqCst) {
                        self.bus.acp_state().flush_session(&session.session_id);
                        let (engine, _, _) = session.snapshot_meta();
                        self.emit_event_recorded(
                            session,
                            &engine,
                            AcpEvent::TurnFinished {
                                stop_reason: "cancelled".into(),
                            },
                        );
                        Self::sync_status(
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Idle,
                            None,
                            true,
                        );
                        return Ok(json!({ "stopReason": "cancelled" }));
                    }
                    let msg = err.to_string();
                    self.bus.acp_state().record_error(
                        &session.session_id,
                        &msg,
                        &msg,
                        EventBus::now_ms(),
                    );
                    let (engine, _, _) = session.snapshot_meta();
                    self.emit_event_recorded(
                        session,
                        &engine,
                        AcpEvent::Error {
                            message: msg.clone(),
                        },
                    );
                    Self::sync_status(
                        &self.bus,
                        &self.events_tx,
                        &self.event_seq,
                        session,
                        AcpSessionStatus::Error,
                        Some(msg),
                        true,
                    );
                    return Err(err);
                }
            },
            _ = &mut cancel_rx => {
                if let Ok(mut g) = session.cancel_tx.lock() {
                    *g = None;
                }
                if let Some(handle) = session.client.lock().await.take() {
                    handle.forwarder.abort();
                    let _ = handle.client.shutdown_ref().await;
                }
                self.bus.acp_state().set_connected(
                    &session.session_id,
                    false,
                    EventBus::now_ms(),
                );
                self.bus.acp_state().flush_session(&session.session_id);
                let (engine, _, _) = session.snapshot_meta();
                self.emit_event_recorded(
                    session,
                    &engine,
                    AcpEvent::TurnFinished {
                        stop_reason: "cancelled".into(),
                    },
                );
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    session,
                    AcpSessionStatus::Idle,
                    None,
                    true,
                );
                return Ok(json!({ "stopReason": "cancelled" }));
            }
        };

        Self::sync_status(
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            session,
            AcpSessionStatus::Running,
            None,
            true,
        );

        let actual_prompt = if session
            .needs_context_bootstrap
            .swap(false, Ordering::SeqCst)
        {
            let mut prior = session.timeline_snapshot();
            let clean_curr = strip_injected_acp_prompt_context(text);
            if matches!(
                prior.last(),
                Some(AcpTimelineItem::User { text: last_txt, .. }) if last_txt.trim() == clean_curr
            ) {
                prior.pop();
            }
            if prior.is_empty() {
                text.to_string()
            } else {
                build_restored_context_prompt(&prior, text)
            }
        } else {
            text.to_string()
        };

        let prompt_fut = client.prompt(&actual_prompt);
        tokio::pin!(prompt_fut);

        let result = tokio::select! {
            res = &mut prompt_fut => res,
            _ = &mut cancel_rx => {
                match tokio::time::timeout(Duration::from_millis(1200), &mut prompt_fut).await {
                    Ok(res) => res,
                    Err(_) => {
                        if let Some(handle) = session.client.lock().await.take() {
                            handle.forwarder.abort();
                            let _ = handle.client.shutdown_ref().await;
                        }
                        self.bus.acp_state().set_connected(
                            &session.session_id,
                            false,
                            EventBus::now_ms(),
                        );
                        self.bus.acp_state().flush_session(&session.session_id);
                        let (engine, _, _) = session.snapshot_meta();
                        self.emit_event_recorded(
                            session,
                            &engine,
                            AcpEvent::TurnFinished {
                                stop_reason: "cancelled".into(),
                            },
                        );
                        Self::sync_status(
                            &self.bus,
                            &self.events_tx,
                            &self.event_seq,
                            session,
                            AcpSessionStatus::Idle,
                            None,
                            true,
                        );
                        return Ok(json!({ "stopReason": "cancelled" }));
                    }
                }
            }
        };

        if let Ok(mut g) = session.cancel_tx.lock() {
            *g = None;
        }
        session.touch_active();

        match result {
            Ok(val) => {
                let _ = tokio::time::timeout(
                    Duration::from_millis(200),
                    session.turn_settled_notify.notified(),
                )
                .await;
                self.bus.acp_state().flush_session(&session.session_id);
                Ok(val)
            }
            Err(err) => {
                let was_cancelled = session.turn_cancelled.load(Ordering::SeqCst);
                if was_cancelled {
                    self.bus.acp_state().flush_session(&session.session_id);
                    let (engine, _, _) = session.snapshot_meta();
                    self.emit_event_recorded(
                        session,
                        &engine,
                        AcpEvent::TurnFinished {
                            stop_reason: "cancelled".into(),
                        },
                    );
                    Self::sync_status(
                        &self.bus,
                        &self.events_tx,
                        &self.event_seq,
                        session,
                        AcpSessionStatus::Idle,
                        None,
                        true,
                    );
                    return Ok(json!({ "stopReason": "cancelled" }));
                }
                let msg = err.to_string();
                self.bus.acp_state().record_error(
                    &session.session_id,
                    &msg,
                    &msg,
                    EventBus::now_ms(),
                );
                let (engine, _, _) = session.snapshot_meta();
                self.emit_event_recorded(
                    session,
                    &engine,
                    AcpEvent::Error {
                        message: msg.clone(),
                    },
                );
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    session,
                    AcpSessionStatus::Error,
                    Some(msg),
                    true,
                );
                Err(err)
            }
        }
    }

    pub async fn prompt_session(&self, session_id: &str, text: &str) -> Result<Value, AcpError> {
        self.prompt_session_internal(session_id, text, None, None)
            .await
    }

    pub async fn prompt_session_with_display(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
    ) -> Result<Value, AcpError> {
        self.prompt_session_internal(session_id, text, display_text, None)
            .await
    }

    async fn prompt_session_internal(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        source_label: Option<&str>,
    ) -> Result<Value, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        if session.destroyed.load(Ordering::SeqCst) {
            return Err(AcpError::SessionNotFound(session_id.to_string()));
        }
        {
            let mut ts = session.turn_state.lock().await;
            ts.active = true;
        }
        session.turn_cancelled.store(false, Ordering::SeqCst);

        let stored_prompt = display_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| strip_injected_acp_prompt_context(text));
        if !stored_prompt.is_empty() {
            let now_ms = EventBus::now_ms();
            let user_seq = self.event_seq.fetch_add(1, Ordering::Relaxed);
            self.bus
                .acp_state()
                .append_user_prompt(&session.session_id, &stored_prompt, now_ms);
            if let Some(label) = source_label {
                let (engine, _, _) = session.snapshot_meta();
                self.emit_event(
                    &session.session_id,
                    &engine,
                    AcpEvent::UserPrompt {
                        prompt_id: None,
                        text: stored_prompt.clone(),
                        source: None,
                        source_label: Some(label.to_string()),
                    },
                );
            }
            session.record_timeline_item(AcpTimelineItem::User {
                id: format!("{}-user-{user_seq}", session.session_id),
                text: stored_prompt,
                ts: now_ms,
            });
            let updated_tl = session.timeline_snapshot();
            let _ = self.bus.store().update_acp_session_timeline(
                &session.session_id,
                &updated_tl,
                now_ms,
            );
        }

        let res = self.run_single_turn(&session, text).await;

        let was_cancelled = session.turn_cancelled.load(Ordering::SeqCst);
        let status_now = session.current_status();
        let has_pending_perm = {
            let client_opt = session
                .client
                .lock()
                .await
                .as_ref()
                .map(|h| h.client.clone());
            match client_opt {
                Some(c) => c.has_pending_permissions().await,
                None => false,
            }
        };

        let mut next_queued: Option<QueuedTurnEntry> = None;
        let mut queue_snapshot: Option<Vec<AcpQueuedPromptItem>> = None;
        {
            let mut ts = session.turn_state.lock().await;
            if !session.destroyed.load(Ordering::SeqCst)
                && !was_cancelled
                && !has_pending_perm
                && matches!(status_now, AcpSessionStatus::Done | AcpSessionStatus::Idle)
            {
                if let Some(item) = ts.queue.pop_front() {
                    queue_snapshot = Some(
                        ts.queue
                            .iter()
                            .map(QueuedTurnEntry::to_public_item)
                            .collect(),
                    );
                    next_queued = Some(item);
                } else {
                    ts.active = false;
                    session.turn_idle_notify.notify_waiters();
                }
            } else {
                ts.active = false;
                session.turn_idle_notify.notify_waiters();
            }
        }

        if let (Some(item), Some(snapshot)) = (next_queued, queue_snapshot) {
            let (engine, _, _) = session.snapshot_meta();
            self.emit_event(
                &session.session_id,
                &engine,
                AcpEvent::QueueUpdated {
                    queued_prompts: snapshot,
                },
            );
            session.touch_active();
            session.turn_cancelled.store(false, Ordering::SeqCst);
            self.emit_user_prompt_recorded(
                &session,
                &engine,
                item.id,
                item.display_text,
                item.source,
            );
            Self::sync_status(
                &self.bus,
                &self.events_tx,
                &self.event_seq,
                &session,
                AcpSessionStatus::Running,
                None,
                true,
            );
            let pool = self.clone();
            let sess_clone = session.clone();
            tokio::spawn(async move {
                pool.run_turn_loop(sess_clone, item.wire_text).await;
            });
        }

        res
    }

    pub async fn cancel_session_with_outcome(
        &self,
        session_id: &str,
    ) -> Result<AcpCancelOutcome, AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let was_active = session.current_status() == AcpSessionStatus::Running
            || session.turn_state.lock().await.active;
        session.turn_cancelled.store(true, Ordering::SeqCst);

        let cancel_sender = session.cancel_tx.lock().ok().and_then(|mut g| g.take());
        let had_cancel = cancel_sender.is_some() || was_active;

        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        if let Some(client) = client_opt {
            let _ = client.cancel().await;
        }
        if let Some(tx) = cancel_sender {
            let _ = tx.send(());
        }

        if had_cancel {
            let _ = tokio::time::timeout(Duration::from_millis(1600), async {
                loop {
                    let notified = session.turn_idle_notify.notified();
                    tokio::pin!(notified);
                    notified.as_mut().enable();
                    if !session.turn_state.lock().await.active {
                        break;
                    }
                    notified.await;
                }
            })
            .await;

            if session.current_status() != AcpSessionStatus::Idle {
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Idle,
                    None,
                    true,
                );
            }
        }

        Ok(AcpCancelOutcome {
            ok: true,
            session_id: session.session_id.clone(),
            cancelled: had_cancel,
            status: session.current_status(),
        })
    }

    pub async fn cancel_session(&self, session_id: &str) -> Result<bool, AcpError> {
        Ok(self
            .cancel_session_with_outcome(session_id)
            .await?
            .cancelled)
    }

    pub async fn respond_permission(
        &self,
        session_id: &str,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        let client =
            client_opt.ok_or_else(|| AcpError::Rpc("session process is not active".into()))?;
        client.respond_permission(request_id, decision).await?;
        if decision == AcpPermissionDecision::AllowSession {
            if let Ok(mut g) = session.permission_mode.lock() {
                *g = AcpPermissionMode::AutoSession;
            }
            let now = EventBus::now_ms();
            let _ = self.bus.store().update_acp_session_permission_mode(
                session_id,
                AcpPermissionMode::AutoSession,
                now,
            );
            let (engine, _, _) = session.snapshot_meta();
            let (mid, avail, sup) = session.current_model_state();
            self.emit_event(
                session_id,
                &engine,
                AcpEvent::SessionMetaUpdated {
                    remote_session_id: session.current_remote_session_id(),
                    model_id: mid,
                    available_models: avail,
                    model_switch_supported: sup,
                    permission_mode: Some(AcpPermissionMode::AutoSession),
                    mode_id: client.capabilities_snapshot().current_mode_id,
                },
            );
        }
        Ok(())
    }

    pub async fn set_session_model(
        &self,
        session_id: &str,
        model_id: &str,
    ) -> Result<AcpModelSetResult, AcpError> {
        let clean_model = model_id.trim().to_string();
        if clean_model.is_empty() {
            return Err(AcpError::Rpc("modelId must not be empty".into()));
        }
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        let (_, avail, existing_sup) = session.current_model_state();
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());

        let result = if let Some(client) = client_opt {
            match client.set_model(&clean_model).await {
                Ok(res) => res,
                Err(err) => AcpModelSetResult {
                    supported: false,
                    applied_live: false,
                    current_model_id: session.model_id.lock().ok().and_then(|g| g.clone()),
                    message: Some(err.to_string()),
                },
            }
        } else {
            AcpModelSetResult {
                supported: existing_sup.unwrap_or(true),
                applied_live: false,
                current_model_id: Some(clean_model.clone()),
                message: None,
            }
        };

        let now = EventBus::now_ms();
        let next_model = if result.supported {
            Some(
                result
                    .current_model_id
                    .clone()
                    .unwrap_or_else(|| clean_model.clone()),
            )
        } else {
            result.current_model_id.clone()
        };
        let next_sup = if result.supported {
            existing_sup.or(Some(true))
        } else {
            Some(false)
        };
        if let Ok(mut g) = session.model_id.lock() {
            *g = next_model.clone();
        }
        if let Ok(mut g) = session.model_switch_supported.lock() {
            *g = next_sup;
        }
        let _ = self.bus.store().update_acp_session_model(
            session_id,
            next_model.as_deref(),
            &avail,
            next_sup.unwrap_or(true),
            now,
        );
        self.bus
            .acp_state()
            .update_remote_meta(session_id, None, next_model.as_deref(), now);
        self.emit_event(
            session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: session.current_remote_session_id(),
                model_id: next_model.clone(),
                available_models: avail,
                model_switch_supported: next_sup,
                permission_mode: Some(session.current_permission_mode()),
                mode_id: None,
            },
        );
        Ok(AcpModelSetResult {
            current_model_id: next_model,
            ..result
        })
    }

    pub async fn set_session_permission_mode(
        &self,
        session_id: &str,
        mode: AcpPermissionMode,
    ) -> Result<(), AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        if let Ok(mut g) = session.permission_mode.lock() {
            *g = mode;
        }
        if let Ok(mut g) = session.interactive_permissions.lock() {
            *g = mode != AcpPermissionMode::AutoSession;
        }

        let now = EventBus::now_ms();
        self.bus
            .acp_state()
            .set_permission_mode(session_id, mode, now);

        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        let mut applied_mode_id = None;
        if let Some(client) = client_opt {
            applied_mode_id = client.set_permission_mode(mode).await?;
            if !client.has_pending_permissions().await
                && session.current_status() == AcpSessionStatus::Waiting
            {
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Running,
                    None,
                    true,
                );
            }
        }

        let (mid, avail, sup) = session.current_model_state();
        self.emit_event(
            session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: session.current_remote_session_id(),
                model_id: mid,
                available_models: avail,
                model_switch_supported: sup,
                permission_mode: Some(mode),
                mode_id: applied_mode_id,
            },
        );
        Ok(())
    }

    pub async fn sync_session_timeline(
        &self,
        session_id: &str,
        timeline: Vec<AcpTimelineItem>,
    ) -> Result<(), AcpError> {
        let bounded: Vec<AcpTimelineItem> = if timeline.len() > MAX_TIMELINE_ITEMS {
            timeline[timeline.len() - MAX_TIMELINE_ITEMS..].to_vec()
        } else {
            timeline
        };
        if let Some(sess) = self.sessions.lock().await.get(session_id).cloned() {
            if let Ok(mut g) = sess.timeline.lock() {
                *g = bounded.clone();
            }
        }
        let _ =
            self.bus
                .store()
                .update_acp_session_timeline(session_id, &bounded, EventBus::now_ms());
        Ok(())
    }

    pub async fn archive_session(
        &self,
        session_id: &str,
        timeline_override: Option<Vec<AcpTimelineItem>>,
    ) -> Result<Option<widget_pkg::AcpSessionCardRecord>, AcpError> {
        let _ = self.disconnect_session(session_id).await?;
        let removed = self.sessions.lock().await.remove(session_id);
        let fallback_tl = removed.as_ref().map(|s| s.timeline_snapshot());
        let final_tl = timeline_override.or(fallback_tl).map(|tl| {
            if tl.len() > MAX_TIMELINE_ITEMS {
                tl[tl.len() - MAX_TIMELINE_ITEMS..].to_vec()
            } else {
                tl
            }
        });
        let now = EventBus::now_ms();
        let archived = self
            .bus
            .store()
            .archive_acp_session(session_id, final_tl.as_deref(), now)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        if archived.is_some() {
            self.bus
                .acp_state()
                .set_archived_state(session_id, None, false, true, now);
        }
        Ok(archived)
    }

    pub async fn restore_session(
        &self,
        session_id: &str,
        fallback_canvas_id: Option<&str>,
    ) -> Result<Option<widget_pkg::AcpSessionCardRecord>, AcpError> {
        let now = EventBus::now_ms();
        let restored = self
            .bus
            .store()
            .restore_acp_session(session_id, fallback_canvas_id, now)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        if let Some(ref rec) = restored {
            self.bus.acp_state().set_archived_state(
                session_id,
                Some(&rec.canvas_id),
                true,
                false,
                rec.updated_at,
            );
            let sess = Arc::new(ManagedAcpSession::from_record(rec.clone()));
            self.sessions
                .lock()
                .await
                .insert(rec.session_id.clone(), sess);
        }
        Ok(restored)
    }

    pub async fn disconnect_session(&self, session_id: &str) -> Result<bool, AcpError> {
        let session = match self.sessions.lock().await.get(session_id).cloned() {
            Some(s) => s,
            None => return Ok(false),
        };
        if let Ok(mut g) = session.cancel_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        let handle = session.client.lock().await.take();
        let was_connected = if let Some(h) = handle {
            if let Some(rid) = h.client.remote_session_id() {
                if let Ok(mut g) = session.remote_session_id.lock() {
                    *g = Some(rid);
                }
            }
            h.forwarder.abort();
            let _ = h.client.shutdown_ref().await;
            true
        } else {
            false
        };
        let now = EventBus::now_ms();
        let tl = session.timeline_snapshot();
        let _ = self
            .bus
            .store()
            .update_acp_session_timeline(session_id, &tl, now);
        let _ = self.bus.store().update_acp_session_remote_id(
            session_id,
            session.current_remote_session_id().as_deref(),
            now,
        );
        let (engine, _, _) = session.snapshot_meta();
        self.bus.remove_in_app_acp_session(&engine, session_id);
        self.bus
            .acp_state()
            .set_connected(session_id, false, EventBus::now_ms());
        self.bus.acp_state().flush_session(session_id);
        Self::sync_status(
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Idle,
            None,
            true,
        );
        Ok(was_connected)
    }

    pub async fn destroy_session(&self, session_id: &str) -> Result<bool, AcpError> {
        let removed = self.sessions.lock().await.remove(session_id);
        let Some(session) = removed else {
            self.bus.acp_state().remove_session(session_id);
            return Ok(false);
        };
        session.destroyed.store(true, Ordering::SeqCst);
        session.turn_cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut g) = session.route_tx.lock() {
            *g = None;
        }
        if let Ok(mut g) = session.cancel_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        if let Some(h) = session.client.lock().await.take() {
            h.forwarder.abort();
            let _ = h.client.shutdown_ref().await;
        }
        let (engine, title, cwd) = session.snapshot_meta();
        self.bus.publish_acp_session_status(
            session_id,
            &engine,
            &cwd,
            &title,
            AcpSessionStatus::Done,
            None,
        );
        self.bus.remove_in_app_acp_session(&engine, session_id);
        self.bus.acp_state().remove_session(session_id);
        Ok(true)
    }

    pub async fn session_status(&self, session_id: &str) -> Option<AcpSessionStatusInfo> {
        let sess = self.sessions.lock().await.get(session_id).cloned()?;
        let connected = sess.client.lock().await.is_some();
        Some(sess.to_status_info(connected, &self.mcp_url))
    }

    pub async fn reap_idle_sessions(&self, max_idle: Duration) -> usize {
        let sessions: Vec<Arc<ManagedAcpSession>> =
            self.sessions.lock().await.values().cloned().collect();
        let mut reaped = 0usize;
        for session in sessions {
            let status = session.current_status();
            if matches!(
                status,
                AcpSessionStatus::Running | AcpSessionStatus::Waiting
            ) {
                continue;
            }
            let elapsed = session
                .last_active
                .lock()
                .map(|t| t.elapsed())
                .unwrap_or(Duration::ZERO);
            if elapsed <= max_idle {
                continue;
            }
            if let Some(handle) = session.client.lock().await.take() {
                let (engine, _, _) = session.snapshot_meta();
                info!(
                    session_id = %session.session_id,
                    engine = %engine,
                    "reaping idle ACP agent subprocess"
                );
                if let Some(rid) = handle.client.remote_session_id() {
                    if let Ok(mut g) = session.remote_session_id.lock() {
                        *g = Some(rid);
                    }
                }
                handle.forwarder.abort();
                let _ = handle.client.shutdown_ref().await;
                let now = EventBus::now_ms();
                let tl = session.timeline_snapshot();
                let _ = self
                    .bus
                    .store()
                    .update_acp_session_timeline(&session.session_id, &tl, now);
                let _ = self.bus.store().update_acp_session_remote_id(
                    &session.session_id,
                    session.current_remote_session_id().as_deref(),
                    now,
                );
                self.bus
                    .remove_in_app_acp_session(&engine, &session.session_id);
                self.bus
                    .acp_state()
                    .set_connected(&session.session_id, false, EventBus::now_ms());
                self.bus.acp_state().flush_session(&session.session_id);
                reaped += 1;
            }
        }
        reaped
    }

    pub async fn shutdown_all(&self) {
        let sessions: Vec<Arc<ManagedAcpSession>> = {
            let mut guard = self.sessions.lock().await;
            guard.drain().map(|(_, v)| v).collect()
        };
        for session in sessions {
            session.destroyed.store(true, Ordering::SeqCst);
            if let Ok(mut g) = session.route_tx.lock() {
                *g = None;
            }
            if let Some(handle) = session.client.lock().await.take() {
                handle.forwarder.abort();
                let _ = handle.client.shutdown_ref().await;
            }
            self.bus
                .acp_state()
                .set_connected(&session.session_id, false, EventBus::now_ms());
            self.bus.acp_state().flush_session(&session.session_id);
        }
        self.bus.clear_in_app_acp_sessions();
    }

    fn ensure_route_worker(
        &self,
        session: &Arc<ManagedAcpSession>,
    ) -> Result<tokio::sync::mpsc::UnboundedSender<QueuedRoutedPrompt>, BusError> {
        let mut guard = session
            .route_tx
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        if let Some(tx) = guard.as_ref() {
            if !tx.is_closed() {
                return Ok(tx.clone());
            }
        }
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<QueuedRoutedPrompt>();
        let pool = self.clone();
        let session_id = session.session_id.clone();
        tokio::spawn(async move {
            while let Some(item) = rx.recv().await {
                if let Err(err) = pool
                    .prompt_session_internal(
                        &session_id,
                        &item.text,
                        None,
                        item.source_label.as_deref(),
                    )
                    .await
                {
                    warn!(
                        session_id = %session_id,
                        error = %err,
                        "routed ACP session prompt turn failed"
                    );
                }
            }
        });
        *guard = Some(tx.clone());
        Ok(tx)
    }
}

#[async_trait::async_trait]
impl AcpRouteDeliverer for AcpSessionPool {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError> {
        let target_id = dispatch.target_session_id.trim();
        if target_id.is_empty() {
            return Err(BusError::InvalidCanvas(
                "target ACP session ID cannot be empty".into(),
            ));
        }

        if let Some(record) = self.bus.store().get_acp_session(target_id)? {
            if record.archived || record.archived_at.is_some() || !record.visible {
                return Err(BusError::InvalidCanvas(format!(
                    "ACP session '{target_id}' is archived"
                )));
            }
        }

        let session = self
            .get_or_load_session(target_id)
            .await
            .map_err(|err| BusError::InvalidCanvas(err.to_string()))?;

        if session.destroyed.load(Ordering::SeqCst) {
            return Err(BusError::InvalidCanvas(format!(
                "ACP session '{target_id}' has been destroyed"
            )));
        }

        self.ensure_started(&session)
            .await
            .map_err(|err| BusError::InvalidCanvas(err.to_string()))?;

        let tx = self.ensure_route_worker(&session)?;
        tx.send(QueuedRoutedPrompt {
            text: dispatch.rendered_prompt.clone(),
            source_label: Some(dispatch.rule_name.clone()),
        })
        .map_err(|_| {
            BusError::InvalidCanvas(format!("ACP session '{target_id}' route worker is closed"))
        })?;

        let (_, title, _) = session.snapshot_meta();
        Ok(AcpRouteDeliveryOutcome {
            target_session_label: Some(title),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_waiting_vs_done_from_turn_output() {
        assert_eq!(
            infer_turn_finished_status("cancelled", "anything?"),
            AcpSessionStatus::Idle
        );
        assert_eq!(
            infer_turn_finished_status("end_turn", "已完成修复，所有测试通过。"),
            AcpSessionStatus::Done
        );
        assert_eq!(
            infer_turn_finished_status("end_turn", "测试通过。是否需要我顺便提交 PR？"),
            AcpSessionStatus::Waiting
        );
        assert_eq!(
            infer_turn_finished_status("end_turn", "Please confirm which branch to target."),
            AcpSessionStatus::Waiting
        );
        assert_eq!(
            infer_turn_finished_status("pause_turn", "Waiting"),
            AcpSessionStatus::Waiting
        );
    }

    #[test]
    fn resolves_engine_commands_and_infers_engine_ids() {
        assert_eq!(infer_acp_engine("claude-agent-acp", &[]), Some("claude"));
        assert_eq!(
            infer_acp_engine(
                "npx",
                &["-y".into(), "@agentclientprotocol/codex-acp".into()]
            ),
            Some("codex")
        );
        assert_eq!(
            infer_acp_engine("/usr/local/bin/agy", &["acp".into()]),
            Some("agy")
        );
        assert_eq!(
            infer_acp_engine("opencode", &["acp".into()]),
            Some("opencode")
        );

        let (cmd, args) = resolve_agent_command_for_engine("codex", None, None).expect("codex");
        assert!(!cmd.is_empty());
        let _ = args;
    }

    #[test]
    fn parses_models_modes_and_config_options_snapshots() {
        let legacy = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "claude-sonnet-4-5",
                "availableModels": [
                    { "modelId": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5" },
                    { "modelId": "claude-opus-4-1", "name": "Claude Opus 4.1", "description": "Deep reasoning" }
                ]
            },
            "modes": {
                "currentModeId": "default",
                "availableModes": [
                    { "id": "default", "name": "Ask permissions" },
                    { "id": "acceptEdits", "name": "Auto accept edits" },
                    { "id": "plan", "name": "Plan (read-only)" }
                ]
            }
        });
        let ms = parse_models_snapshot(&legacy).expect("models");
        assert_eq!(ms.current_model_id.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(ms.available_models.as_ref().map(|v| v.len()), Some(2));

        let md = parse_modes_snapshot(&legacy).expect("modes");
        assert_eq!(md.current_mode_id.as_deref(), Some("default"));
        let modes = md.available_modes.expect("availableModes");
        assert_eq!(
            resolve_acp_mode_id_for_permission(AcpPermissionMode::AutoSession, &modes),
            "acceptEdits"
        );
        assert_eq!(
            resolve_acp_mode_id_for_permission(AcpPermissionMode::ReadOnly, &modes),
            "plan"
        );

        let grouped_cfg = json!({
            "configOptions": [
                {
                    "id": "model",
                    "category": "model",
                    "currentValue": "gpt-5.4",
                    "options": [
                        {
                            "group": "Recommended",
                            "options": [
                                { "value": "gpt-5.4", "name": "GPT-5.4" },
                                { "value": "gpt-5.4-mini", "name": "GPT-5.4 Mini" }
                            ]
                        }
                    ]
                },
                {
                    "id": "mode",
                    "category": "mode",
                    "currentValue": "read-only",
                    "options": [
                        { "value": "read-only", "name": "Read Only" },
                        { "value": "agent-full-access", "name": "Full Access" }
                    ]
                }
            ]
        });
        let cfg_ms = parse_models_snapshot(&grouped_cfg).expect("cfg models");
        assert_eq!(cfg_ms.model_config_id.as_deref(), Some("model"));
        assert_eq!(cfg_ms.current_model_id.as_deref(), Some("gpt-5.4"));
        assert_eq!(cfg_ms.available_models.as_ref().map(|v| v.len()), Some(2));

        let cfg_md = parse_modes_snapshot(&grouped_cfg).expect("cfg modes");
        assert_eq!(cfg_md.mode_config_id.as_deref(), Some("mode"));
        assert_eq!(
            permission_mode_for_acp_mode_id("read-only"),
            Some(AcpPermissionMode::ReadOnly)
        );
        assert_eq!(
            permission_mode_for_acp_mode_id("agent-full-access"),
            Some(AcpPermissionMode::AutoSession)
        );
    }

    #[test]
    fn enforces_readonly_tool_classification_and_context_fallback() {
        assert!(is_readonly_safe_tool(
            "Read package.json",
            Some("read"),
            None
        ));
        assert!(!is_readonly_safe_tool(
            "Edit src/main.rs",
            Some("edit"),
            None
        ));
        assert!(!is_readonly_safe_tool(
            "Run bash command",
            Some("execute"),
            None
        ));
        assert!(!is_readonly_safe_tool("Write output.txt", None, None));

        let tl = vec![
            AcpTimelineItem::User {
                id: "1".into(),
                text: "Find bugs in parser".into(),
                ts: 1,
            },
            AcpTimelineItem::Assistant {
                id: "2".into(),
                text: "Found off-by-one in line 42.".into(),
                ts: 2,
            },
        ];
        let prompt = build_restored_context_prompt(&tl, "Fix it now");
        assert!(prompt.contains("Find bugs in parser"));
        assert!(prompt.contains("Found off-by-one in line 42."));
        assert!(prompt.contains("Fix it now"));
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

/// Extract a structured JSON object or array from raw agent text (direct JSON or fenced ````json` block).
pub fn extract_structured_json(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
    {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if matches!(val, Value::Object(_) | Value::Array(_)) {
                return Some(val);
            }
        }
    }

    let mut search_from = 0;
    while let Some(rel_start) = trimmed[search_from..].find("```") {
        let fence_start = search_from + rel_start + 3;
        let Some(rel_newline) = trimmed[fence_start..].find('\n') else {
            break;
        };
        let lang = trimmed[fence_start..fence_start + rel_newline]
            .trim()
            .to_ascii_lowercase();
        let body_start = fence_start + rel_newline + 1;
        let Some(rel_end) = trimmed[body_start..].find("```") else {
            break;
        };
        if lang.is_empty() || lang == "json" {
            let candidate = trimmed[body_start..body_start + rel_end].trim();
            if let Ok(val) = serde_json::from_str::<Value>(candidate) {
                if matches!(val, Value::Object(_) | Value::Array(_)) {
                    return Some(val);
                }
            }
        }
        search_from = body_start + rel_end + 3;
    }

    None
}

/// Execute a single one-shot ACP prompt inside `config.cwd` (with injected local MCP Server),
/// streaming all `AcpEvent` updates through `event_tx`, supporting immediate subprocess cancellation,
/// and returning the process to 0 MB idle footprint upon completion.
pub async fn run_acp_prompt_once(
    config: &AcpAgentConfig,
    mcp_url: &str,
    mcp_token: &str,
    prompt: &str,
    mut cancel_rx: oneshot::Receiver<()>,
    event_tx: tokio::sync::mpsc::UnboundedSender<AcpEvent>,
) -> Result<AcpRunOutcome, AcpError> {
    if config.cwd.trim().is_empty() || !Path::new(&config.cwd).is_dir() {
        return Err(AcpError::Rpc(format!(
            "working directory does not exist: {}",
            config.cwd
        )));
    }

    let mut client = AcpClient::spawn(config).await?;
    let mut evt_rx = client.subscribe();

    let collector = tokio::spawn(async move {
        let mut collected_text = String::new();
        loop {
            match evt_rx.recv().await {
                Ok(evt) => {
                    let is_finished = matches!(evt, AcpEvent::TurnFinished { .. });
                    if let AcpEvent::TextChunk { ref text } = evt {
                        collected_text.push_str(text);
                    }
                    let _ = event_tx.send(evt);
                    if is_finished {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
        collected_text
    });

    let exec_res = tokio::select! {
        _ = &mut cancel_rx => {
            collector.abort();
            let _ = client.shutdown().await;
            return Ok(AcpRunOutcome::Cancelled);
        }
        res = async {
            client.initialize().await?;
            client.start_session(&config.cwd, mcp_url, mcp_token).await?;
            client.prompt(prompt).await
        } => res,
    };

    match exec_res {
        Ok(result) => {
            let streamed_text =
                tokio::time::timeout(std::time::Duration::from_millis(500), collector)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_default();
            let _ = client.shutdown().await;

            let text = if !streamed_text.trim().is_empty() {
                streamed_text
            } else {
                result
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| result.get("content").and_then(Value::as_str))
                    .unwrap_or_default()
                    .to_string()
            };
            let stop_reason = result
                .get("stopReason")
                .and_then(Value::as_str)
                .unwrap_or("end_turn")
                .to_string();
            let structured = extract_structured_json(&text);
            Ok(AcpRunOutcome::Completed(AcpPromptRunOutput {
                text,
                structured,
                stop_reason,
            }))
        }
        Err(err) => {
            let _ = client.shutdown().await;
            let _ = tokio::time::timeout(std::time::Duration::from_millis(200), collector).await;
            Err(err)
        }
    }
}
