use super::attachments::{build_acp_prompt_content_blocks, parse_prompt_capabilities};
use super::permissions::{
    drain_and_resolve_pending_permissions, is_readonly_safe_tool, parse_permission_options,
    permission_mode_for_acp_mode_id, resolve_acp_mode_id_for_permission, select_permission_outcome,
    write_permission_outcome, PendingPermissionEntry, PendingPermissionMap,
};
use super::protocol::{
    extract_model_from_value, extract_session_title_from_value, format_tool_detail,
    is_method_unsupported_error, parse_models_snapshot, parse_modes_snapshot,
    parse_thought_level_snapshot, resolve_command_path,
};
use super::types::{
    AcpAgentConfig, AcpClientOptions, AcpError, AcpEvent, AcpModelSetResult,
    AcpSessionCapabilitiesSnapshot,
};
use core_bus::LocalCommandEnv;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};
use uuid::Uuid;
use widget_pkg::{
    AcpPermissionDecision, AcpPermissionMode, AcpPromptAttachment, AcpPromptCapabilities,
    AcpThoughtLevelSetResult,
};

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, AcpError>>>>>;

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
    supports_resume_session: AtomicBool,
    prompt_capabilities: Arc<StdMutex<AcpPromptCapabilities>>,
    model: Arc<StdMutex<Option<String>>>,
}

impl AcpClient {
    /// Build the standard ACP `session/new` JSON-RPC payload with injected local MCP server.
    pub fn build_session_new_params(cwd: &str, mcp_url: &str, mcp_token: &str) -> Value {
        Self::build_session_new_params_for_session(cwd, mcp_url, mcp_token, None)
    }

    /// Build the ACP `session/new` JSON-RPC payload with injected local MCP server and optional
    /// `X-Pulse-Hub-Session-Id` caller attribution header.
    pub fn build_session_new_params_for_session(
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Value {
        let mut headers = vec![json!({
            "name": "Authorization",
            "value": format!("Bearer {mcp_token}")
        })];
        if let Some(sid) = pulse_session_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128 && !widget_pkg::contains_control_chars(s))
        {
            headers.push(json!({
                "name": crate::mcp::MCP_SESSION_ID_HEADER,
                "value": sid
            }));
        }
        json!({
            "cwd": cwd,
            "mcpServers": [
                {
                    "name": "pulse-hub",
                    "type": "http",
                    "url": mcp_url,
                    "headers": headers
                }
            ]
        })
    }

