use super::{McpError, McpServer, ResolvedCallerSession};
use crate::acp::{detect_available_agents, AcpSpawnParams};
use core_bus::{normalize_engine_id, redact_sensitive_string, sanitize_context_value};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use widget_pkg::{
    expand_tilde_path, normalize_acp_permission_mode, strip_injected_acp_prompt_context,
    summarize_acp_preview, AcpDispatchSource, AcpListResult, AcpMcpSessionSummary,
    AcpPendingPermissionInfo, AcpPermissionOption, AcpReadResult, AcpReadTimelineMessage,
    AcpSessionStatus, AcpTimelineEntry, AcpTimelineMessageKind, AffectedArtifactsSummary,
    CascadeArtifactsPolicy,
};

impl McpServer {
    pub(super) fn acp_spawn_tool_definition() -> Value {
        json!({
            "name": "acp_spawn",
            "description": "Spawn a new ACP session card on the target canvas (defaults to active canvas), automatically finding a non-overlapping slot using card outer renderedBox geometry (and placing child cards adjacent to their parent card when parentSessionId is on the same canvas). Protected by maxConcurrentAcpSessions guardrail (returns CONCURRENCY_LIMIT_REACHED when active running sessions reach limit). Returns { sessionId, canvasId, status, layout }.",
            "inputSchema": {
                "type": "object",
                "required": ["title", "cwd"],
                "properties": {
                    "canvasId": { "type": "string", "description": "Optional target canvas ID (defaults to active canvas from desktop settings, or 'default')" },
                    "title": { "type": "string", "description": "Display title for the new ACP session card" },
                    "engine": { "type": "string", "enum": ["claude", "codex", "agy", "opencode", "dsh"], "description": "Optional ACP engine ID (defaults to an installed local engine, or 'claude')" },
                    "cwd": { "type": "string", "description": "Existing local working directory for the session" },
                    "initialPrompt": { "type": "string", "description": "Optional initial prompt to start running immediately (non-blocking)" },
                    "systemPrompt": { "type": "string", "description": "Optional persistent system prompt merged with platform default context on the first turn (and after session reset/reopen)" },
                    "permissionMode": { "type": "string", "enum": ["ask", "auto_allow", "plan"], "description": "Optional permission mode ('ask' | 'auto_allow' | 'plan'); defaults to DesktopSettings.defaultAcpPermissionMode when omitted" },
                    "autoDeliverArtifacts": { "type": "boolean", "description": "Optional. When true, injects concise canvas artifact routing guidance (canvas_deliver, canvas_rich_patch, and canvas_graph_patch) for complex tasks; defaults to DesktopSettings.autoDeliverCanvasArtifacts when omitted" },
                    "model": { "type": "string", "description": "Optional model identifier" },
                    "parentSessionId": { "type": "string", "description": "Optional parent/caller session ID for timeline dispatch attribution, visual lineage connection, and parent-adjacent card placement" }
                }
            }
        })
    }

