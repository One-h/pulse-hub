use super::{
    opt_bool_strict, opt_trimmed_str, req_trimmed_str, McpError, McpServer, ResolvedCallerSession,
};
use crate::acp::{
    AcpArchiveSessionParams, AcpDeleteSessionParams, AcpListForMcpParams, AcpReadForMcpParams,
    AcpSessionService, AcpSpawnParams,
};
use crate::services::resolve_target_canvas_for_caller;
use core_bus::expand_tilde_path;
use hub_contracts::acp::AcpPermissionMode;
use hub_contracts::artifact::CascadeArtifactsPolicy;
use serde_json::{json, Value};
use std::path::Path;

impl McpServer {
    pub(super) fn acp_spawn_tool_definition() -> Value {
        json!({
            "name": "acp_spawn",
            "description": "Spawn a new ACP session card on target canvas (defaults to active canvas) with non-overlapping placement; returns { sessionId, canvasId, status, layout }.",
            "inputSchema": {
                "type": "object",
                "required": ["title", "cwd"],
                "properties": {
                    "canvasId": { "type": "string" },
                    "title": { "type": "string" },
                    "engine": { "type": "string", "enum": ["claude", "codex", "agy", "opencode", "dsh"] },
                    "cwd": { "type": "string", "description": "Existing local working directory" },
                    "initialPrompt": { "type": "string" },
                    "systemPrompt": { "type": "string" },
                    "permissionMode": { "type": "string", "enum": ["ask", "auto_allow", "plan"] },
                    "autoDeliverArtifacts": { "type": "boolean" },
                    "model": { "type": "string" },
                    "parentSessionId": { "type": "string" }
                }
            }
        })
    }