    /// Build the ACP `session/load` (or `session/resume`) JSON-RPC payload carrying the remote
    /// `sessionId`, local MCP server config, and optional `X-Pulse-Hub-Session-Id` header.
    pub fn build_session_load_params(
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Value {
        let mut params =
            Self::build_session_new_params_for_session(cwd, mcp_url, mcp_token, pulse_session_id);
        if let Some(obj) = params.as_object_mut() {
            obj.insert("sessionId".into(), json!(remote_session_id));
        }
        params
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
        if let Some(path_env) = build_acp_child_path_env(&resolved_cmd) {
            cmd.env("PATH", path_env);
        }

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
                                write_permission_outcome(
                                    &reader_stdin,
                                    req_id,
                                    &perm_options,
                                    AcpPermissionDecision::AllowOnce,
                                )
                                .await;
                                let _ = reader_events.send(AcpEvent::PermissionApproved { title });
                            } else {
                                write_permission_outcome(
                                    &reader_stdin,
                                    req_id,
                                    &perm_options,
                                    AcpPermissionDecision::Reject,
                                )
                                .await;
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
                            write_permission_outcome(
                                &reader_stdin,
                                req_id,
                                &perm_options,
                                AcpPermissionDecision::AllowOnce,
                            )
                            .await;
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
                                if kind == "session_info_update" {
                                    if let Some(clean_title) =
                                        extract_session_title_from_value(update)
                                    {
                                        if let Ok(mut caps) = reader_caps.lock() {
                                            caps.title = Some(clean_title.clone());
                                        }
                                        let _ = reader_events
                                            .send(AcpEvent::TitleUpdated { title: clean_title });
                                    }
                                }
                                let parsed_models = parse_models_snapshot(update);
                                let parsed_modes = parse_modes_snapshot(update);
                                let parsed_thought = parse_thought_level_snapshot(update);
                                let has_config_options_array = update
                                    .get("configOptions")
                                    .and_then(Value::as_array)
                                    .is_some();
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
                                    if changed
                                        && parsed_models.is_none()
                                        && parsed_modes.is_none()
                                        && parsed_thought.is_none()
                                    {
                                        let _ = reader_events.send(AcpEvent::ModelUpdated {
                                            model: detected_model.clone(),
                                        });
                                    }
                                }
                                let had_thought_caps = reader_caps
                                    .lock()
                                    .map(|c| {
                                        !c.available_thought_levels.is_empty()
                                            || c.thought_level_config_id.is_some()
                                            || c.current_thought_level.is_some()
                                    })
                                    .unwrap_or(false);
                                let thought_cleared = parsed_thought.is_none()
                                    && has_config_options_array
                                    && had_thought_caps;
                                if parsed_models.is_some()
                                    || parsed_modes.is_some()
                                    || parsed_thought.is_some()
                                    || thought_cleared
                                {
                                    let mut emit_models = Vec::new();
                                    let mut emit_model_id = None;
                                    let mut emit_switch_supported = None;
                                    let mut emit_thought_level = None;
                                    let mut emit_thought_levels = None;
                                    let mut emit_thought_supported = None;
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
                                        if let Some(tl) = parsed_thought {
                                            if let Some(cur) = tl.current_thought_level {
                                                caps.current_thought_level = Some(cur);
                                            }
                                            if let Some(avail) = tl.available_thought_levels {
                                                caps.available_thought_levels = avail;
                                            }
                                            if let Some(cid) = tl.thought_level_config_id {
                                                caps.thought_level_config_id = Some(cid);
                                            }
                                            emit_thought_level = caps.current_thought_level.clone();
                                            emit_thought_levels =
                                                Some(caps.available_thought_levels.clone());
                                            emit_thought_supported = Some(
                                                !caps.available_thought_levels.is_empty()
                                                    && (caps.thought_level_config_id.is_some()
                                                        || caps.available_thought_levels.len() > 1),
                                            );
                                        } else if thought_cleared {
                                            caps.current_thought_level = None;
                                            caps.available_thought_levels.clear();
                                            caps.thought_level_config_id = None;
                                            emit_thought_level = None;
                                            emit_thought_levels = Some(Vec::new());
                                            emit_thought_supported = Some(false);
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
                                        thought_level: emit_thought_level,
                                        available_thought_levels: emit_thought_levels,
                                        thought_level_switch_supported: emit_thought_supported,
                                        permission_mode: emit_perm_mode,
                                        mode_id: emit_mode_id,
                                        prompt_capabilities: None,
                                        auto_deliver_artifacts: None,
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
            supports_resume_session: AtomicBool::new(false),
            prompt_capabilities: Arc::new(StdMutex::new(AcpPromptCapabilities::default())),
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
        let supports_resume = result
            .pointer("/agentCapabilities/sessionCapabilities/resume")
            .is_some_and(|v| !v.is_null() && v.as_bool() != Some(false));
        self.supports_resume_session
            .store(supports_resume, Ordering::SeqCst);
        let prompt_caps = parse_prompt_capabilities(&result);
        if let Ok(mut guard) = self.prompt_capabilities.lock() {
            *guard = prompt_caps.clone();
        }
        if let Ok(mut caps) = self.capabilities.lock() {
            caps.prompt_capabilities = Some(prompt_caps);
        }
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

    pub fn supports_resume_session(&self) -> bool {
        self.supports_resume_session.load(Ordering::SeqCst)
    }

    pub fn prompt_capabilities(&self) -> AcpPromptCapabilities {
        self.prompt_capabilities
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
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

    fn apply_capabilities_payload(&self, result: &Value) -> AcpSessionCapabilitiesSnapshot {
        let parsed_models = parse_models_snapshot(result);
        let parsed_modes = parse_modes_snapshot(result);
        let parsed_thought = parse_thought_level_snapshot(result);
        let has_config_options_array = result
            .get("configOptions")
            .and_then(Value::as_array)
            .is_some();
        let fallback_model = extract_model_from_value(result);
        let mut snapshot = AcpSessionCapabilitiesSnapshot::default();
        if let Ok(mut caps) = self.capabilities.lock() {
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
            if let Some(tl) = parsed_thought {
                if let Some(cur) = tl.current_thought_level {
                    caps.current_thought_level = Some(cur);
                }
                if let Some(avail) = tl.available_thought_levels {
                    caps.available_thought_levels = avail;
                }
                if let Some(cid) = tl.thought_level_config_id {
                    caps.thought_level_config_id = Some(cid);
                }
            } else if has_config_options_array {
                caps.current_thought_level = None;
                caps.available_thought_levels.clear();
                caps.thought_level_config_id = None;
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

    fn record_session_response(&self, sid: &str, result: &Value) -> AcpSessionCapabilitiesSnapshot {
        if let Ok(mut guard) = self.session_id.lock() {
            *guard = Some(sid.to_string());
        }
        let extracted_title = extract_session_title_from_value(result);
        if let Ok(mut caps) = self.capabilities.lock() {
            caps.remote_session_id = sid.to_string();
            if let Some(ref title) = extracted_title {
                caps.title = Some(title.clone());
            }
        }
        if let Some(title) = extracted_title {
            let _ = self.events_tx.send(AcpEvent::TitleUpdated { title });
        }
        self.apply_capabilities_payload(result)
    }

    pub async fn start_session_with_snapshot(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.start_session_with_snapshot_for_session(cwd, mcp_url, mcp_token, None)
            .await
    }

    pub async fn start_session_with_snapshot_for_session(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        let params =
            Self::build_session_new_params_for_session(cwd, mcp_url, mcp_token, pulse_session_id);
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
        self.load_session_for_session(remote_session_id, cwd, mcp_url, mcp_token, None)
            .await
    }

    pub async fn load_session_for_session(
        &mut self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        let params = Self::build_session_load_params(
            remote_session_id,
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
        );
        let result = self.call("session/load", params).await?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or(remote_session_id)
            .to_string();
        Ok(self.record_session_response(&sid, &result))
    }

    pub async fn resume_session(
        &mut self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.resume_session_for_session(remote_session_id, cwd, mcp_url, mcp_token, None)
            .await
    }

    pub async fn resume_session_for_session(
        &mut self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        let params = Self::build_session_load_params(
            remote_session_id,
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
        );
        let result = self.call("session/resume", params).await?;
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
            Ok(res_val) => {
                self.apply_capabilities_payload(&res_val);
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
                        Ok(res_val) => {
                            self.apply_capabilities_payload(&res_val);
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

    pub async fn set_thought_level(
        &self,
        thought_level: &str,
    ) -> Result<AcpThoughtLevelSetResult, AcpError> {
        let clean_level = thought_level.trim();
        if clean_level.is_empty() {
            return Err(AcpError::Rpc("thoughtLevel must not be empty".into()));
        }
        let sid = self
            .remote_session_id()
            .ok_or_else(|| AcpError::Rpc("session not started".into()))?;
        let caps = self.capabilities_snapshot();
        let config_id = match caps.thought_level_config_id.clone() {
            Some(cid) => cid,
            None if !caps.available_thought_levels.is_empty() => "thought_level".to_string(),
            None => {
                return Ok(AcpThoughtLevelSetResult {
                    supported: false,
                    applied_live: false,
                    current_thought_level: caps.current_thought_level,
                    message: Some("thought level option is not advertised by this session".into()),
                });
            }
        };

        match self
            .call(
                "session/set_config_option",
                json!({
                    "sessionId": sid,
                    "configId": config_id,
                    "value": clean_level
                }),
            )
            .await
        {
            Ok(res_val) => {
                let parsed_resp = parse_thought_level_snapshot(&res_val);
                let _ = self.apply_capabilities_payload(&res_val);
                let final_level = parsed_resp
                    .and_then(|s| s.current_thought_level)
                    .unwrap_or_else(|| clean_level.to_string());
                if let Ok(mut guard) = self.capabilities.lock() {
                    guard.current_thought_level = Some(final_level.clone());
                }
                Ok(AcpThoughtLevelSetResult {
                    supported: true,
                    applied_live: true,
                    current_thought_level: Some(final_level),
                    message: None,
                })
            }
            Err(err) if is_method_unsupported_error(&err) => Ok(AcpThoughtLevelSetResult {
                supported: false,
                applied_live: false,
                current_thought_level: caps.current_thought_level,
                message: Some(err.to_string()),
            }),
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
                drain_and_resolve_pending_permissions(
                    &self.pending_permissions,
                    &self.stdin,
                    &self.events_tx,
                    AcpPermissionDecision::AllowSession,
                )
                .await;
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
        self.prompt_blocks(vec![json!({ "type": "text", "text": text })])
            .await
    }

    pub async fn prompt_with_attachments(
        &self,
        text: &str,
        attachments: &[AcpPromptAttachment],
    ) -> Result<Value, AcpError> {
        if attachments.is_empty() {
            return self.prompt(text).await;
        }
        let caps = self.prompt_capabilities();
        let built = build_acp_prompt_content_blocks(text, attachments, &caps)?;
        debug!(
            attachment_count = attachments.len(),
            block_count = built.blocks.len(),
            degraded_images = built.degraded_images,
            degraded_files = built.degraded_files,
            "dispatching multimodal ACP prompt"
        );
        self.prompt_blocks(built.blocks).await
    }

    pub async fn prompt_blocks(&self, blocks: Vec<Value>) -> Result<Value, AcpError> {
        let sid = self
            .remote_session_id()
            .ok_or_else(|| AcpError::Rpc("session not started".into()))?;
        let result = self
            .call(
                "session/prompt",
                json!({
                    "sessionId": sid,
                    "prompt": blocks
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
        drain_and_resolve_pending_permissions(
            &self.pending_permissions,
            &self.stdin,
            &self.events_tx,
            AcpPermissionDecision::Reject,
        )
        .await;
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
            drain_and_resolve_pending_permissions(
                &self.pending_permissions,
                &self.stdin,
                &self.events_tx,
                AcpPermissionDecision::AllowSession,
            )
            .await;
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

/// Build an enriched `PATH` for spawned ACP subprocesses, prioritizing the resolved binary's
/// own directory so `#!/usr/bin/env node` shims (such as nvm-installed `dsh` or ACP adapters)
/// always resolve their sibling runtime even when launched from a minimal macOS/Windows GUI `PATH`.
fn build_acp_child_path_env(resolved_cmd: &str) -> Option<std::ffi::OsString> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(parent) = Path::new(resolved_cmd).parent() {
        if parent.is_absolute() && !parent.as_os_str().is_empty() {
            dirs.push(parent.to_path_buf());
        }
    }
    for dir in LocalCommandEnv::from_system().search_dirs() {
        if !dirs.iter().any(|existing| existing == &dir) {
            dirs.push(dir);
        }
    }
    if dirs.is_empty() {
        None
    } else {
        std::env::join_paths(dirs).ok()
    }
}
