use super::attachments::build_acp_prompt_content_blocks;
use super::host::{AcpEngineHost, SessionRoute};
use super::permissions::{
    drain_and_resolve_pending_permissions, resolve_acp_mode_id_for_permission,
    select_permission_outcome,
};
use super::protocol::{
    extract_session_title_from_value, is_method_unsupported_error, parse_thought_level_snapshot,
};
use super::types::{
    AcpClientOptions, AcpError, AcpSessionCapabilitiesSnapshot,
    MCP_OBSERVER_TARGET_SESSION_ID_HEADER, MCP_ROLE_HEADER, MCP_ROLE_OBSERVER,
    MCP_SESSION_ID_HEADER,
};
use hub_contracts::acp::{
    AcpPermissionDecision, AcpPermissionMode, AcpPromptAttachment, AcpPromptCapabilities,
    AcpThoughtLevelSetResult,
};
use hub_contracts::ipc::{AcpEvent, AcpModelSetResult};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::broadcast;
use tracing::{debug, warn};

/// Logical per-card ACP session handle multiplexed over a shared `AcpEngineHost`.
///
/// Each `AcpSessionClient` maintains strictly isolated `remote_session_id`, `permission_mode`,
/// `session_auto_allow`, `pending_permissions`, `capabilities`, `model`, `suppress_replay_updates`,
/// and `tool_titles` state. Cancelling or detaching a session never terminates the underlying
/// shared engine subprocess.
pub struct AcpSessionClient {
    host: Arc<AcpEngineHost>,
    route: Arc<SessionRoute>,
    session_id: StdMutex<Option<String>>,
    attachment_released: AtomicBool,
}

impl Drop for AcpSessionClient {
    fn drop(&mut self) {
        self.route.detached.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.session_id.lock() {
            if let Some(sid) = guard.take() {
                self.host.unregister_route(&sid, &self.route);
            }
        }
        self.route.close();
        self.release_host_attachment();
    }
}

impl AcpSessionClient {
    /// Build the standard ACP `session/new` JSON-RPC payload with injected local MCP server.
    pub fn build_session_new_params(cwd: &str, mcp_url: &str, mcp_token: &str) -> Value {
        Self::build_session_new_params_for_session(cwd, mcp_url, mcp_token, None)
    }

