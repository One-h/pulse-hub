use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpEvent {
    TextChunk { text: String },
    ThoughtChunk { text: String },
    ToolCall { title: String, status: String },
    PermissionApproved { title: String },
    TurnFinished { stop_reason: String },
    Error { message: String },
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

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, AcpError>>>>>;

pub struct AcpClient {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingMap,
    events_tx: broadcast::Sender<AcpEvent>,
    reader_task: JoinHandle<()>,
    next_id: AtomicU64,
    session_id: Option<String>,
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
        let (events_tx, _) = broadcast::channel(256);

        let reader_pending = pending.clone();
        let reader_stdin = stdin.clone();
        let reader_events = events_tx.clone();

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
                        let title = msg
                            .pointer("/params/toolCall/title")
                            .and_then(Value::as_str)
                            .unwrap_or("tool call")
                            .to_string();
                        let option_id = msg
                            .pointer("/params/options")
                            .and_then(Value::as_array)
                            .and_then(|opts| {
                                opts.iter()
                                    .find(|o| {
                                        o.get("kind")
                                            .and_then(Value::as_str)
                                            .is_some_and(|k| k.starts_with("allow"))
                                    })
                                    .or_else(|| opts.first())
                            })
                            .and_then(|o| o.get("optionId").and_then(Value::as_str))
                            .unwrap_or("allow_once")
                            .to_string();

                        let reply = json!({
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "outcome": {
                                    "outcome": "selected",
                                    "optionId": option_id
                                }
                            }
                        });
                        if let Ok(mut raw) = serde_json::to_string(&reply) {
                            raw.push('\n');
                            let mut guard = reader_stdin.lock().await;
                            let _ = guard.write_all(raw.as_bytes()).await;
                            let _ = guard.flush().await;
                        }
                        let _ = reader_events.send(AcpEvent::PermissionApproved { title });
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
                                let title = update
                                    .get("title")
                                    .and_then(Value::as_str)
                                    .or_else(|| update.get("toolCallId").and_then(Value::as_str))
                                    .unwrap_or("tool")
                                    .to_string();
                                let status = update
                                    .get("status")
                                    .and_then(Value::as_str)
                                    .unwrap_or("running")
                                    .to_string();
                                let _ = reader_events.send(AcpEvent::ToolCall { title, status });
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
            warn!("ACP agent stdout reader exited");
        });

        info!(command = %resolved_cmd, "spawned external ACP agent subprocess");
        Ok(Self {
            child,
            stdin,
            pending,
            events_tx,
            reader_task,
            next_id: AtomicU64::new(1),
            session_id: None,
        })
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
        let mut line = serde_json::to_string(&req)?;
        line.push('\n');

        {
            let mut guard = self.stdin.lock().await;
            guard.write_all(line.as_bytes()).await?;
            guard.flush().await?;
        }

        rx.await.map_err(|_| AcpError::Closed)?
    }

    pub async fn initialize(&mut self) -> Result<Value, AcpError> {
        self.call(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {}
            }),
        )
        .await
    }

    pub async fn start_session(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<String, AcpError> {
        let params = Self::build_session_new_params(cwd, mcp_url, mcp_token);
        let result = self.call("session/new", params).await?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string();
        self.session_id = Some(sid.clone());
        Ok(sid)
    }

    pub async fn prompt(&mut self, text: &str) -> Result<Value, AcpError> {
        let sid = self
            .session_id
            .clone()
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

    /// Gracefully terminate external ACP agent subprocess so idle footprint returns to 0 MB.
    pub async fn shutdown(mut self) -> Result<(), AcpError> {
        self.reader_task.abort();
        let _ = self.child.kill().await;
        Ok(())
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
