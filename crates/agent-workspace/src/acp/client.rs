use super::host::AcpEngineHost;
use super::session::AcpSessionClient;
use super::types::{AcpAgentConfig, AcpClientOptions, AcpError, AcpSessionCapabilitiesSnapshot};
use hub_contracts::acp::{
    AcpPermissionDecision, AcpPermissionMode, AcpPromptAttachment, AcpPromptCapabilities,
    AcpThoughtLevelSetResult,
};
use hub_contracts::ipc::{AcpEvent, AcpModelSetResult};
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::broadcast;

/// Standalone single-subprocess ACP client wrapping a dedicated `AcpEngineHost` and
/// `AcpSessionClient`. Used for one-shot actions (`run_acp_prompt_once`) and direct protocol tests;
/// canvas/drawer multi-session management uses `AcpSessionPool` + shared `AcpEngineHostPool`.
pub struct AcpClient {
    host: Arc<AcpEngineHost>,
    session: AcpSessionClient,
}

impl AcpClient {
    /// Build the standard ACP `session/new` JSON-RPC payload with injected local MCP server.
    pub fn build_session_new_params(cwd: &str, mcp_url: &str, mcp_token: &str) -> Value {
        AcpSessionClient::build_session_new_params(cwd, mcp_url, mcp_token)
    }

    /// Build the ACP `session/new` JSON-RPC payload with injected local MCP server and optional
    /// `X-Pulse-Hub-Session-Id` caller attribution header.
    pub fn build_session_new_params_for_session(
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Value {
        AcpSessionClient::build_session_new_params_for_session(
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
        )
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
        AcpSessionClient::build_session_load_params(
            remote_session_id,
            cwd,
            mcp_url,
            mcp_token,
            pulse_session_id,
        )
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AcpEvent> {
        self.session.subscribe()
    }

    pub async fn spawn(config: &AcpAgentConfig) -> Result<Self, AcpError> {
        Self::spawn_with_options(config, AcpClientOptions::default()).await
    }

    pub async fn spawn_with_options(
        config: &AcpAgentConfig,
        options: AcpClientOptions,
    ) -> Result<Self, AcpError> {
        let host =
            AcpEngineHost::spawn_dedicated(&config.command, &config.args, &config.cwd).await?;
        let session = AcpSessionClient::attach(host.clone(), options);
        Ok(Self { host, session })
    }

    pub async fn initialize(&mut self) -> Result<Value, AcpError> {
        let result = self.host.initialize().await?;
        self.session.sync_host_init_metadata();
        Ok(result)
    }

    pub fn supports_load_session(&self) -> bool {
        self.session.supports_load_session()
    }

    pub fn supports_resume_session(&self) -> bool {
        self.session.supports_resume_session()
    }

    pub fn prompt_capabilities(&self) -> AcpPromptCapabilities {
        self.session.prompt_capabilities()
    }

    pub fn set_suppress_replay_updates(&self, suppress: bool) {
        self.session.set_suppress_replay_updates(suppress);
    }

    pub fn capabilities_snapshot(&self) -> AcpSessionCapabilitiesSnapshot {
        self.session.capabilities_snapshot()
    }

    pub async fn start_session_with_snapshot(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.session
            .start_session_with_snapshot(cwd, mcp_url, mcp_token)
            .await
    }

    pub async fn start_session_with_snapshot_for_session(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
        pulse_session_id: Option<&str>,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.session
            .start_session_with_snapshot_for_session(cwd, mcp_url, mcp_token, pulse_session_id)
            .await
    }

    pub async fn start_session(
        &mut self,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<String, AcpError> {
        self.session.start_session(cwd, mcp_url, mcp_token).await
    }

    pub async fn load_session(
        &mut self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.session
            .load_session(remote_session_id, cwd, mcp_url, mcp_token)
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
        self.session
            .load_session_for_session(remote_session_id, cwd, mcp_url, mcp_token, pulse_session_id)
            .await
    }

    pub async fn resume_session(
        &mut self,
        remote_session_id: &str,
        cwd: &str,
        mcp_url: &str,
        mcp_token: &str,
    ) -> Result<AcpSessionCapabilitiesSnapshot, AcpError> {
        self.session
            .resume_session(remote_session_id, cwd, mcp_url, mcp_token)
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
        self.session
            .resume_session_for_session(
                remote_session_id,
                cwd,
                mcp_url,
                mcp_token,
                pulse_session_id,
            )
            .await
    }

    pub async fn set_model(&self, model_id: &str) -> Result<AcpModelSetResult, AcpError> {
        self.session.set_model(model_id).await
    }

    pub async fn set_thought_level(
        &self,
        thought_level: &str,
    ) -> Result<AcpThoughtLevelSetResult, AcpError> {
        self.session.set_thought_level(thought_level).await
    }

    pub async fn set_mode(&self, mode_id: &str) -> Result<bool, AcpError> {
        self.session.set_mode(mode_id).await
    }

    pub async fn set_permission_mode(
        &self,
        mode: AcpPermissionMode,
    ) -> Result<Option<String>, AcpError> {
        self.session.set_permission_mode(mode).await
    }

    pub fn current_permission_mode(&self) -> AcpPermissionMode {
        self.session.current_permission_mode()
    }

    pub fn current_auto_allow(&self) -> bool {
        self.session.current_auto_allow()
    }

    pub fn remote_session_id(&self) -> Option<String> {
        self.session.remote_session_id()
    }

    pub fn model(&self) -> Option<String> {
        self.session.model()
    }

    pub async fn prompt(&self, text: &str) -> Result<Value, AcpError> {
        self.session.prompt(text).await
    }

    pub async fn prompt_with_attachments(
        &self,
        text: &str,
        attachments: &[AcpPromptAttachment],
    ) -> Result<Value, AcpError> {
        self.session
            .prompt_with_attachments(text, attachments)
            .await
    }

    pub async fn prompt_blocks(&self, blocks: Vec<Value>) -> Result<Value, AcpError> {
        self.session.prompt_blocks(blocks).await
    }

    pub async fn cancel(&self) -> Result<(), AcpError> {
        self.session.cancel().await
    }

    pub async fn has_pending_permissions(&self) -> bool {
        self.session.has_pending_permissions().await
    }

    pub async fn cancel_pending_permissions(&self) {
        self.session.cancel_pending_permissions().await
    }

    pub async fn respond_permission(
        &self,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), AcpError> {
        self.session.respond_permission(request_id, decision).await
    }

    pub async fn shutdown_ref(&self) -> Result<(), AcpError> {
        self.session.detach().await;
        self.host.shutdown().await
    }

    /// Gracefully terminate external ACP agent subprocess so idle footprint returns to 0 MB.
    pub async fn shutdown(self) -> Result<(), AcpError> {
        self.shutdown_ref().await
    }
}
