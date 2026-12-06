use crate::layout::{
    compute_acp_card_rendered_box, compute_rendered_box, find_non_overlapping_card_slot,
};
use core_bus::{
    normalize_engine_id, AcpLiveSessionMeta, AcpPermissionDelta, AcpToolCallDelta, EventBus,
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
    strip_injected_acp_prompt_context, AcpDispatchSource, AcpPermissionDecision,
    AcpPermissionOption, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineMessageKind, RenderedBox, DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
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
        #[serde(rename = "promptId")]
        prompt_id: String,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<AcpDispatchSource>,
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
    session_auto_allow: Arc<AtomicBool>,
    events_tx: broadcast::Sender<AcpEvent>,
    reader_task: StdMutex<Option<JoinHandle<()>>>,
    next_id: AtomicU64,
    session_id: StdMutex<Option<String>>,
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
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let pending_permissions: PendingPermissionMap = Arc::new(Mutex::new(HashMap::new()));
        let session_auto_allow = Arc::new(AtomicBool::new(!options.interactive_permissions));
        let (events_tx, _) = broadcast::channel(512);
        let model = Arc::new(StdMutex::new(None::<String>));
        let reader_tool_titles: Arc<StdMutex<HashMap<String, String>>> =
            Arc::new(StdMutex::new(HashMap::new()));

        let reader_pending = pending.clone();
        let reader_perms = pending_permissions.clone();
        let reader_auto_allow = session_auto_allow.clone();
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

                        if reader_auto_allow.load(Ordering::SeqCst) {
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
                    if let Some(update) = msg.pointer("/params/update") {
                        let kind = update
                            .get("sessionUpdate")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        match kind {
                            "agent_message_chunk" => {
                                if let Some(text) =
                                    update.pointer("/content/text").and_then(Value::as_str)
                                {
                                    let _ = reader_events.send(AcpEvent::TextChunk {
                                        text: text.to_string(),
                                    });
                                }
                            }
                            "agent_thought_chunk" => {
                                if let Some(text) =
                                    update.pointer("/content/text").and_then(Value::as_str)
                                {
                                    let _ = reader_events.send(AcpEvent::ThoughtChunk {
                                        text: text.to_string(),
                                    });
                                }
                            }
                            "tool_call" | "tool_call_update" => {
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
                            | "config_option_update"
                            | "session_info_update" => {
                                if let Some(detected_model) = extract_model_from_value(update) {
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
                                    if changed {
                                        let _ = reader_events.send(AcpEvent::ModelUpdated {
                                            model: detected_model,
                                        });
                                    }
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
            session_auto_allow,
            events_tx,
            reader_task: StdMutex::new(Some(reader_task)),
            next_id: AtomicU64::new(1),
            session_id: StdMutex::new(None),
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
        if let Some(detected_model) = extract_model_from_value(&result) {
            if let Ok(mut guard) = self.model.lock() {
                *guard = Some(detected_model);
            }
        }
        Ok(result)
    }

    pub async fn start_session(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<String, AcpError> {
        self.start_session_with_config(cwd, mcp_url, mcp_token, None, None)
            .await
    }

    pub async fn start_session_with_config(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        model: Option<&str>,
        permission_mode: Option<&str>,
    ) -> Result<String, AcpError> {
        let params = Self::build_session_new_params(cwd, mcp_url, mcp_token);
        let result = self.call("session/new", params).await?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string();
        if let Ok(mut guard) = self.session_id.lock() {
            *guard = Some(sid.clone());
        }
        if let Some(mode_pref) = permission_mode.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(modes) = result
                .pointer("/modes/availableModes")
                .and_then(Value::as_array)
            {
                let wanted_candidates: &[&str] = match mode_pref {
                    "plan" => &["plan", "read_only", "readOnly", "readonly"],
                    "auto_allow" => &["bypassPermissions", "auto", "auto_allow", "acceptEdits"],
                    _ => &["default", "ask", "interactive"],
                };
                if let Some(matched_id) = modes.iter().find_map(|entry| {
                    let id = entry.get("id").and_then(Value::as_str)?;
                    if wanted_candidates.iter().any(|w| id.eq_ignore_ascii_case(w)) {
                        Some(id.to_string())
                    } else {
                        None
                    }
                }) {
                    let _ = self
                        .call(
                            "session/set_mode",
                            json!({ "sessionId": sid, "modeId": matched_id }),
                        )
                        .await;
                }
            }
        }

        if let Some(model_pref) = model.map(str::trim).filter(|s| !s.is_empty()) {
            if result.get("models").is_some() {
                let _ = self
                    .call(
                        "session/set_model",
                        json!({ "sessionId": sid, "modelId": model_pref }),
                    )
                    .await;
            }
        }

        if let Some(detected_model) = extract_model_from_value(&result) {
            if let Ok(mut guard) = self.model.lock() {
                *guard = Some(detected_model);
            }
        }
        Ok(sid)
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
    pub permission_mode: Option<String>,
    pub model: Option<String>,
    pub parent_session_id: Option<String>,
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
    pub permission_mode: Option<String>,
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

struct ManagedAcpSession {
    session_id: String,
    engine: StdMutex<String>,
    title: StdMutex<String>,
    command: StdMutex<Option<String>>,
    args: StdMutex<Vec<String>>,
    cwd: StdMutex<String>,
    interactive_permissions: AtomicBool,
    permission_mode: StdMutex<Option<String>>,
    model: StdMutex<Option<String>>,
    parent_session_id: StdMutex<Option<String>>,
    status: StdMutex<AcpSessionStatus>,
    last_error: StdMutex<Option<String>>,
    last_active: StdMutex<Instant>,
    destroyed: AtomicBool,
    turn_cancelled: AtomicBool,
    turn_text: StdMutex<String>,
    client: Mutex<Option<ActiveClientHandle>>,
    prompt_turn_lock: Mutex<()>,
    turn_state: Mutex<SessionTurnState>,
    cancel_tx: StdMutex<Option<oneshot::Sender<()>>>,
    turn_settled_notify: Arc<Notify>,
    turn_idle_notify: Arc<Notify>,
    last_recorded_seq: AtomicU64,
}

impl ManagedAcpSession {
    fn new(spec: AcpSessionSpec) -> Self {
        let clean_title = if spec.title.trim().is_empty() {
            derive_default_acp_title(&spec.engine, &spec.cwd)
        } else {
            spec.title.trim().to_string()
        };
        let interactive = spec.interactive_permissions
            && acp_permission_mode_is_interactive(spec.permission_mode.as_deref());
        Self {
            session_id: spec.session_id,
            engine: StdMutex::new(spec.engine),
            title: StdMutex::new(clean_title),
            command: StdMutex::new(spec.command),
            args: StdMutex::new(spec.args),
            cwd: StdMutex::new(spec.cwd),
            interactive_permissions: AtomicBool::new(interactive),
            permission_mode: StdMutex::new(spec.permission_mode),
            model: StdMutex::new(spec.model),
            parent_session_id: StdMutex::new(spec.parent_session_id),
            status: StdMutex::new(AcpSessionStatus::Idle),
            last_error: StdMutex::new(None),
            last_active: StdMutex::new(Instant::now()),
            destroyed: AtomicBool::new(false),
            turn_cancelled: AtomicBool::new(false),
            turn_text: StdMutex::new(String::new()),
            client: Mutex::new(None),
            prompt_turn_lock: Mutex::new(()),
            turn_state: Mutex::new(SessionTurnState::default()),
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

    fn snapshot_options(&self) -> (Option<String>, Option<String>) {
        let permission_mode = self.permission_mode.lock().ok().and_then(|g| g.clone());
        let model = self.model.lock().ok().and_then(|g| g.clone());
        (permission_mode, model)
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
        let interactive = spec.interactive_permissions
            && acp_permission_mode_is_interactive(spec.permission_mode.as_deref());
        self.interactive_permissions
            .store(interactive, Ordering::SeqCst);
        if let Ok(mut g) = self.permission_mode.lock() {
            *g = spec.permission_mode.clone();
        }
        if let Ok(mut g) = self.model.lock() {
            *g = spec.model.clone();
        }
        if let Ok(mut g) = self.parent_session_id.lock() {
            if spec.parent_session_id.is_some() {
                *g = spec.parent_session_id.clone();
            }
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
        self.emit_event_recorded(
            session,
            engine,
            AcpEvent::UserPrompt {
                prompt_id,
                text: display_text,
                source,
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
                .and_then(|r| r.model.clone())
                .or_else(|| existing.as_ref().and_then(|m| m.model.clone())),
            cwd,
            remote_session_id: stored
                .as_ref()
                .and_then(|r| r.remote_session_id.clone())
                .or_else(|| existing.as_ref().and_then(|m| m.remote_session_id.clone())),
            status,
            last_error,
            archived: stored.as_ref().is_some_and(|r| r.archived),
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

        let (engine, title, cwd) = session.snapshot_meta();
        let connected = session.client.lock().await.is_some();
        let status = session.current_status();
        let last_error = session.current_error();
        let meta = self.build_live_meta(&session, connected, canvas_id);
        self.bus.acp_state().register_session(meta);

        AcpSessionStatusInfo {
            session_id: session.session_id.clone(),
            engine,
            title,
            cwd,
            connected,
            status,
            last_error,
            mcp_url: self.mcp_url.clone(),
        }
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
                model: rec.model.clone(),
                cwd: rec.cwd.clone(),
                remote_session_id: rec.remote_session_id.clone(),
                status: rec.status,
                last_error: rec.last_error.clone(),
                archived: rec.archived,
                visible: rec.visible,
                connected: false,
                is_drawer: rec.session_id == ACP_DRAWER_SESSION_ID,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            };
            self.bus.acp_state().register_session(live_meta);

            let session = Arc::new(ManagedAcpSession::new(AcpSessionSpec {
                session_id: rec.session_id.clone(),
                engine: rec.engine.clone(),
                title: rec.title.clone(),
                command: rec.command.clone(),
                args: rec.args.clone(),
                cwd: rec.cwd.clone(),
                interactive_permissions: true,
                permission_mode: rec.permission_mode.clone(),
                model: rec.model.clone(),
                parent_session_id: rec.parent_session_id.clone(),
            }));
            session.set_status_state(rec.status, rec.last_error.clone());
            self.sessions
                .lock()
                .await
                .insert(rec.session_id.clone(), session);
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
                model: rec.model.clone(),
                cwd: rec.cwd.clone(),
                remote_session_id: rec.remote_session_id.clone(),
                status: rec.status,
                last_error: rec.last_error.clone(),
                archived: rec.archived,
                visible: rec.visible,
                connected: false,
                is_drawer: rec.session_id == ACP_DRAWER_SESSION_ID,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            };
            self.bus.acp_state().register_session(live_meta);

            let sess = Arc::new(ManagedAcpSession::new(AcpSessionSpec {
                session_id: rec.session_id.clone(),
                engine: rec.engine,
                title: rec.title,
                command: rec.command,
                args: rec.args,
                cwd: rec.cwd,
                interactive_permissions: true,
                permission_mode: rec.permission_mode,
                model: rec.model,
                parent_session_id: rec.parent_session_id,
            }));
            sess.set_status_state(rec.status, rec.last_error);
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
        let (permission_mode, model) = session.snapshot_options();

        let mut client = AcpClient::spawn_with_options(
            &AcpAgentConfig {
                command: raw_cmd,
                args: raw_args,
                cwd: cwd.clone(),
            },
            AcpClientOptions {
                interactive_permissions: session.interactive_permissions.load(Ordering::SeqCst),
            },
        )
        .await?;

        client.initialize().await?;
        client
            .start_session_with_config(
                &cwd,
                &self.mcp_url,
                &self.mcp_token,
                model.as_deref(),
                permission_mode.as_deref(),
            )
            .await?;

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
        self.bus.acp_state().update_remote_meta(
            &session.session_id,
            client.remote_session_id().as_deref(),
            client.model().as_deref(),
            started_ts,
        );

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

                let is_turn_finished = matches!(&evt, AcpEvent::TurnFinished { .. });
                let stop_reason_copy = match &evt {
                    AcpEvent::TurnFinished { stop_reason } => Some(stop_reason.clone()),
                    _ => None,
                };

                let seq = seq_counter.fetch_add(1, Ordering::Relaxed);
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
        Ok(AcpSessionStatusInfo {
            connected: true,
            status: session.current_status(),
            ..info
        })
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
        let record = AcpSessionCardRecord {
            session_id: session_id.clone(),
            canvas_id: params.canvas_id.clone(),
            title: params.title.clone(),
            engine: params.engine.clone(),
            command: None,
            args: Vec::new(),
            cwd: params.cwd.clone(),
            remote_session_id: None,
            permission_mode: params.permission_mode.clone(),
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
            created_at: now,
            updated_at: now,
        };
        record
            .validate()
            .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
        store
            .upsert_acp_session(&record)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;

        let interactive = acp_permission_mode_is_interactive(params.permission_mode.as_deref());
        let session = Arc::new(ManagedAcpSession::new(AcpSessionSpec {
            session_id: session_id.clone(),
            engine: params.engine.clone(),
            title: params.title.clone(),
            command: None,
            args: Vec::new(),
            cwd: params.cwd.clone(),
            interactive_permissions: interactive,
            permission_mode: params.permission_mode.clone(),
            model: params.model.clone(),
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

        let prompt_fut = client.prompt(text);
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
        self.prompt_session_with_display(session_id, text, None)
            .await
    }

    pub async fn prompt_session_with_display(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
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
            self.bus.acp_state().append_user_prompt(
                &session.session_id,
                &stored_prompt,
                EventBus::now_ms(),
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
        client.respond_permission(request_id, decision).await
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
            h.forwarder.abort();
            let _ = h.client.shutdown_ref().await;
            true
        } else {
            false
        };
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
        let (engine, title, cwd) = sess.snapshot_meta();
        let connected = sess.client.lock().await.is_some();
        Some(AcpSessionStatusInfo {
            session_id: sess.session_id.clone(),
            engine,
            title,
            cwd,
            connected,
            status: sess.current_status(),
            last_error: sess.current_error(),
            mcp_url: self.mcp_url.clone(),
        })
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
                handle.forwarder.abort();
                let _ = handle.client.shutdown_ref().await;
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
