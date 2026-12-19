use super::args::{
    mcp_input_schema, opt_trimmed_field, parse_mcp_args, req_trimmed_field, AcpArchiveArgs,
    AcpCancelArgs, AcpDeleteArgs, AcpListArgs, AcpReadArgs, AcpSendArgs, AcpSpawnArgs,
};
use super::{McpError, McpServer, ResolvedCallerSession};
use crate::acp::{
    AcpArchiveSessionParams, AcpDeleteSessionParams, AcpListForMcpParams, AcpReadForMcpParams,
    AcpSessionService, AcpSpawnParams,
};
use crate::services::resolve_target_canvas_for_caller;
use core_bus::expand_tilde_path;
use hub_contracts::acp::AcpPermissionMode;
use serde_json::{json, Value};
use std::path::Path;

impl McpServer {
    pub(super) fn acp_spawn_tool_definition() -> Value {
        json!({
            "name": "acp_spawn",
            "description": "Spawn a new ACP session card on target canvas (defaults to active canvas) with non-overlapping placement; returns { sessionId, canvasId, status, layout }.",
            "inputSchema": mcp_input_schema::<AcpSpawnArgs>()
        })
    }

    pub(super) fn acp_send_tool_definition() -> Value {
        json!({
            "name": "acp_send",
            "description": "Send a prompt to an ACP session (queues FIFO if running); returns { ok, sessionId, queued, status }.",
            "inputSchema": mcp_input_schema::<AcpSendArgs>()
        })
    }

    pub(super) fn acp_cancel_tool_definition() -> Value {
        json!({
            "name": "acp_cancel",
            "description": "Cancel the active turn for an ACP session without clearing its timeline.",
            "inputSchema": mcp_input_schema::<AcpCancelArgs>()
        })
    }

    pub(super) fn acp_archive_tool_definition() -> Value {
        json!({
            "name": "acp_archive",
            "description": "Archive an ACP session card while preserving SQLite history (refuses running/waiting unless force=true).",
            "inputSchema": mcp_input_schema::<AcpArchiveArgs>()
        })
    }

    pub(super) fn acp_delete_tool_definition() -> Value {
        json!({
            "name": "acp_delete",
            "description": "Permanently delete an ACP session card and its history (requires confirmed=true; refuses running/waiting unless force=true).",
            "inputSchema": mcp_input_schema::<AcpDeleteArgs>()
        })
    }

    pub(super) fn acp_list_tool_definition() -> Value {
        json!({
            "name": "acp_list",
            "description": "List ACP sessions across canvases (active canvas first, then updatedAt descending).",
            "inputSchema": mcp_input_schema::<AcpListArgs>()
        })
    }

    pub(super) fn acp_read_tool_definition() -> Value {
        json!({
            "name": "acp_read",
            "description": "Read structured timeline, pending permissions, and metadata for an ACP session.",
            "inputSchema": mcp_input_schema::<AcpReadArgs>()
        })
    }

    pub(super) async fn tool_acp_spawn(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let parsed: AcpSpawnArgs = parse_mcp_args(args)?;
        let title = req_trimmed_field(&parsed.title, "title")?;
        let raw_cwd = req_trimmed_field(&parsed.cwd, "cwd")?;
        let cwd = expand_tilde_path(&raw_cwd);
        if !Path::new(&cwd).is_dir() {
            return Err(McpError::InvalidParams(format!(
                "invalid working directory '{cwd}'"
            )));
        }

        let canvas = resolve_target_canvas_for_caller(
            &self.services,
            parsed.canvas_id.as_deref(),
            caller.map(|c| c.session_id.as_str()),
            caller.map(|c| c.canvas_id.as_str()),
        )?;
        let engine =
            AcpSessionService::resolve_spawn_engine(parsed.engine.as_ref().map(|e| e.0.as_str()))?;
        let permission_mode = match opt_trimmed_field(parsed.permission_mode.map(|p| p.0)) {
            Some(raw_mode) => {
                Some(AcpPermissionMode::parse_flexible(&raw_mode).ok_or_else(|| {
                    McpError::InvalidParams(format!("unsupported permissionMode '{raw_mode}'"))
                })?)
            }
            None => None,
        };
        let parent_session_id = opt_trimmed_field(parsed.parent_session_id)
            .or_else(|| caller.map(|c| c.session_id.clone()));

        let outcome = self
            .services
            .acp_session
            .spawn(AcpSpawnParams {
                canvas_id: canvas.id,
                title,
                engine,
                cwd,
                initial_prompt: opt_trimmed_field(parsed.initial_prompt),
                system_prompt: opt_trimmed_field(parsed.system_prompt),
                permission_mode,
                auto_deliver_artifacts: parsed.auto_deliver_artifacts,
                model: opt_trimmed_field(parsed.model),
                thought_level: opt_trimmed_field(parsed.thought_level),
                parent_session_id,
                parent_label: None,
            })
            .await?;

        Ok(serde_json::to_value(outcome)?)
    }