    pub(super) fn acp_send_tool_definition() -> Value {
        json!({
            "name": "acp_send",
            "description": "Send a prompt to an ACP session (queues FIFO if running); returns { ok, sessionId, queued, status }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId", "prompt"],
                "properties": {
                    "sessionId": { "type": "string" },
                    "prompt": { "type": "string" },
                    "source": {
                        "description": "Optional dispatch source (sessionId string or { sessionId?, label?, kind? })",
                        "oneOf": [
                            { "type": "string" },
                            {
                                "type": "object",
                                "properties": {
                                    "sessionId": { "type": "string" },
                                    "label": { "type": "string" },
                                    "kind": { "type": "string" }
                                }
                            }
                        ]
                    }
                }
            }
        })
    }

    pub(super) fn acp_cancel_tool_definition() -> Value {
        json!({
            "name": "acp_cancel",
            "description": "Cancel the active turn for an ACP session without clearing its timeline.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": { "type": "string" }
                }
            }
        })
    }

    pub(super) fn acp_archive_tool_definition() -> Value {
        json!({
            "name": "acp_archive",
            "description": "Archive an ACP session card while preserving SQLite history (refuses running/waiting unless force=true).",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": { "type": "string" },
                    "force": { "type": "boolean", "default": false },
                    "cascadeArtifacts": { "type": "string", "enum": ["keep", "archive"], "default": "keep" }
                }
            }
        })
    }

    pub(super) fn acp_delete_tool_definition() -> Value {
        json!({
            "name": "acp_delete",
            "description": "Permanently delete an ACP session card and its history (requires confirmed=true; refuses running/waiting unless force=true).",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId", "confirmed"],
                "properties": {
                    "sessionId": { "type": "string" },
                    "confirmed": { "type": "boolean" },
                    "force": { "type": "boolean", "default": false },
                    "cascadeArtifacts": { "type": "string", "enum": ["keep", "archive", "delete"], "default": "keep" }
                }
            }
        })
    }

    pub(super) fn acp_list_tool_definition() -> Value {
        json!({
            "name": "acp_list",
            "description": "List ACP sessions across canvases (active canvas first, then updatedAt descending).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvasId": { "type": "string" },
                    "includeArchived": { "type": "boolean", "default": false },
                    "excludeSessionId": { "type": "string" }
                }
            }
        })
    }

    pub(super) fn acp_read_tool_definition() -> Value {
        json!({
            "name": "acp_read",
            "description": "Read structured timeline, pending permissions, and metadata for an ACP session.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 30 },
                    "includeToolCalls": { "type": "boolean", "default": false }
                }
            }
        })
    }

    pub(super) async fn tool_acp_spawn(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let title = req_trimmed_str(&args, "title")?;
        let raw_cwd = req_trimmed_str(&args, "cwd")?;
        let cwd = expand_tilde_path(&raw_cwd);
        if !Path::new(&cwd).is_dir() {
            return Err(McpError::InvalidParams(format!(
                "invalid working directory '{cwd}'"
            )));
        }

        let canvas = resolve_target_canvas_for_caller(
            &self.services,
            args.get("canvasId").and_then(Value::as_str),
            caller.map(|c| c.session_id.as_str()),
            caller.map(|c| c.canvas_id.as_str()),
        )?;
        let engine =
            AcpSessionService::resolve_spawn_engine(args.get("engine").and_then(Value::as_str))?;
        let permission_mode = match opt_trimmed_str(&args, "permissionMode") {
            Some(raw_mode) => {
                Some(AcpPermissionMode::parse_flexible(&raw_mode).ok_or_else(|| {
                    McpError::InvalidParams(format!("unsupported permissionMode '{raw_mode}'"))
                })?)
            }
            None => None,
        };
        let auto_deliver_artifacts = opt_bool_strict(&args, "autoDeliverArtifacts")?;
        let parent_session_id = opt_trimmed_str(&args, "parentSessionId")
            .or_else(|| caller.map(|c| c.session_id.clone()));

        let outcome = self
            .services
            .acp_session
            .spawn(AcpSpawnParams {
                canvas_id: canvas.id,
                title,
                engine,
                cwd,
                initial_prompt: opt_trimmed_str(&args, "initialPrompt"),
                system_prompt: opt_trimmed_str(&args, "systemPrompt"),
                permission_mode,
                auto_deliver_artifacts,
                model: opt_trimmed_str(&args, "model"),
                parent_session_id,
                parent_label: None,
            })
            .await?;

        Ok(serde_json::to_value(outcome)?)
    }

    pub(super) async fn tool_acp_send(&self, args: Value) -> Result<Value, McpError> {
        let session_id = req_trimmed_str(&args, "sessionId")?;
        let prompt = req_trimmed_str(&args, "prompt")?;
        let source = self
            .services
            .acp_session
            .resolve_dispatch_source(args.get("source"), "acp_send")?;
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
        let session_id = req_trimmed_str(&args, "sessionId")?;
        let out = self
            .services
            .acp_session
            .cancel_with_outcome(&session_id)
            .await?;
        Ok(serde_json::to_value(out)?)
    }

    pub(super) async fn tool_acp_archive(&self, args: Value) -> Result<Value, McpError> {
        let session_id = req_trimmed_str(&args, "sessionId")?;
        let force = opt_bool_strict(&args, "force")?.unwrap_or(false);
        let cascade_artifacts = parse_cascade_policy(&args, "acp_archive", false)?;

        let outcome = self
            .services
            .acp_session
            .archive(AcpArchiveSessionParams {
                session_id,
                timeline: None,
                cascade_artifacts,
                force,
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
        let session_id = req_trimmed_str(&args, "sessionId")?;
        let confirmed = opt_bool_strict(&args, "confirmed")?.unwrap_or(false);
        let force = opt_bool_strict(&args, "force")?.unwrap_or(false);
        let cascade_artifacts = parse_cascade_policy(&args, "acp_delete", true)?;

        let outcome = self
            .services
            .acp_session
            .delete(AcpDeleteSessionParams {
                session_id,
                confirmed,
                force,
                cascade_artifacts,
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
        let result = self
            .services
            .acp_session
            .list_for_mcp(AcpListForMcpParams {
                canvas_id: opt_trimmed_str(&args, "canvasId"),
                include_archived: args
                    .get("includeArchived")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                exclude_session_id: opt_trimmed_str(&args, "excludeSessionId"),
            })
            .await?;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) async fn tool_acp_read(&self, args: Value) -> Result<Value, McpError> {
        let session_id = req_trimmed_str(&args, "sessionId")?;
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(30)
            .clamp(1, 200) as usize;
        let before_seq = args.get("beforeSeq").and_then(Value::as_u64);
        let include_tool_calls = args
            .get("includeToolCalls")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let result = self
            .services
            .acp_session
            .read_for_mcp(AcpReadForMcpParams {
                session_id,
                limit,
                before_seq,
                include_tool_calls,
            })
            .await?;
        Ok(serde_json::to_value(result)?)
    }
}

fn parse_cascade_policy(
    args: &Value,
    tool_name: &str,
    allow_delete: bool,
) -> Result<CascadeArtifactsPolicy, McpError> {
    let expected = if allow_delete {
        "'keep', 'archive', or 'delete'"
    } else {
        "'keep' or 'archive'"
    };
    match args.get("cascadeArtifacts") {
        None | Some(Value::Null) => Ok(CascadeArtifactsPolicy::Keep),
        Some(Value::String(raw)) => CascadeArtifactsPolicy::parse(raw).ok_or_else(|| {
            McpError::InvalidParams(format!(
                "unsupported cascadeArtifacts '{raw}' for {tool_name} (expected {expected})"
            ))
        }),
        Some(_) => Err(McpError::InvalidParams(format!(
            "'cascadeArtifacts' must be a string ({expected})"
        ))),
    }
}