    pub(super) fn acp_send_tool_definition() -> Value {
        json!({
            "name": "acp_send",
            "description": "Send a new prompt or reply to an existing ACP session card by sessionId. Non-blocking: if the target session is currently running, the prompt is queued FIFO and executed automatically when ready. Returns { ok, sessionId, queued, status }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId", "prompt"],
                "properties": {
                    "sessionId": { "type": "string", "description": "Target ACP session card ID" },
                    "prompt": { "type": "string", "description": "Prompt or reply text to deliver" },
                    "source": {
                        "description": "Optional dispatch source attribution (calling sessionId string or { sessionId?, label?, kind? })",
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
            "description": "Gracefully cancel the currently running turn for an ACP session card without destroying the card or clearing its historical timeline messages. Returns { ok, sessionId, cancelled, status }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": { "type": "string", "description": "Target ACP session card ID" }
                }
            }
        })
    }

    pub(super) fn acp_archive_tool_definition() -> Value {
        json!({
            "name": "acp_archive",
            "description": "Archive an ACP session card and remove it from the canvas while preserving its timeline history in SQLite (recoverable later). Optionally cascade deliverable artifacts linked via sourceSessionId ('keep' default, or 'archive'). Refuses sessions currently in 'running' or 'waiting' status unless force=true. Refuses built-in 'acp-drawer'. Idempotent when already archived. Returns { ok, sessionId, canvasId, archived, alreadyArchived, affectedArtifacts }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": { "type": "string", "description": "Target ACP session card ID to archive" },
                    "force": { "type": "boolean", "default": false, "description": "Optional. When false (default), refuses to archive a session currently in 'running' or 'waiting' status; pass true to disconnect and archive anyway" },
                    "cascadeArtifacts": {
                        "type": "string",
                        "enum": ["keep", "archive"],
                        "default": "keep",
                        "description": "Optional strategy for deliverable artifact cards linked via sourceSessionId: 'keep' (default, leave on canvas) or 'archive' (hide from canvas while preserving state and graph history)"
                    }
                }
            }
        })
    }

    pub(super) fn acp_delete_tool_definition() -> Value {
        json!({
            "name": "acp_delete",
            "description": "Permanently delete an ACP session card (active or archived), terminate any running subprocess, clean up in-memory state, and remove SQLite records. Optionally cascade deliverable artifacts linked via sourceSessionId ('keep' default, 'archive', or 'delete'). Requires confirmed=true. Refuses sessions currently in 'running' or 'waiting' status unless force=true. Refuses built-in 'acp-drawer'. Returns { ok, sessionId, deleted, affectedArtifacts }.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId", "confirmed"],
                "properties": {
                    "sessionId": { "type": "string", "description": "Target ACP session card ID to permanently delete" },
                    "confirmed": { "type": "boolean", "description": "Must be explicitly set to true to confirm permanent deletion" },
                    "force": { "type": "boolean", "default": false, "description": "Optional. When false (default), refuses to delete a session currently in 'running' or 'waiting' status; pass true to forcefully terminate and delete" },
                    "cascadeArtifacts": {
                        "type": "string",
                        "enum": ["keep", "archive", "delete"],
                        "default": "keep",
                        "description": "Optional strategy for deliverable artifact cards linked via sourceSessionId: 'keep' (default, leave on canvas), 'archive' (hide and preserve in archive drawer), or 'delete' (permanently delete artifacts, graph history, and stop live sources)"
                    }
                }
            }
        })
    }

    pub(super) fn acp_list_tool_definition() -> Value {
        json!({
            "name": "acp_list",
            "description": "List ACP agent sessions across canvases with active canvas prioritization (isCurrentCanvas: true sessions pinned first, then updatedAt descending). Omit canvasId for cross-canvas awareness; pass excludeSessionId to filter out the caller's own session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvasId": {
                        "type": "string",
                        "description": "Optional canvas ID to restrict results to a single canvas (omit for all canvases)"
                    },
                    "includeArchived": {
                        "type": "boolean",
                        "default": false,
                        "description": "Whether to include archived sessions (default false)"
                    },
                    "excludeSessionId": {
                        "type": "string",
                        "description": "Optional ACP sessionId to exclude from results (e.g. caller's own sessionId)"
                    }
                }
            }
        })
    }

    pub(super) fn acp_read_tool_definition() -> Value {
        json!({
            "name": "acp_read",
            "description": "Read structured timeline content, pending permission requests, and metadata for any ACP session across engines (Claude, Codex, AGY, OpenCode, DSH). Returns concise single-line tool summaries by default, or full tool inputs/outputs when includeToolCalls is true.",
            "inputSchema": {
                "type": "object",
                "required": ["sessionId"],
                "properties": {
                    "sessionId": {
                        "type": "string",
                        "description": "Target ACP sessionId returned by acp_list"
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "default": 30,
                        "description": "Maximum number of most recent timeline entries to return (default 30, max 200)"
                    },
                    "includeToolCalls": {
                        "type": "boolean",
                        "default": false,
                        "description": "When false (default), returns concise single-line tool summaries; when true, expands full sanitized tool input/output, detail, and locations"
                    }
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
            None => Some(
                self.bus
                    .store()
                    .load_desktop_settings()?
                    .default_acp_permission_mode
                    .to_acp_permission_mode(),
            ),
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

        let parent_label = match parent_session_id.as_deref() {
            Some(pid) => self
                .bus
                .store()
                .get_acp_session_with_timeline_limit(pid, 0)?
                .map(|rec| rec.title)
                .or_else(|| self.bus.acp_state().get_live_session(pid).map(|m| m.title)),
            None => None,
        };

        let outcome = self
            .acp_pool
            .spawn_session_card(AcpSpawnParams {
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
                parent_label,
            })
            .await?;

        Ok(serde_json::to_value(outcome)?)
    }

    fn resolve_dispatch_source(
        &self,
        raw_source: Option<&Value>,
        default_kind: &str,
    ) -> Result<AcpDispatchSource, McpError> {
        let store = self.bus.store();
        match raw_source {
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: None,
                        label: None,
                    });
                }
                let stripped = trimmed.strip_prefix("session:").map(str::trim);
                let candidate = stripped.unwrap_or(trimmed);
                if let Some(rec) = store.get_acp_session_with_timeline_limit(candidate, 0)? {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(rec.session_id),
                        label: Some(rec.title),
                    });
                }
                if stripped.is_some() || candidate.starts_with("acp-") {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(candidate.to_string()),
                        label: None,
                    });
                }
                Ok(AcpDispatchSource {
                    kind: default_kind.to_string(),
                    session_id: None,
                    label: Some(trimmed.to_string()),
                })
            }
            Some(Value::Object(map)) => {
                let kind = map
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_kind)
                    .to_string();
                let session_id = map
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let explicit_label = map
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let label = match (explicit_label, session_id.as_deref()) {
                    (Some(lbl), _) => Some(lbl),
                    (None, Some(sid)) => store
                        .get_acp_session_with_timeline_limit(sid, 0)?
                        .map(|rec| rec.title),
                    (None, None) => None,
                };
                Ok(AcpDispatchSource {
                    kind,
                    session_id,
                    label,
                })
            }
            _ => Ok(AcpDispatchSource {
                kind: default_kind.to_string(),
                session_id: None,
                label: None,
            }),
        }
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
        let source = self.resolve_dispatch_source(args.get("source"), "acp_send")?;

        let out = self
            .acp_pool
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
        let out = self
            .acp_pool
            .cancel_session_with_outcome(session_id)
            .await?;
        Ok(serde_json::to_value(out)?)
    }

    pub(super) async fn tool_acp_archive(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;

        if session_id == crate::acp::ACP_DRAWER_SESSION_ID {
            return Err(McpError::InvalidParams(
                "acp-drawer cannot be archived".into(),
            ));
        }

        let force = match args.get("force") {
            None | Some(Value::Null) => false,
            Some(val) => val
                .as_bool()
                .ok_or_else(|| McpError::InvalidParams("'force' must be a boolean".into()))?,
        };

        let cascade_policy = match args.get("cascadeArtifacts") {
            None | Some(Value::Null) => CascadeArtifactsPolicy::Keep,
            Some(Value::String(raw)) => match CascadeArtifactsPolicy::parse(raw) {
                Some(CascadeArtifactsPolicy::Keep) => CascadeArtifactsPolicy::Keep,
                Some(CascadeArtifactsPolicy::Archive) => CascadeArtifactsPolicy::Archive,
                _ => {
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

        let store = self.bus.store();
        let Some(stored) = store.get_acp_session_with_timeline_limit(session_id, 0)? else {
            return Err(McpError::InvalidParams(format!(
                "unknown sessionId '{session_id}'"
            )));
        };

        if stored.archived || stored.archived_at.is_some() {
            let _ = self
                .bus
                .disable_feedback_rules_for_target_session(&stored.session_id, "mcp:acp_archive")?;
            let affected_artifacts = self.bus.apply_session_artifact_cascade(
                &stored.session_id,
                cascade_policy,
                "mcp:acp_archive",
            )?;
            return Ok(json!({
                "ok": true,
                "sessionId": stored.session_id,
                "canvasId": stored.canvas_id,
                "archived": true,
                "alreadyArchived": true,
                "affectedArtifacts": affected_artifacts,
            }));
        }

        let pool_status = self
            .acp_pool
            .session_status(session_id)
            .await
            .map(|info| info.status);
        let live_status = self
            .bus
            .acp_state()
            .get_live_session(session_id)
            .map(|meta| meta.status);
        let effective_status = pool_status.or(live_status).unwrap_or(stored.status);

        if matches!(
            effective_status,
            AcpSessionStatus::Running | AcpSessionStatus::Waiting
        ) && !force
        {
            let status_label = match effective_status {
                AcpSessionStatus::Running => "running",
                AcpSessionStatus::Waiting => "waiting",
                _ => "active",
            };
            return Err(McpError::InvalidParams(format!(
                "cannot archive active ACP session '{session_id}' while status is '{status_label}'; call acp_cancel first or pass force: true"
            )));
        }

        let archived = self
            .acp_pool
            .archive_session(session_id, None)
            .await?
            .ok_or_else(|| McpError::InvalidParams(format!("unknown sessionId '{session_id}'")))?;

        let _ = self
            .bus
            .disable_feedback_rules_for_target_session(&archived.session_id, "mcp:acp_archive")?;

        let affected_artifacts = self.bus.apply_session_artifact_cascade(
            &archived.session_id,
            cascade_policy,
            "mcp:acp_archive",
        )?;

        self.bus.publish(
            "hub.acp.updated",
            json!({
                "action": "archived",
                "sessionId": archived.session_id,
                "canvasId": archived.canvas_id,
                "affectedArtifacts": affected_artifacts,
            }),
            "mcp:acp_archive",
        );

        tracing::info!(
            session_id = %archived.session_id,
            canvas_id = %archived.canvas_id,
            force,
            cascade_artifacts = %cascade_policy.as_str(),
            affected_artifact_count = affected_artifacts.count,
            "archived ACP session via MCP"
        );

        Ok(json!({
            "ok": true,
            "sessionId": archived.session_id,
            "canvasId": archived.canvas_id,
            "archived": true,
            "alreadyArchived": false,
            "affectedArtifacts": affected_artifacts,
        }))
    }

    pub(super) async fn tool_acp_delete(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'sessionId'".into()))?;

        if session_id == crate::acp::ACP_DRAWER_SESSION_ID {
            return Err(McpError::InvalidParams(
                "acp-drawer cannot be deleted".into(),
            ));
        }

        let confirmed = match args.get("confirmed") {
            None | Some(Value::Null) => false,
            Some(val) => val
                .as_bool()
                .ok_or_else(|| McpError::InvalidParams("'confirmed' must be a boolean".into()))?,
        };
        if !confirmed {
            return Err(McpError::ConfirmationRequired(format!(
                "acp_delete('{session_id}') requires explicit confirmed: true"
            )));
        }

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

        let store = self.bus.store();
        let stored = store.get_acp_session_with_timeline_limit(session_id, 0)?;
        let live = self.bus.acp_state().get_live_session(session_id);
        let pool_status = self
            .acp_pool
            .session_status(session_id)
            .await
            .map(|info| info.status);

        if stored.is_none() && live.is_none() && pool_status.is_none() {
            let affected_artifacts = AffectedArtifactsSummary {
                action: cascade_policy,
                count: 0,
                widget_ids: Vec::new(),
            };
            return Ok(json!({
                "ok": true,
                "sessionId": session_id,
                "deleted": false,
                "affectedArtifacts": affected_artifacts,
            }));
        }

        let effective_status = pool_status
            .or_else(|| live.as_ref().map(|meta| meta.status))
            .or_else(|| stored.as_ref().map(|rec| rec.status));
        if matches!(
            effective_status,
            Some(AcpSessionStatus::Running | AcpSessionStatus::Waiting)
        ) && !force
        {
            let status_label = match effective_status {
                Some(AcpSessionStatus::Running) => "running",
                Some(AcpSessionStatus::Waiting) => "waiting",
                _ => "active",
            };
            return Err(McpError::InvalidParams(format!(
                "cannot delete active ACP session '{session_id}' while status is '{status_label}'; call acp_cancel first or pass force: true"
            )));
        }

        let canvas_id = live
            .as_ref()
            .map(|meta| meta.canvas_id.clone())
            .or_else(|| stored.as_ref().map(|rec| rec.canvas_id.clone()))
            .unwrap_or_else(|| widget_pkg::DEFAULT_CANVAS_ID.to_string());

        let engine_hint = live
            .as_ref()
            .map(|meta| meta.engine.clone())
            .or_else(|| stored.as_ref().map(|rec| rec.engine.clone()));

        let had_live = self.acp_pool.destroy_session(session_id).await?;
        if !had_live {
            if let Some(ref engine) = engine_hint {
                self.bus.remove_in_app_acp_session(engine, session_id);
            }
        }
        let deleted_store = store.delete_acp_session(session_id)?;
        let deleted = deleted_store || had_live || live.is_some();

        let _ = self
            .bus
            .cleanup_feedback_rules_for_target_session(session_id, "mcp:acp_delete")?;

        let affected_artifacts = if deleted {
            self.bus
                .apply_session_artifact_cascade(session_id, cascade_policy, "mcp:acp_delete")?
        } else {
            AffectedArtifactsSummary {
                action: cascade_policy,
                count: 0,
                widget_ids: Vec::new(),
            }
        };

        if deleted {
            if let Some(attachments_dir) = self.acp_attachments_dir() {
                crate::acp::remove_managed_session_attachments(attachments_dir, session_id);
            }
            self.bus.publish(
                "hub.acp.updated",
                json!({
                    "action": "deleted",
                    "sessionId": session_id,
                    "canvasId": canvas_id,
                    "affectedArtifacts": affected_artifacts,
                }),
                "mcp:acp_delete",
            );
            tracing::info!(
                session_id = %session_id,
                canvas_id = %canvas_id,
                force,
                cascade_artifacts = %cascade_policy.as_str(),
                affected_artifact_count = affected_artifacts.count,
                "deleted ACP session via MCP"
            );
        }

        Ok(json!({
            "ok": true,
            "sessionId": session_id,
            "deleted": deleted,
            "affectedArtifacts": affected_artifacts,
        }))
    }

    pub(super) async fn tool_acp_list(&self, args: Value) -> Result<Value, McpError> {
        let store = self.bus.store();
        let requested_canvas_id = args
            .get("canvasId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(cid) = requested_canvas_id {
            if store.get_canvas(cid)?.is_none() {
                return Err(McpError::InvalidParams(format!("unknown canvasId '{cid}'")));
            }
        }
        let include_archived = args
            .get("includeArchived")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let exclude_session_id = args
            .get("excludeSessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let active_canvas = self.resolve_target_canvas(None)?;
        let canvas_names: HashMap<String, String> = store
            .list_canvases()?
            .into_iter()
            .map(|c| (c.id, c.name))
            .collect();

        let mut merged: HashMap<String, MergedAcpSession> = HashMap::new();
        for rec in store.list_acp_sessions_with_timeline_limit(None, 0)? {
            let is_drawer = rec.session_id == crate::acp::ACP_DRAWER_SESSION_ID;
            merged.insert(
                rec.session_id.clone(),
                MergedAcpSession {
                    session_id: rec.session_id,
                    canvas_id: rec.canvas_id,
                    title: rec.title,
                    engine: rec.engine,
                    model: rec.model,
                    cwd: rec.cwd,
                    remote_session_id: rec.remote_session_id,
                    status: rec.status,
                    last_error: rec.last_error,
                    archived: rec.archived,
                    auto_deliver_artifacts: rec.auto_deliver_artifacts,
                    connected: false,
                    is_drawer,
                    created_at: rec.created_at,
                    updated_at: rec.updated_at,
                },
            );
        }

        for live in self.bus.acp_state().list_live_sessions() {
            match merged.get_mut(&live.session_id) {
                Some(entry) => {
                    entry.canvas_id = live.canvas_id;
                    entry.title = live.title;
                    entry.engine = live.engine;
                    if live.model.is_some() {
                        entry.model = live.model;
                    }
                    entry.cwd = live.cwd;
                    if live.remote_session_id.is_some() {
                        entry.remote_session_id = live.remote_session_id;
                    }
                    entry.status = live.status;
                    entry.last_error = live.last_error;
                    entry.archived = live.archived;
                    entry.auto_deliver_artifacts = live.auto_deliver_artifacts;
                    entry.connected = live.connected;
                    entry.is_drawer = live.is_drawer;
                    entry.updated_at = entry.updated_at.max(live.updated_at);
                }
                None => {
                    merged.insert(
                        live.session_id.clone(),
                        MergedAcpSession {
                            session_id: live.session_id,
                            canvas_id: live.canvas_id,
                            title: live.title,
                            engine: live.engine,
                            model: live.model,
                            cwd: live.cwd,
                            remote_session_id: live.remote_session_id,
                            status: live.status,
                            last_error: live.last_error,
                            archived: live.archived,
                            auto_deliver_artifacts: live.auto_deliver_artifacts,
                            connected: live.connected,
                            is_drawer: live.is_drawer,
                            created_at: live.created_at,
                            updated_at: live.updated_at,
                        },
                    );
                }
            }
        }

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let acp_state = self.bus.acp_state();
        let mut summaries: Vec<AcpMcpSessionSummary> = Vec::new();

        for item in merged.into_values() {
            if let Some(ex) = exclude_session_id {
                if item.session_id == ex {
                    continue;
                }
            }
            if !include_archived && item.archived {
                continue;
            }
            if let Some(target_cid) = requested_canvas_id {
                if item.canvas_id != target_cid {
                    continue;
                }
            }

            let summary = acp_state
                .get_timeline_summary(&item.session_id)
                .unwrap_or_default();
            if item.is_drawer && !item.connected && summary.message_count == 0 {
                continue;
            }

            let canvas_name = canvas_names
                .get(&item.canvas_id)
                .cloned()
                .unwrap_or_else(|| {
                    if item.canvas_id == active_canvas.id {
                        active_canvas.name.clone()
                    } else {
                        item.canvas_id.clone()
                    }
                });
            let is_current_canvas = item.canvas_id == active_canvas.id;

            let last_user_prompt = summary
                .last_user_entry
                .as_ref()
                .and_then(|e| e.text.as_deref())
                .map(strip_injected_acp_prompt_context)
                .map(|t| redact_sensitive_string(&t, &secret_plaintexts))
                .and_then(|t| summarize_acp_preview(&t, 160));

            let last_assistant_summary = summary
                .last_assistant_or_error_entry
                .as_ref()
                .and_then(|e| match e.kind {
                    AcpTimelineMessageKind::Assistant => e.text.as_deref(),
                    AcpTimelineMessageKind::Error => e
                        .error_summary
                        .as_deref()
                        .or(e.detail.as_deref())
                        .or(e.text.as_deref()),
                    _ => None,
                })
                .map(|t| redact_sensitive_string(t, &secret_plaintexts))
                .and_then(|t| summarize_acp_preview(&t, 200));

            let updated_at = item.updated_at.max(summary.last_ts.unwrap_or(0));

            summaries.push(AcpMcpSessionSummary {
                session_id: item.session_id,
                canvas_id: item.canvas_id,
                canvas_name,
                is_current_canvas,
                title: redact_sensitive_string(&item.title, &secret_plaintexts),
                engine: item.engine,
                model: item.model,
                cwd: redact_sensitive_string(&item.cwd, &secret_plaintexts),
                remote_session_id: item.remote_session_id,
                status: item.status,
                archived: item.archived,
                auto_deliver_artifacts: item.auto_deliver_artifacts,
                last_user_prompt,
                last_assistant_summary,
                message_count: summary.message_count,
                updated_at,
            });
        }

        summaries.sort_by(|a, b| {
            b.is_current_canvas
                .cmp(&a.is_current_canvas)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
                .then_with(|| a.session_id.cmp(&b.session_id))
        });

        let result = AcpListResult {
            active_canvas_id: active_canvas.id,
            active_canvas_name: active_canvas.name,
            count: summaries.len(),
            sessions: summaries,
        };
        Ok(serde_json::to_value(result)?)
    }

    pub(super) async fn tool_acp_read(&self, args: Value) -> Result<Value, McpError> {
        let session_id = args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("sessionId is required".into()))?;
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

        let store = self.bus.store();
        let stored_opt = store.get_acp_session_with_timeline_limit(session_id, 0)?;
        let live_opt = self.bus.acp_state().get_live_session(session_id);
        let merged = merge_single_acp_session(stored_opt, live_opt)
            .ok_or_else(|| McpError::InvalidParams(format!("unknown sessionId '{session_id}'")))?;

        let active_canvas = self.resolve_target_canvas(None)?;
        let canvas_name = store
            .get_canvas(&merged.canvas_id)?
            .map(|c| c.name)
            .unwrap_or_else(|| {
                if merged.canvas_id == active_canvas.id {
                    active_canvas.name.clone()
                } else {
                    merged.canvas_id.clone()
                }
            });
        let is_current_canvas = merged.canvas_id == active_canvas.id;

        let secret_plaintexts = self.bus.collect_all_secret_plaintexts();
        let empty_schema = json!({});
        let page = self
            .bus
            .acp_state()
            .get_timeline_page(session_id, before_seq, limit)?;
        let total_messages = page.total_count;
        let truncated = page.has_more;

        let pending_entries = self.bus.acp_state().get_pending_permissions(session_id)?;
        let pending_permissions: Vec<AcpPendingPermissionInfo> = pending_entries
            .iter()
            .map(|entry| AcpPendingPermissionInfo {
                request_id: entry.request_id.clone().unwrap_or_else(|| entry.id.clone()),
                tool_call_id: entry.tool_call_id.clone(),
                title: redact_sensitive_string(
                    entry.title.as_deref().unwrap_or("Permission request"),
                    &secret_plaintexts,
                ),
                tool_kind: entry.tool_kind.clone(),
                raw_input: entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(&empty_schema, val, &secret_plaintexts)),
                options: entry
                    .options
                    .iter()
                    .map(|opt| AcpPermissionOption {
                        option_id: opt.option_id.clone(),
                        name: redact_sensitive_string(&opt.name, &secret_plaintexts),
                        kind: opt.kind.clone(),
                    })
                    .collect(),
                ts: entry.ts,
            })
            .collect();

        let messages: Vec<AcpReadTimelineMessage> = page
            .entries
            .iter()
            .map(|entry| {
                format_acp_read_message(
                    entry,
                    include_tool_calls,
                    &empty_schema,
                    &secret_plaintexts,
                )
            })
            .collect();

        let updated_at = merged
            .updated_at
            .max(page.entries.last().map_or(0, |entry| entry.ts));
        let last_error = merged
            .last_error
            .as_deref()
            .map(|err| redact_sensitive_string(err, &secret_plaintexts));

        let result = AcpReadResult {
            session_id: merged.session_id,
            canvas_id: merged.canvas_id,
            canvas_name,
            is_current_canvas,
            title: redact_sensitive_string(&merged.title, &secret_plaintexts),
            engine: merged.engine,
            model: merged.model,
            cwd: redact_sensitive_string(&merged.cwd, &secret_plaintexts),
            remote_session_id: merged.remote_session_id,
            status: merged.status,
            last_error,
            archived: merged.archived,
            auto_deliver_artifacts: merged.auto_deliver_artifacts,
            include_tool_calls,
            total_messages,
            truncated,
            pending_permissions,
            messages,
            created_at: merged.created_at,
            updated_at,
        };
        Ok(serde_json::to_value(result)?)
    }
}

struct MergedAcpSession {
    session_id: String,
    canvas_id: String,
    title: String,
    engine: String,
    model: Option<String>,
    cwd: String,
    remote_session_id: Option<String>,
    status: AcpSessionStatus,
    last_error: Option<String>,
    archived: bool,
    auto_deliver_artifacts: bool,
    connected: bool,
    is_drawer: bool,
    created_at: i64,
    updated_at: i64,
}

fn merge_single_acp_session(
    stored: Option<widget_pkg::AcpSessionCardRecord>,
    live: Option<core_bus::AcpLiveSessionMeta>,
) -> Option<MergedAcpSession> {
    match (stored, live) {
        (Some(rec), Some(live)) => Some(MergedAcpSession {
            session_id: rec.session_id,
            canvas_id: live.canvas_id,
            title: live.title,
            engine: live.engine,
            model: live.model.or(rec.model),
            cwd: live.cwd,
            remote_session_id: live.remote_session_id.or(rec.remote_session_id),
            status: live.status,
            last_error: live.last_error.or(rec.last_error),
            archived: live.archived,
            auto_deliver_artifacts: live.auto_deliver_artifacts,
            connected: live.connected,
            is_drawer: live.is_drawer,
            created_at: rec.created_at,
            updated_at: rec.updated_at.max(live.updated_at),
        }),
        (Some(rec), None) => {
            let is_drawer = rec.session_id == crate::acp::ACP_DRAWER_SESSION_ID;
            Some(MergedAcpSession {
                session_id: rec.session_id,
                canvas_id: rec.canvas_id,
                title: rec.title,
                engine: rec.engine,
                model: rec.model,
                cwd: rec.cwd,
                remote_session_id: rec.remote_session_id,
                status: rec.status,
                last_error: rec.last_error,
                archived: rec.archived,
                auto_deliver_artifacts: rec.auto_deliver_artifacts,
                connected: false,
                is_drawer,
                created_at: rec.created_at,
                updated_at: rec.updated_at,
            })
        }
        (None, Some(live)) => Some(MergedAcpSession {
            session_id: live.session_id,
            canvas_id: live.canvas_id,
            title: live.title,
            engine: live.engine,
            model: live.model,
            cwd: live.cwd,
            remote_session_id: live.remote_session_id,
            status: live.status,
            last_error: live.last_error,
            archived: live.archived,
            auto_deliver_artifacts: live.auto_deliver_artifacts,
            connected: live.connected,
            is_drawer: live.is_drawer,
            created_at: live.created_at,
            updated_at: live.updated_at,
        }),
        (None, None) => None,
    }
}

fn format_tool_single_line_summary(
    title: &str,
    status: &str,
    tool_kind: Option<&str>,
    detail: Option<&str>,
    secret_plaintexts: &[String],
) -> String {
    let prefix = tool_kind
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("tool");
    let clean_title = redact_sensitive_string(title.trim(), secret_plaintexts);
    let clean_status = if status.trim().is_empty() {
        "running"
    } else {
        status.trim()
    };
    let mut base = format!("[{prefix}] {clean_title} ({clean_status})");
    if let Some(d) = detail.map(|s| redact_sensitive_string(s, secret_plaintexts)) {
        if let Some(one_line) = summarize_acp_preview(&d, 100) {
            base.push_str(" — ");
            base.push_str(&one_line);
        }
    }
    base
}

fn format_acp_read_message(
    entry: &AcpTimelineEntry,
    include_tool_calls: bool,
    empty_schema: &Value,
    secret_plaintexts: &[String],
) -> AcpReadTimelineMessage {
    let role = match entry.kind {
        AcpTimelineMessageKind::User => "user",
        AcpTimelineMessageKind::Assistant => "assistant",
        AcpTimelineMessageKind::Thought => "thought",
        AcpTimelineMessageKind::Tool => "tool",
        AcpTimelineMessageKind::Permission => "permission",
        AcpTimelineMessageKind::Error => "error",
    }
    .to_string();

    let mut msg = AcpReadTimelineMessage {
        id: entry.id.clone(),
        seq: entry.seq,
        kind: entry.kind,
        role,
        text: None,
        tool_call_id: None,
        tool_kind: None,
        title: None,
        status: None,
        summary: None,
        input: None,
        output: None,
        detail: None,
        locations: Vec::new(),
        request_id: None,
        decision: None,
        options: Vec::new(),
        source: None,
        attachments: Vec::new(),
        ts: entry.ts,
    };

    match entry.kind {
        AcpTimelineMessageKind::User => {
            msg.text = entry
                .text
                .as_deref()
                .map(strip_injected_acp_prompt_context)
                .map(|t| redact_sensitive_string(&t, secret_plaintexts));
            msg.source = entry.source.clone();
            msg.attachments = entry.attachments.clone();
        }
        AcpTimelineMessageKind::Assistant | AcpTimelineMessageKind::Thought => {
            msg.text = entry
                .text
                .as_deref()
                .map(|t| redact_sensitive_string(t, secret_plaintexts));
        }
        AcpTimelineMessageKind::Tool => {
            let title_raw = entry.title.as_deref().unwrap_or("tool");
            let status_raw = entry.status.as_deref().unwrap_or("running");
            msg.tool_call_id = entry.tool_call_id.clone();
            msg.tool_kind = entry.tool_kind.clone();
            msg.title = Some(redact_sensitive_string(title_raw, secret_plaintexts));
            msg.status = Some(status_raw.to_string());
            msg.summary = Some(format_tool_single_line_summary(
                title_raw,
                status_raw,
                entry.tool_kind.as_deref(),
                entry.detail.as_deref(),
                secret_plaintexts,
            ));
            if include_tool_calls {
                msg.input = entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts));
                msg.output = entry
                    .raw_output
                    .as_ref()
                    .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts));
                msg.detail = entry
                    .detail
                    .as_deref()
                    .map(|d| redact_sensitive_string(d, secret_plaintexts));
                msg.locations = entry
                    .locations
                    .iter()
                    .map(|l| redact_sensitive_string(l, secret_plaintexts))
                    .collect();
            }
        }
        AcpTimelineMessageKind::Permission => {
            let clean_title = redact_sensitive_string(
                entry.title.as_deref().unwrap_or("Permission request"),
                secret_plaintexts,
            );
            let status_str = entry
                .status
                .clone()
                .unwrap_or_else(|| "pending".to_string());
            msg.tool_call_id = entry.tool_call_id.clone();
            msg.tool_kind = entry.tool_kind.clone();
            msg.summary = Some(match entry.decision {
                Some(decision) => {
                    let dec_str = serde_json::to_value(decision)
                        .ok()
                        .and_then(|v| v.as_str().map(ToString::to_string))
                        .unwrap_or_else(|| "resolved".into());
                    format!("[permission] {clean_title} ({dec_str})")
                }
                None => format!("[permission] {clean_title} (pending)"),
            });
            msg.title = Some(clean_title);
            msg.status = Some(status_str);
            if include_tool_calls {
                msg.input = entry
                    .raw_input
                    .as_ref()
                    .map(|val| sanitize_context_value(empty_schema, val, secret_plaintexts));
            }
            msg.request_id = entry.request_id.clone();
            msg.decision = entry.decision;
            if entry.decision.is_none() || include_tool_calls {
                msg.options = entry
                    .options
                    .iter()
                    .map(|opt| AcpPermissionOption {
                        option_id: opt.option_id.clone(),
                        name: redact_sensitive_string(&opt.name, secret_plaintexts),
                        kind: opt.kind.clone(),
                    })
                    .collect();
            }
        }
        AcpTimelineMessageKind::Error => {
            msg.summary = entry
                .error_summary
                .as_deref()
                .or(entry.text.as_deref())
                .map(|s| redact_sensitive_string(s, secret_plaintexts))
                .and_then(|s| summarize_acp_preview(&s, 200));
            msg.text = entry
                .text
                .as_deref()
                .map(|t| redact_sensitive_string(t, secret_plaintexts));
            msg.status = entry.status.clone();
            if include_tool_calls {
                msg.detail = entry
                    .detail
                    .as_deref()
                    .map(|d| redact_sensitive_string(d, secret_plaintexts));
            }
        }
    }
    msg
}
