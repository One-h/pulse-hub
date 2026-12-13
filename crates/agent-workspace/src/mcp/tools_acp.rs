use super::{McpError, McpServer, ResolvedCallerSession};
use crate::acp::{
    detect_available_agents, AcpArchiveSessionParams, AcpDeleteSessionParams, AcpListForMcpParams,
    AcpReadForMcpParams, AcpSpawnParams,
};
use core_bus::{expand_tilde_path, normalize_engine_id};
use hub_contracts::acp::normalize_acp_permission_mode;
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
        let title = args
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'title'".into()))?
            .to_string();

        let raw_cwd = args
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'cwd'".into()))?;
        let cwd = expand_tilde_path(raw_cwd);
        if !Path::new(&cwd).is_dir() {
            return Err(McpError::InvalidParams(format!(
                "invalid working directory '{cwd}'"
            )));
        }

        let canvas = self.resolve_target_canvas_for_caller(
            args.get("canvasId").and_then(Value::as_str),
            caller,
        )?;

        let engine = match args
            .get("engine")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_engine) => normalize_engine_id(raw_engine)
                .ok_or_else(|| {
                    McpError::InvalidParams(format!("unknown ACP engine '{raw_engine}'"))
                })?
                .to_string(),
            None => detect_available_agents()
                .into_iter()
                .find(|a| a.installed)
                .map(|a| a.id)
                .unwrap_or_else(|| "claude".to_string()),
        };

        let permission_mode = match args
            .get("permissionMode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_mode) => Some(normalize_acp_permission_mode(raw_mode).ok_or_else(|| {
                McpError::InvalidParams(format!("unsupported permissionMode '{raw_mode}'"))
            })?),
            None => None,
        };

        let auto_deliver_artifacts = match args.get("autoDeliverArtifacts") {
            None | Some(Value::Null) => None,
            Some(val) => Some(val.as_bool().ok_or_else(|| {
                McpError::InvalidParams("'autoDeliverArtifacts' must be a boolean".into())
            })?),
        };

        let model = args
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let initial_prompt = args
            .get("initialPrompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let system_prompt = args
            .get("systemPrompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let parent_session_id = args
            .get("parentSessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| caller.map(|c| c.session_id.clone()));

        let outcome = self
            .acp_service
            .spawn(AcpSpawnParams {
                canvas_id: canvas.id,
                title,
                engine,
                cwd,
                initial_prompt,
                system_prompt,
                permission_mode,
                auto_deliver_artifacts,
                model,
                parent_session_id,
                parent_label: None,
            })
            .await?;

        Ok(serde_json::to_value(outcome)?)
    }

    pub(super) async fn tool_acp_send(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;
        let prompt = args
            .get("prompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'prompt'".into()))?;
        let source = self
            .acp_service
            .resolve_dispatch_source(args.get("source"), "acp_send")?;

        let out = self
            .acp_service
            .send_prompt(session_id, prompt, Some(source))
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
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;
        let out = self.acp_service.cancel_with_outcome(session_id).await?;
        Ok(serde_json::to_value(out)?)
    }

    pub(super) async fn tool_acp_archive(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;

        let force = match args.get("force") {
            None | Some(Value::Null) => false,
            Some(val) => val
                .as_bool()
                .ok_or_else(|| McpError::InvalidParams("'force' must be a boolean".into()))?,
        };

        let cascade_policy = match args.get("cascadeArtifacts") {
            None | Some(Value::Null) => CascadeArtifactsPolicy::Keep,
            Some(Value::String(raw)) => match CascadeArtifactsPolicy::parse(raw) {
                Some(policy) => policy,
                None => {
                    return Err(McpError::InvalidParams(format!(
                        "unsupported cascadeArtifacts '{raw}' for acp_archive (expected 'keep' or 'archive')"
                    )))
                }
            },
            Some(_) => {
                return Err(McpError::InvalidParams(
                    "'cascadeArtifacts' must be a string ('keep' or 'archive')".into(),
                ))
            }
        };

        let outcome = self
            .acp_service
            .archive(AcpArchiveSessionParams {
                session_id: session_id.to_string(),
                timeline: None,
                cascade_artifacts: cascade_policy,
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
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;

        let confirmed = match args.get("confirmed") {
            None | Some(Value::Null) => false,
            Some(val) => val
                .as_bool()
                .ok_or_else(|| McpError::InvalidParams("'confirmed' must be a boolean".into()))?,
        };

        let force = match args.get("force") {
            None | Some(Value::Null) => false,
            Some(val) => val
                .as_bool()
                .ok_or_else(|| McpError::InvalidParams("'force' must be a boolean".into()))?,
        };

        let cascade_policy = match args.get("cascadeArtifacts") {
            None | Some(Value::Null) => CascadeArtifactsPolicy::Keep,
            Some(Value::String(raw)) => CascadeArtifactsPolicy::parse(raw).ok_or_else(|| {
                McpError::InvalidParams(format!(
                    "unsupported cascadeArtifacts '{raw}' for acp_delete (expected 'keep', 'archive', or 'delete')"
                ))
            })?,
            Some(_) => {
                return Err(McpError::InvalidParams(
                    "'cascadeArtifacts' must be a string ('keep', 'archive', or 'delete')".into(),
                ))
            }
        };

        let outcome = self
            .acp_service
            .delete(AcpDeleteSessionParams {
                session_id: session_id.to_string(),
                confirmed,
                force,
                cascade_artifacts: cascade_policy,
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
        let canvas_id = args
            .get("canvasId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let include_archived = args
            .get("includeArchived")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let exclude_session_id = args
            .get("excludeSessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let result = self
            .acp_service
            .list_for_mcp(AcpListForMcpParams {
                canvas_id,
                include_archived,
                exclude_session_id,
            })
            .await?;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) async fn tool_acp_read(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("sessionId is required".into()))?
            .to_string();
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
            .acp_service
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