    /// Build the ACP `session/new` JSON-RPC payload with injected local MCP server and optional
    /// `X-Pulse-Hub-Session-Id` caller attribution header (compatible with both dedicated and
    /// shared-host multiplexed ACP sessions).
    pub fn build_session_new_params_for_session(
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Value {
        Self::build_session_new_params_internal(
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
            None,
            None,
        )
    }

    /// Build the ACP `session/new` JSON-RPC payload for a sidecar visual observer session,
    /// injecting `X-Pulse-Hub-Role: observer` and `X-Pulse-Hub-Observer-Target-Session-Id`.
    pub fn build_session_new_params_for_observer(
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        observer_session_id: &str,
        target_session_id: &str,
    ) -> Value {
        Self::build_session_new_params_internal(
            cwd,
            mcp_url,
            mcp_token,
            Some(observer_session_id),
            Some(MCP_ROLE_OBSERVER),
            Some(target_session_id),
        )
    }

    fn build_session_new_params_internal(
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
        role: Option<&str>,
        observer_target_session_id: Option<&str>,
    ) -> Value {
        let mut headers = vec![json!({
            "name": "Authorization",
            "value": format!("Bearer {mcp_token}")
        })];
        fn sanitize_header(raw: Option<&str>) -> Option<&str> {
            raw.map(str::trim).filter(|s| {
                !s.is_empty()
                    && s.len() <= 128
                    && !hub_contracts::validation::contains_control_chars(s)
            })
        }
        if let Some(sid) = sanitize_header(pulse_session_id) {
            headers.push(json!({
                "name": MCP_SESSION_ID_HEADER,
                "value": sid
            }));
        }
        if let Some(r) = sanitize_header(role) {
            headers.push(json!({
                "name": MCP_ROLE_HEADER,
                "value": r
            }));
        }
        if let Some(target_sid) = sanitize_header(observer_target_session_id) {
            headers.push(json!({
                "name": MCP_OBSERVER_TARGET_SESSION_ID_HEADER,
                "value": target_sid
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

    /// Attach a new isolated session handle to an existing (typically shared) `AcpEngineHost`.
    pub fn attach(host: Arc<AcpEngineHost>, options: AcpClientOptions) -> Self {
        let initial_mode = options
            .permission_mode
            .unwrap_or(if options.interactive_permissions {
                AcpPermissionMode::Ask
            } else {
                AcpPermissionMode::AutoSession
            });
        let route = Arc::new(SessionRoute::new(
            initial_mode,
            host.prompt_capabilities(),
            host.initial_model(),
        ));
        if options.observer_zero_write {
            route.observer_zero_write.store(true, Ordering::SeqCst);
        }
        host.increment_attached_clients();
        Self {
            host,
            route,
            session_id: StdMutex::new(None),
            attachment_released: AtomicBool::new(false),
        }
    }

    fn release_host_attachment(&self) {
        if !self.attachment_released.swap(true, Ordering::SeqCst) {
            self.host.decrement_attached_clients();
        }
    }

    pub(super) fn sync_host_init_metadata(&self) {
        let prompt_caps = self.host.prompt_capabilities();
        if let Ok(mut caps) = self.route.capabilities.lock() {
            caps.prompt_capabilities = Some(prompt_caps);
        }
        if let Some(detected_model) = self.host.initial_model() {
            if let Ok(mut guard) = self.route.model.lock() {
                if guard.is_none() {
                    *guard = Some(detected_model);
                }
            }
        }
    }

    pub fn host(&self) -> &Arc<AcpEngineHost> {
        &self.host
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AcpEvent> {
        self.route.subscribe()
    }

    pub fn is_alive(&self) -> bool {
        self.host.is_alive() && !self.route.is_closed()
    }

    pub fn is_detached(&self) -> bool {
        self.route.is_detached()
    }

    pub fn supports_load_session(&self) -> bool {
        self.host.supports_load_session()
    }

    pub fn supports_resume_session(&self) -> bool {
        self.host.supports_resume_session()
    }

    pub fn prompt_capabilities(&self) -> AcpPromptCapabilities {
        self.host.prompt_capabilities()
    }

    pub fn set_suppress_replay_updates(&self, suppress: bool) {
        self.route
            .suppress_replay_updates
            .store(suppress, Ordering::SeqCst);
    }

    pub fn capabilities_snapshot(&self) -> AcpSessionCapabilitiesSnapshot {
        self.route
            .capabilities
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn clear_existing_binding(&self) {
        if let Ok(mut guard) = self.session_id.lock() {
            if let Some(old_sid) = guard.take() {
                self.host.unregister_route(&old_sid, &self.route);
            }
        }
    }

    fn record_session_response(&self, sid: &str, result: &Value) -> AcpSessionCapabilitiesSnapshot {
        if let Ok(mut guard) = self.session_id.lock() {
            *guard = Some(sid.to_string());
        }
        let extracted_title = extract_session_title_from_value(result);
        if let Ok(mut caps) = self.route.capabilities.lock() {
            caps.remote_session_id = sid.to_string();
            if let Some(ref title) = extracted_title {
                caps.title = Some(title.clone());
            }
        }
        if let Some(title) = extracted_title {
            self.route.send_event(AcpEvent::TitleUpdated { title });
        }
        self.route.apply_capabilities_payload(result)
    }

    pub async fn start_session_with_snapshot(
        &self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.start_session_with_snapshot_for_session(cwd, mcp_url, mcp_token, None)
            .await
    }

    pub async fn start_session_with_snapshot_for_session(
        &self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.clear_existing_binding();
        let params =
            Self::build_session_new_params_for_session(cwd, mcp_url, mcp_token, pulse_session_id);
        let result = self
            .host
            .call_and_register_session("session/new", params, self.route.clone(), None)
            .await
            .map_err(|err| {
                warn!(
                    host_id = %self.host.host_id(),
                    engine = %self.host.key().engine,
                    cwd = %cwd,
                    error = %err,
                    "ACP session/new failed on engine host"
                );
                err
            })?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string();
        Ok(self.record_session_response(&sid, &result))
    }

    /// Start a restricted sidecar observer session with `X-Pulse-Hub-Role: observer` and
    /// `X-Pulse-Hub-Observer-Target-Session-Id` injected into `mcpServers`.
    pub async fn start_observer_session_with_snapshot(
        &self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        observer_session_id: &str,
        target_session_id: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.clear_existing_binding();
        let params = Self::build_session_new_params_for_observer(
            cwd,
            mcp_url,
            mcp_token,
            observer_session_id,
            target_session_id,
        );
        let result = self
            .host
            .call_and_register_session("session/new", params, self.route.clone(), None)
            .await?;
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string();
        Ok(self.record_session_response(&sid, &result))
    }

    pub async fn start_session(
        &self,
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
        &self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.load_session_for_session(remote_session_id, cwd, mcp_url, mcp_token, None)
            .await
    }

    pub async fn load_session_for_session(
        &self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.clear_existing_binding();
        // Pre-register route so replay `session/update` notifications emitted during `session/load`
        // are captured and suppressed when `suppress_replay_updates` is active.
        self.host
            .pre_register_route(remote_session_id, self.route.clone());
        let params = Self::build_session_load_params(
            remote_session_id,
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
        );
        let result = match self
            .host
            .call_and_register_session(
                "session/load",
                params,
                self.route.clone(),
                Some(remote_session_id.to_string()),
            )
            .await
        {
            Ok(val) => val,
            Err(err) => {
                self.host.unregister_route(remote_session_id, &self.route);
                return Err(err);
            }
        };
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or(remote_session_id)
            .to_string();
        if sid != remote_session_id {
            self.host.unregister_route(remote_session_id, &self.route);
        }
        Ok(self.record_session_response(&sid, &result))
    }

    pub async fn resume_session(
        &self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.resume_session_for_session(remote_session_id, cwd, mcp_url, mcp_token, None)
            .await
    }

    pub async fn resume_session_for_session(
        &self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.clear_existing_binding();
        self.host
            .pre_register_route(remote_session_id, self.route.clone());
        let params = Self::build_session_load_params(
            remote_session_id,
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
        );
        let result = match self
            .host
            .call_and_register_session(
                "session/resume",
                params,
                self.route.clone(),
                Some(remote_session_id.to_string()),
            )
            .await
        {
            Ok(val) => val,
            Err(err) => {
                self.host.unregister_route(remote_session_id, &self.route);
                return Err(err);
            }
        };
        let sid = result
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or(remote_session_id)
            .to_string();
        if sid != remote_session_id {
            self.host.unregister_route(remote_session_id, &self.route);
        }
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
            .host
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
                self.route.apply_capabilities_payload(&res_val);
                if let Ok(mut guard) = self.route.capabilities.lock() {
                    guard.current_model_id = Some(clean_model.to_string());
                }
                if let Ok(mut guard) = self.route.model.lock() {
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
                        .host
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
                            self.route.apply_capabilities_payload(&res_val);
                            if let Ok(mut guard) = self.route.capabilities.lock() {
                                guard.current_model_id = Some(clean_model.to_string());
                            }
                            if let Ok(mut guard) = self.route.model.lock() {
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
            .host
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
                let _ = self.route.apply_capabilities_payload(&res_val);
                let final_level = parsed_resp
                    .and_then(|s| s.current_thought_level)
                    .unwrap_or_else(|| clean_level.to_string());
                if let Ok(mut guard) = self.route.capabilities.lock() {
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
            .host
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
                if let Ok(mut guard) = self.route.capabilities.lock() {
                    guard.current_mode_id = Some(clean_mode.to_string());
                }
                Ok(true)
            }
            Err(err) if is_method_unsupported_error(&err) => {
                if let Some(config_id) = caps.mode_config_id {
                    match self
                        .host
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
                            if let Ok(mut guard) = self.route.capabilities.lock() {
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
        if let Ok(mut guard) = self.route.permission_mode.lock() {
            *guard = mode;
        }
        self.route
            .session_auto_allow
            .store(mode == AcpPermissionMode::AutoSession, Ordering::SeqCst);

        match mode {
            AcpPermissionMode::AutoSession => {
                let tx = self.route.clone_events_tx();
                drain_and_resolve_pending_permissions(
                    &self.route.pending_permissions,
                    self.host.stdin(),
                    tx.as_ref(),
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
        self.route
            .permission_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(AcpPermissionMode::Ask)
    }

    pub fn current_auto_allow(&self) -> bool {
        self.route.session_auto_allow.load(Ordering::SeqCst)
    }

    pub fn remote_session_id(&self) -> Option<String> {
        self.session_id.lock().ok().and_then(|g| g.clone())
    }

    pub fn model(&self) -> Option<String> {
        self.route.model.lock().ok().and_then(|g| g.clone())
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
            .host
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
        self.route
            .send_event(AcpEvent::TurnFinished { stop_reason });
        Ok(result)
    }

    /// Send protocol-level `session/cancel` for this session without disturbing the shared host.
    pub async fn cancel(&self) -> Result<(), AcpError> {
        self.cancel_pending_permissions().await;
        if let Some(sid) = self.remote_session_id() {
            let notif = json!({
                "jsonrpc": "2.0",
                "method": "session/cancel",
                "params": { "sessionId": sid }
            });
            self.host.write_json_line(&notif).await?;
        }
        Ok(())
    }

    pub async fn has_pending_permissions(&self) -> bool {
        !self.route.pending_permissions.lock().await.is_empty()
    }

    pub async fn cancel_pending_permissions(&self) {
        let tx = self.route.clone_events_tx();
        drain_and_resolve_pending_permissions(
            &self.route.pending_permissions,
            self.host.stdin(),
            tx.as_ref(),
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
            .route
            .pending_permissions
            .lock()
            .await
            .remove(request_id)
            .ok_or_else(|| AcpError::Rpc(format!("permission request '{request_id}' not found")))?;

        if decision == AcpPermissionDecision::AllowSession {
            self.route.session_auto_allow.store(true, Ordering::SeqCst);
            if let Ok(mut guard) = self.route.permission_mode.lock() {
                *guard = AcpPermissionMode::AutoSession;
            }
        }

        let outcome = select_permission_outcome(&entry.options, decision);
        let reply = json!({
            "jsonrpc": "2.0",
            "id": entry.rpc_id,
            "result": outcome
        });
        self.host.write_json_line(&reply).await?;
        self.route.send_event(AcpEvent::PermissionResolved {
            request_id: request_id.to_string(),
            decision,
            title: entry.title.clone(),
        });

        if decision == AcpPermissionDecision::AllowSession {
            let tx = self.route.clone_events_tx();
            drain_and_resolve_pending_permissions(
                &self.route.pending_permissions,
                self.host.stdin(),
                tx.as_ref(),
                AcpPermissionDecision::AllowSession,
            )
            .await;
        }

        Ok(())
    }

    /// Detach this session from its shared `AcpEngineHost`, rejecting any pending permissions
    /// owned by this session and closing its event stream without stopping the host process.
    pub async fn detach(&self) {
        self.route.detached.store(true, Ordering::SeqCst);
        if self.host.is_alive() {
            self.cancel_pending_permissions().await;
        } else {
            self.route.pending_permissions.lock().await.clear();
        }
        self.clear_existing_binding();
        self.route.close();
        self.release_host_attachment();
    }
}