    pub(super) async fn tool_acp_send(&self, args: Value) -> Result<Value, McpError> {
        let parsed: AcpSendArgs = parse_mcp_args(args)?;
        let session_id = req_trimmed_field(&parsed.session_id, "sessionId")?;
        let prompt = req_trimmed_field(&parsed.prompt, "prompt")?;
        let source_val = parsed.source.map(serde_json::to_value).transpose()?;
        let source = self
            .services
            .acp_session
            .resolve_dispatch_source(source_val.as_ref(), "acp_send")?;
        let out = self
            .services
            .acp_session
            .send_prompt(&session_id, &prompt, Some(source))
            .await?;
        Ok(json!({
            "ok": out.ok,
            "sessionId": out.session_id,
            "queued": out.queued,
            "status": out.status,
            "promptId": out.prompt_id,
        }))
    }

    pub(super) async fn tool_acp_cancel(&self, args: Value) -> Result<Value, McpError> {
        let parsed: AcpCancelArgs = parse_mcp_args(args)?;
        let session_id = req_trimmed_field(&parsed.session_id, "sessionId")?;
        let out = self
            .services
            .acp_session
            .cancel_with_outcome(&session_id)
            .await?;
        Ok(serde_json::to_value(out)?)
    }

    pub(super) async fn tool_acp_archive(&self, args: Value) -> Result<Value, McpError> {
        let parsed: AcpArchiveArgs = parse_mcp_args(args)?;
        let session_id = req_trimmed_field(&parsed.session_id, "sessionId")?;

        let outcome = self
            .services
            .acp_session
            .archive(AcpArchiveSessionParams {
                session_id,
                timeline: None,
                cascade_artifacts: parsed.cascade_artifacts.into(),
                force: parsed.force,
                origin: "mcp:acp_archive".to_string(),
            })
            .await?;

        Ok(json!({
            "ok": true,
            "sessionId": outcome.record.session_id,
            "canvasId": outcome.record.canvas_id,
            "archived": true,
            "alreadyArchived": outcome.already_archived,
            "affectedArtifacts": outcome.affected_artifacts,
        }))
    }

    pub(super) async fn tool_acp_delete(&self, args: Value) -> Result<Value, McpError> {
        let parsed: AcpDeleteArgs = parse_mcp_args(args)?;
        let session_id = req_trimmed_field(&parsed.session_id, "sessionId")?;

        let outcome = self
            .services
            .acp_session
            .delete(AcpDeleteSessionParams {
                session_id,
                confirmed: parsed.confirmed.unwrap_or(false),
                force: parsed.force,
                cascade_artifacts: parsed.cascade_artifacts,
                origin: "mcp:acp_delete".to_string(),
            })
            .await?;

        Ok(json!({
            "ok": true,
            "sessionId": outcome.session_id,
            "deleted": outcome.deleted,
            "affectedArtifacts": outcome.affected_artifacts,
        }))
    }

    pub(super) async fn tool_acp_list(&self, args: Value) -> Result<Value, McpError> {
        let parsed: AcpListArgs = parse_mcp_args(args)?;
        let result = self
            .services
            .acp_session
            .list_for_mcp(AcpListForMcpParams {
                canvas_id: opt_trimmed_field(parsed.canvas_id),
                include_archived: parsed.include_archived,
                exclude_session_id: opt_trimmed_field(parsed.exclude_session_id),
            })
            .await?;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) async fn tool_acp_read(&self, args: Value) -> Result<Value, McpError> {
        let parsed: AcpReadArgs = parse_mcp_args(args)?;
        let session_id = req_trimmed_field(&parsed.session_id, "sessionId")?;
        let limit = parsed.limit.clamp(1, 200);

        let result = self
            .services
            .acp_session
            .read_for_mcp(AcpReadForMcpParams {
                session_id,
                limit,
                before_seq: parsed.before_seq,
                include_tool_calls: parsed.include_tool_calls,
            })
            .await?;
        Ok(serde_json::to_value(result)?)
    }
}
