use crate::desktop;
use crate::state::{
    remove_widget_from_disk, AcpArchiveSessionArgs, AcpConnectArgs, AcpCreateSessionArgs,
    AcpEnsureDrawerArgs, AcpListTimelinePageArgs, AcpPickAttachmentsArgs, AcpPickDirectoryArgs,
    AcpPrepareAttachmentPathsArgs, AcpProbeEngineCapabilitiesArgs, AcpReadAttachmentPreviewArgs,
    AcpRecentCwdArgs, AcpRespondPermissionArgs, AcpRestoreSessionArgs, AcpSaveInlineAttachmentArgs,
    AcpSetPermissionModeArgs, AcpSetSessionModelArgs, AcpSetSessionThoughtLevelArgs, AcpStatusDto,
    AcpSyncSessionTimelineArgs, AcpUpdateSessionConfigArgs, AcpUpdateSessionLayoutArgs, AppContext,
};
use core_bus::{normalize_engine_id, EventBus};
use core_protocol::{
    decode_base64, detect_available_agents, infer_acp_engine, prepare_attachment_from_local_path,
    read_managed_image_preview_data_url, remove_managed_session_attachments,
    resolve_agent_command_for_engine, save_managed_attachment_bytes, AcpDrawerEnsureParams,
    AcpEngineCapabilitiesProbe, AcpError, AcpModelSetResult, AcpObserverSessionStatusSnapshot,
    AcpSendOutcome, AcpSessionConfigPatch, AcpSessionSpec, AcpSessionTimelineSnapshot,
    DetectedAcpAgent, ACP_DRAWER_SESSION_ID,
};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use widget_pkg::{
    acp_permission_mode_is_interactive, derive_default_acp_title, expand_tilde_path,
    is_acp_observer_session_id, AcpPromptAttachment, AcpSessionCardRecord, AcpSessionStatus,
    AcpThoughtLevelSetResult, AcpTimelineEntry, AcpTimelinePage, CanvasLayoutItem,
    CascadeArtifactsPolicy, ACP_MAX_ATTACHMENTS_PER_PROMPT, ACP_MAX_FILE_ATTACHMENT_BYTES,
    DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
    DEFAULT_CANVAS_ID, MAX_ACP_TIMELINE_PAGE_LIMIT,
};

const DRAWER_SESSION_ID: &str = ACP_DRAWER_SESSION_ID;

async fn merge_record_with_live_state(ctx: &AppContext, rec: &mut AcpSessionCardRecord) {
    if let Some(live_meta) = ctx.bus.acp_state().get_live_session(&rec.session_id) {
        rec.status = live_meta.status;
        rec.last_error = live_meta.last_error;
        if live_meta.remote_session_id.is_some() {
            rec.remote_session_id = live_meta.remote_session_id;
        }
        if live_meta.model.is_some() {
            rec.model = live_meta.model.clone();
            if rec.model_id.is_none() {
                rec.model_id = live_meta.model;
            }
        }
        rec.permission_mode = live_meta.permission_mode;
        rec.auto_deliver_artifacts = live_meta.auto_deliver_artifacts;
        rec.observer_paused = live_meta.observer_paused;
        rec.archived = live_meta.archived;
        rec.updated_at = rec.updated_at.max(live_meta.updated_at);
    }
    if let Some(live) = ctx.acp_pool.session_status(&rec.session_id).await {
        rec.status = live.status;
        rec.last_error = live.last_error;
        if live.model_id.is_some() {
            rec.model = live.model_id.clone();
            rec.model_id = live.model_id;
        }
        if !live.available_models.is_empty() {
            rec.available_models = live.available_models;
        }
        if let Some(sup) = live.model_switch_supported {
            rec.model_switch_supported = sup;
        }
        if live.thought_level.is_some() {
            rec.thought_level = live.thought_level;
        }
        if !live.available_thought_levels.is_empty() {
            rec.available_thought_levels = live.available_thought_levels;
        }
        if let Some(sup) = live.thought_level_switch_supported {
            rec.thought_level_switch_supported = sup;
        }
        rec.permission_mode = live.permission_mode;
        rec.auto_deliver_artifacts = live.auto_deliver_artifacts;
        rec.observer_paused = live.observer_paused;
        if live.remote_session_id.is_some() {
            rec.remote_session_id = live.remote_session_id;
        }
        if live.prompt_capabilities.is_some() {
            rec.prompt_capabilities = live.prompt_capabilities;
        }
    }
}

async fn ensure_drawer_with_defaults(
    ctx: &AppContext,
    args: AcpDrawerEnsureParams,
) -> Result<AcpSessionCardRecord, String> {
    let settings = desktop::load_or_default_settings(ctx);
    let cwd = args
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(expand_tilde_path)
        .or_else(|| {
            settings
                .default_cwd
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde_path)
        })
        .unwrap_or_else(default_acp_cwd);
    let canvas_id = args
        .canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| settings.active_canvas_id.clone());
    let mut rec = ctx
        .acp_pool
        .ensure_drawer_session(AcpDrawerEnsureParams {
            canvas_id: Some(canvas_id),
            engine: args.engine,
            title: args.title,
            cwd: Some(cwd),
            permission_mode: args.permission_mode,
            model_id: args.model_id,
            system_prompt: args.system_prompt,
            auto_deliver_artifacts: args.auto_deliver_artifacts,
        })
        .await
        .map_err(|e| e.to_string())?;
    merge_record_with_live_state(ctx, &mut rec).await;
    Ok(rec)
}

#[tauri::command]
pub fn acp_detect_agents() -> Vec<DetectedAcpAgent> {
    detect_available_agents()
}

#[tauri::command]
pub fn acp_default_cwd() -> String {
    default_acp_cwd()
}

#[tauri::command]
pub async fn acp_list_sessions(
    ctx: State<'_, AppContext>,
    canvas_id: Option<String>,
) -> Result<Vec<AcpSessionCardRecord>, String> {
    let mut records = ctx
        .bus
        .store()
        .list_acp_sessions(canvas_id.as_deref())
        .map_err(|e| e.to_string())?;
    records.retain(|rec| {
        rec.session_id != DRAWER_SESSION_ID && !is_acp_observer_session_id(&rec.session_id)
    });
    for rec in &mut records {
        merge_record_with_live_state(&ctx, rec).await;
    }
    Ok(records)
}

#[tauri::command]
pub async fn acp_get_drawer_session(
    ctx: State<'_, AppContext>,
    args: Option<AcpEnsureDrawerArgs>,
) -> Result<AcpSessionCardRecord, String> {
    let opts = args.unwrap_or_default();
    ensure_drawer_with_defaults(
        &ctx,
        AcpDrawerEnsureParams {
            canvas_id: opts.canvas_id,
            engine: opts.engine,
            title: opts.title,
            cwd: opts.cwd,
            permission_mode: opts.permission_mode,
            model_id: opts.model_id,
            system_prompt: opts.system_prompt,
            auto_deliver_artifacts: opts.auto_deliver_artifacts,
        },
    )
    .await
}

#[tauri::command]
pub async fn acp_create_session(
    ctx: State<'_, AppContext>,
    args: AcpCreateSessionArgs,
) -> Result<AcpSessionCardRecord, String> {
    let cwd = args.cwd.trim().to_string();
    if cwd.is_empty() || !Path::new(&cwd).is_dir() {
        return Err(format!("工作目录不存在或不可访问：{cwd}"));
    }

    let engine = normalize_engine_id(&args.engine)
        .map(ToString::to_string)
        .unwrap_or_else(|| args.engine.trim().to_string());
    if engine.is_empty() {
        return Err("请选择有效的 ACP 引擎".to_string());
    }

    let canvas_id = args
        .canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID)
        .to_string();

    let session_id = args
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("acp-{}", &Uuid::new_v4().simple().to_string()[..8]));
    if session_id == DRAWER_SESSION_ID {
        return Err("acp-drawer is reserved for the built-in sidebar drawer".to_string());
    }

    let title = args
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| derive_default_acp_title(&engine, &cwd));

    let existing = ctx
        .bus
        .store()
        .list_acp_sessions_with_timeline_limit(Some(&canvas_id), 0)
        .unwrap_or_default();
    let next_z = args.z_index.unwrap_or_else(|| {
        existing
            .iter()
            .filter(|s| {
                s.session_id != DRAWER_SESSION_ID && !is_acp_observer_session_id(&s.session_id)
            })
            .map(|s| s.z_index)
            .max()
            .unwrap_or(0)
            + 1
    });
    let now = EventBus::now_ms();
    let settings = desktop::load_or_default_settings(&ctx);
    let perm_mode = args.permission_mode.unwrap_or_else(|| {
        settings
            .default_acp_permission_mode
            .to_acp_permission_mode()
    });
    let auto_deliver_artifacts = args
        .auto_deliver_artifacts
        .unwrap_or(settings.auto_deliver_canvas_artifacts);
    let initial_model = args
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let initial_thought_level = args
        .thought_level
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let system_prompt = args
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let record = AcpSessionCardRecord {
        session_id: session_id.clone(),
        canvas_id: canvas_id.clone(),
        title: title.clone(),
        engine: engine.clone(),
        command: args.command.clone().filter(|s| !s.trim().is_empty()),
        args: args.args.clone(),
        cwd: cwd.clone(),
        remote_session_id: None,
        model: initial_model.clone(),
        system_prompt: system_prompt.clone(),
        parent_session_id: None,
        archived: false,
        x: args.x.unwrap_or(60.0),
        y: args.y.unwrap_or(80.0),
        w: args.w.unwrap_or(DEFAULT_ACP_CARD_WIDTH).max(220),
        h: args.h.unwrap_or(DEFAULT_ACP_CARD_HEIGHT).max(140),
        visible: true,
        z_index: next_z,
        pinned: args.pinned.unwrap_or(false),
        status: AcpSessionStatus::Idle,
        last_error: None,
        model_id: initial_model,
        available_models: Vec::new(),
        model_switch_supported: true,
        thought_level: initial_thought_level,
        available_thought_levels: Vec::new(),
        thought_level_switch_supported: false,
        permission_mode: perm_mode,
        auto_deliver_artifacts,
        observer_paused: false,
        prompt_capabilities: None,
        timeline: Vec::new(),
        total_timeline_count: Some(0),
        has_more_history: Some(false),
        oldest_timeline_seq: None,
        archived_at: None,
        created_at: now,
        updated_at: now,
    };

    record.validate().map_err(|e| e.to_string())?;
    ctx.bus
        .store()
        .upsert_acp_session(&record)
        .map_err(|e| e.to_string())?;
    let _ = ctx.bus.store().record_acp_recent_cwd(&cwd, now);

    ctx.acp_pool
        .register_session_in_canvas(
            AcpSessionSpec {
                session_id,
                canvas_id: canvas_id.clone(),
                engine,
                title,
                command: record.command.clone(),
                args: record.args.clone(),
                cwd,
                system_prompt,
                interactive_permissions: acp_permission_mode_is_interactive(perm_mode),
                permission_mode: perm_mode,
                auto_deliver_artifacts,
                model_id: record.model_id.clone(),
                thought_level: record.thought_level.clone(),
                ..AcpSessionSpec::default()
            },
            Some(&canvas_id),
        )
        .await;

    Ok(record)
}

#[tauri::command]
pub fn acp_update_session_layout(
    ctx: State<'_, AppContext>,
    args: AcpUpdateSessionLayoutArgs,
) -> Result<bool, String> {
    if args.session_id == DRAWER_SESSION_ID {
        return Ok(false);
    }
    if !args.x.is_finite() || !args.y.is_finite() {
        return Err("ACP session card coordinates must be finite".into());
    }
    if args.w == 0 || args.h == 0 {
        return Err("ACP session card dimensions must be > 0".into());
    }
    let clean_canvas_id = args.canvas_id.trim();
    let existing = if clean_canvas_id.is_empty()
        || args.visible.is_none()
        || args.z_index.is_none()
        || args.pinned.is_none()
    {
        ctx.bus
            .store()
            .get_acp_session_with_timeline_limit(&args.session_id, 0)
            .ok()
            .flatten()
    } else {
        None
    };
    let resolved_canvas_id = if !clean_canvas_id.is_empty() {
        clean_canvas_id.to_string()
    } else {
        existing
            .as_ref()
            .map(|s| s.canvas_id.clone())
            .filter(|cid| !cid.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string())
    };
    let visible = args
        .visible
        .or_else(|| existing.as_ref().map(|s| s.visible))
        .unwrap_or(true);
    let z_index = args
        .z_index
        .or_else(|| existing.as_ref().map(|s| s.z_index))
        .unwrap_or(1);
    let pinned = args
        .pinned
        .or_else(|| existing.as_ref().map(|s| s.pinned))
        .unwrap_or(false);
    let updated = ctx
        .bus
        .store()
        .update_acp_session_layout(
            &CanvasLayoutItem {
                canvas_id: resolved_canvas_id.clone(),
                widget_id: args.session_id.clone(),
                x: args.x,
                y: args.y,
                w: args.w,
                h: args.h,
                visible,
                z_index,
                pinned,
            },
            EventBus::now_ms(),
        )
        .map_err(|e| e.to_string())?;
    if updated {
        if let Some(mut live_meta) = ctx.bus.acp_state().get_live_session(&args.session_id) {
            live_meta.canvas_id = resolved_canvas_id;
            live_meta.visible = visible;
            ctx.bus.acp_state().register_session(live_meta);
        }
    }
    Ok(updated)
}

#[tauri::command]
pub async fn acp_update_session_config(
    ctx: State<'_, AppContext>,
    args: AcpUpdateSessionConfigArgs,
) -> Result<AcpSessionCardRecord, String> {
    if args.session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    let patch = AcpSessionConfigPatch {
        title: args.title,
        engine: args.engine,
        command: args.command,
        args: args.args,
        cwd: args.cwd,
        system_prompt: args.system_prompt,
        clear_system_prompt: args.clear_system_prompt.unwrap_or(false),
        pinned: args.pinned,
        auto_deliver_artifacts: args.auto_deliver_artifacts,
        observer_paused: args.observer_paused,
    };
    ctx.acp_pool
        .update_session_config(&args.session_id, patch)
        .await
        .map_err(|err| match err {
            AcpError::InvalidCwd(cwd) => format!("工作目录不存在或不可访问：{cwd}"),
            other => other.to_string(),
        })
}

#[tauri::command]
pub async fn acp_prompt_session(
    ctx: State<'_, AppContext>,
    session_id: String,
    text: String,
    display_text: Option<String>,
    attachments: Option<Vec<AcpPromptAttachment>>,
) -> Result<Value, String> {
    if session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .prompt_session_with_attachments(
            &session_id,
            &text,
            display_text.as_deref(),
            attachments.unwrap_or_default(),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_send_session_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    text: String,
    display_text: Option<String>,
    attachments: Option<Vec<AcpPromptAttachment>>,
) -> Result<AcpSendOutcome, String> {
    if session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .send_prompt_with_attachments(
            &session_id,
            &text,
            display_text.as_deref(),
            attachments.unwrap_or_default(),
            None,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_remove_queued_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    index: usize,
) -> Result<bool, String> {
    ctx.acp_pool
        .remove_queued_prompt(&session_id, index)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_run_queued_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    index: usize,
    force: Option<bool>,
) -> Result<Option<AcpSendOutcome>, String> {
    ctx.acp_pool
        .run_queued_prompt_with_force(&session_id, index, force.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_get_session_snapshot(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<AcpSessionTimelineSnapshot, String> {
    if session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .get_session_timeline(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn acp_get_session_timeline(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<Vec<AcpTimelineEntry>, String> {
    ctx.bus
        .acp_state()
        .get_timeline(&session_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn acp_get_session_timeline_page(
    ctx: State<'_, AppContext>,
    args: AcpListTimelinePageArgs,
) -> Result<AcpTimelinePage, String> {
    let limit = args
        .limit
        .unwrap_or(DEFAULT_ACP_TIMELINE_WINDOW_LIMIT)
        .clamp(1, MAX_ACP_TIMELINE_PAGE_LIMIT);
    ctx.bus
        .acp_state()
        .get_timeline_page(&args.session_id, args.before_seq, limit)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_cancel_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    ctx.acp_pool
        .cancel_session(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_respond_permission(
    ctx: State<'_, AppContext>,
    args: AcpRespondPermissionArgs,
) -> Result<(), String> {
    ctx.acp_pool
        .respond_permission(&args.session_id, &args.request_id, args.decision)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_disconnect_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    ctx.acp_pool
        .disconnect_session(&session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_shutdown_all_hosts(ctx: State<'_, AppContext>) -> Result<usize, String> {
    Ok(ctx.acp_pool.shutdown_all_hosts().await)
}

#[tauri::command]
pub async fn acp_reset_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    if session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .reset_session(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    remove_managed_session_attachments(&ctx.acp_attachments_dir, &session_id);
    Ok(true)
}

#[tauri::command]
pub async fn acp_destroy_session(
    ctx: State<'_, AppContext>,
    session_id: String,
    cascade_artifacts: Option<CascadeArtifactsPolicy>,
) -> Result<bool, String> {
    let policy = cascade_artifacts.unwrap_or(CascadeArtifactsPolicy::Keep);
    let _ = ctx.acp_pool.destroy_session(&session_id).await;
    remove_managed_session_attachments(&ctx.acp_attachments_dir, &session_id);
    let deleted = ctx
        .bus
        .store()
        .delete_acp_session(&session_id)
        .map_err(|e| e.to_string())?;
    let _ = ctx
        .bus
        .cleanup_feedback_rules_for_target_session(&session_id, "ui:acp_destroy")
        .map_err(|e| e.to_string())?;
    let affected = ctx
        .bus
        .apply_session_artifact_cascade(&session_id, policy, "ui:acp_destroy")
        .map_err(|e| e.to_string())?;
    if policy == CascadeArtifactsPolicy::Delete {
        for wid in &affected.widget_ids {
            remove_widget_from_disk(&ctx.widgets_dir, wid);
        }
    }
    Ok(deleted)
}

#[tauri::command]
pub async fn acp_set_session_model(
    ctx: State<'_, AppContext>,
    args: AcpSetSessionModelArgs,
) -> Result<AcpModelSetResult, String> {
    if args.session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .set_session_model(&args.session_id, &args.model_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_set_session_thought_level(
    ctx: State<'_, AppContext>,
    args: AcpSetSessionThoughtLevelArgs,
) -> Result<AcpThoughtLevelSetResult, String> {
    if args.session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .set_session_thought_level(&args.session_id, &args.thought_level)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_set_session_permission_mode(
    ctx: State<'_, AppContext>,
    args: AcpSetPermissionModeArgs,
) -> Result<bool, String> {
    if args.session_id == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .set_session_permission_mode(&args.session_id, args.permission_mode)
        .await
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub async fn acp_sync_session_timeline(
    ctx: State<'_, AppContext>,
    args: AcpSyncSessionTimelineArgs,
) -> Result<bool, String> {
    ctx.acp_pool
        .sync_session_timeline(&args.session_id, args.timeline)
        .await
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub async fn acp_archive_session(
    ctx: State<'_, AppContext>,
    args: AcpArchiveSessionArgs,
) -> Result<Option<AcpSessionCardRecord>, String> {
    let policy = match args
        .cascade_artifacts
        .unwrap_or(CascadeArtifactsPolicy::Keep)
    {
        CascadeArtifactsPolicy::Delete => {
            return Err(
                "cascadeArtifacts 'delete' is not supported when archiving a session".into(),
            )
        }
        other => other,
    };
    let archived = ctx
        .acp_pool
        .archive_session(&args.session_id, args.timeline)
        .await
        .map_err(|e| e.to_string())?;
    if archived.is_some() {
        let _ = ctx
            .bus
            .disable_feedback_rules_for_target_session(&args.session_id, "ui:acp_archive")
            .map_err(|e| e.to_string())?;
        let _ = ctx
            .bus
            .apply_session_artifact_cascade(&args.session_id, policy, "ui:acp_archive")
            .map_err(|e| e.to_string())?;
    }
    Ok(archived)
}

#[tauri::command]
pub async fn acp_restore_session(
    ctx: State<'_, AppContext>,
    args: AcpRestoreSessionArgs,
) -> Result<Option<AcpSessionCardRecord>, String> {
    ctx.acp_pool
        .restore_session(&args.session_id, args.fallback_canvas_id.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn acp_list_recent_cwds(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.bus
        .store()
        .load_acp_recent_cwds()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn acp_remove_recent_cwd(
    ctx: State<'_, AppContext>,
    args: AcpRecentCwdArgs,
) -> Result<Vec<String>, String> {
    ctx.bus
        .store()
        .remove_acp_recent_cwd(&args.cwd, EventBus::now_ms())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_pick_directory(
    app: AppHandle,
    args: Option<AcpPickDirectoryArgs>,
) -> Result<Option<String>, String> {
    if app
        .try_state::<tauri_plugin_dialog::Dialog<tauri::Wry>>()
        .is_none()
    {
        return Err("system folder picker is unavailable".to_string());
    }
    let opts = args.unwrap_or_default();
    let mut builder = app.dialog().file();
    if let Some(title) = opts
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        builder = builder.set_title(title);
    }
    if let Some(raw_dir) = opts
        .default_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let expanded = expand_tilde_path(raw_dir);
        let p = PathBuf::from(&expanded);
        if p.is_dir() {
            builder = builder.set_directory(p);
        }
    } else {
        let fallback = PathBuf::from(default_acp_cwd());
        if fallback.is_dir() {
            builder = builder.set_directory(fallback);
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        builder = builder.set_parent(&window);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_folder(move |selected| {
        let resolved = selected
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(resolved);
    });
    rx.await
        .map_err(|_| "folder picker closed unexpectedly".to_string())
}

#[tauri::command]
pub async fn acp_pick_attachments(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    args: AcpPickAttachmentsArgs,
) -> Result<Vec<AcpPromptAttachment>, String> {
    if app
        .try_state::<tauri_plugin_dialog::Dialog<tauri::Wry>>()
        .is_none()
    {
        return Err("system file picker is unavailable".to_string());
    }
    let mut builder = app.dialog().file();
    if let Some(title) = args
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        builder = builder.set_title(title);
    }
    if let Some(raw_dir) = args
        .default_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let expanded = expand_tilde_path(raw_dir);
        let p = PathBuf::from(&expanded);
        if p.is_dir() {
            builder = builder.set_directory(p);
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        builder = builder.set_parent(&window);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_files(move |selected| {
        let resolved: Vec<PathBuf> = selected
            .unwrap_or_default()
            .into_iter()
            .filter_map(|fp| fp.into_path().ok())
            .collect();
        let _ = tx.send(resolved);
    });
    let paths = rx
        .await
        .map_err(|_| "file picker closed unexpectedly".to_string())?;
    if paths.len() > ACP_MAX_ATTACHMENTS_PER_PROMPT {
        return Err(format!(
            "too many attachments: {} exceeds maximum of {}",
            paths.len(),
            ACP_MAX_ATTACHMENTS_PER_PROMPT
        ));
    }
    let mut prepared = Vec::with_capacity(paths.len());
    for path in paths {
        let att =
            prepare_attachment_from_local_path(&ctx.acp_attachments_dir, &args.session_id, &path)
                .map_err(|e| e.to_string())?;
        prepared.push(att);
    }
    Ok(prepared)
}

#[tauri::command]
pub fn acp_prepare_attachment_paths(
    ctx: State<'_, AppContext>,
    args: AcpPrepareAttachmentPathsArgs,
) -> Result<Vec<AcpPromptAttachment>, String> {
    if args.paths.len() > ACP_MAX_ATTACHMENTS_PER_PROMPT {
        return Err(format!(
            "too many attachments: {} exceeds maximum of {}",
            args.paths.len(),
            ACP_MAX_ATTACHMENTS_PER_PROMPT
        ));
    }
    let mut prepared = Vec::with_capacity(args.paths.len());
    for raw in args.paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let att = prepare_attachment_from_local_path(
            &ctx.acp_attachments_dir,
            &args.session_id,
            Path::new(trimmed),
        )
        .map_err(|e| e.to_string())?;
        prepared.push(att);
    }
    Ok(prepared)
}

#[tauri::command]
pub fn acp_save_inline_attachment(
    ctx: State<'_, AppContext>,
    args: AcpSaveInlineAttachmentArgs,
) -> Result<AcpPromptAttachment, String> {
    // Reject absurdly oversized base64 strings before allocating decoded bytes.
    let max_b64_len = (ACP_MAX_FILE_ATTACHMENT_BYTES as usize)
        .saturating_mul(4)
        .div_ceil(3)
        .saturating_add(1024);
    if args.base64_data.len() > max_b64_len {
        return Err(format!(
            "attachment payload exceeds maximum size of {} bytes",
            ACP_MAX_FILE_ATTACHMENT_BYTES
        ));
    }
    let bytes = decode_base64(&args.base64_data).map_err(|e| e.to_string())?;
    save_managed_attachment_bytes(
        &ctx.acp_attachments_dir,
        &args.session_id,
        &args.name,
        &args.mime_type,
        &bytes,
        args.kind,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn acp_read_attachment_preview(
    ctx: State<'_, AppContext>,
    args: AcpReadAttachmentPreviewArgs,
) -> Result<String, String> {
    read_managed_image_preview_data_url(&ctx.acp_attachments_dir, Path::new(&args.path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_status(
    ctx: State<'_, AppContext>,
    session_id: Option<String>,
) -> Result<AcpStatusDto, String> {
    let sid = session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DRAWER_SESSION_ID);
    Ok(match ctx.acp_pool.session_status(sid).await {
        Some(info) => AcpStatusDto {
            connected: info.connected,
            command: Some(info.engine),
            session_id: Some(info.session_id),
            mcp_url: info.mcp_url,
            permission_mode: info.permission_mode,
        },
        None => AcpStatusDto {
            connected: false,
            command: None,
            session_id: None,
            mcp_url: ctx.runtime.mcp_url.clone(),
            permission_mode: desktop::load_or_default_settings(&ctx)
                .default_acp_permission_mode
                .to_acp_permission_mode(),
        },
    })
}

fn is_non_project_gui_cwd(dir: &Path, exe_dir: Option<&Path>) -> bool {
    if dir.parent().is_none() {
        return true;
    }
    if exe_dir.is_some_and(|exe| exe == dir) {
        return true;
    }
    let raw = dir.to_string_lossy();
    let trimmed = raw.trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .is_some_and(|n| n.eq_ignore_ascii_case("system32"))
}

fn resolve_acp_cwd(
    requested: Option<String>,
    current_dir: Option<PathBuf>,
    exe_dir: Option<PathBuf>,
    home_dir: Option<PathBuf>,
) -> String {
    if let Some(explicit) = requested.filter(|s| !s.trim().is_empty()) {
        return explicit;
    }
    if let Some(cwd) = current_dir.as_ref() {
        if !is_non_project_gui_cwd(cwd, exe_dir.as_deref()) {
            return cwd.to_string_lossy().to_string();
        }
    }
    home_dir
        .or(current_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .to_string_lossy()
        .to_string()
}

pub(super) fn default_acp_cwd() -> String {
    let current_dir = std::env::current_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let home_dir = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    resolve_acp_cwd(None, current_dir, exe_dir, home_dir)
}

#[tauri::command]
pub async fn acp_connect(
    ctx: State<'_, AppContext>,
    args: AcpConnectArgs,
) -> Result<AcpStatusDto, String> {
    let sid = args
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DRAWER_SESSION_ID)
        .to_string();

    let engine = infer_acp_engine(&args.command, &args.args)
        .unwrap_or("custom")
        .to_string();
    let settings = desktop::load_or_default_settings(&ctx);
    let default_settings_cwd = settings.default_cwd;
    let cwd = args
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(expand_tilde_path)
        .or_else(|| {
            default_settings_cwd
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde_path)
        })
        .unwrap_or_else(default_acp_cwd);
    let (cmd, resolved_args) =
        resolve_agent_command_for_engine(&engine, Some(&args.command), Some(&args.args))
            .map_err(|e| e.to_string())?;

    let active_canvas_id = settings.active_canvas_id;
    let perm_mode = args.permission_mode.unwrap_or_else(|| {
        settings
            .default_acp_permission_mode
            .to_acp_permission_mode()
    });
    if sid == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(
            &ctx,
            AcpDrawerEnsureParams {
                canvas_id: Some(active_canvas_id.clone()),
                engine: Some(engine.clone()),
                cwd: Some(cwd.clone()),
                permission_mode: Some(perm_mode),
                ..Default::default()
            },
        )
        .await?;
        let _ = ctx
            .acp_pool
            .update_session_config(
                &sid,
                AcpSessionConfigPatch {
                    title: None,
                    engine: Some(engine.clone()),
                    command: Some(cmd.clone()),
                    args: Some(resolved_args.clone()),
                    cwd: Some(cwd.clone()),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| e.to_string())?;
    } else {
        let _ = ctx.acp_pool.disconnect_session(&sid).await;
    }
    let info = ctx
        .acp_pool
        .connect_session_in_canvas(
            AcpSessionSpec {
                session_id: sid.clone(),
                canvas_id: active_canvas_id.clone(),
                engine,
                title: "ACP Drawer".into(),
                command: Some(cmd),
                args: resolved_args,
                cwd,
                interactive_permissions: acp_permission_mode_is_interactive(perm_mode),
                permission_mode: perm_mode,
                ..AcpSessionSpec::default()
            },
            Some(&active_canvas_id),
        )
        .await
        .map_err(|e| e.to_string())?;

    Ok(AcpStatusDto {
        connected: info.connected,
        command: Some(args.command),
        session_id: Some(info.session_id),
        mcp_url: info.mcp_url,
        permission_mode: info.permission_mode,
    })
}

#[tauri::command]
pub async fn acp_prompt(
    ctx: State<'_, AppContext>,
    text: String,
    session_id: Option<String>,
    display_text: Option<String>,
) -> Result<Value, String> {
    let sid = session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DRAWER_SESSION_ID);
    if sid == DRAWER_SESSION_ID {
        let _ = ensure_drawer_with_defaults(&ctx, AcpDrawerEnsureParams::default()).await?;
    }
    ctx.acp_pool
        .prompt_session_with_display(sid, &text, display_text.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_disconnect(
    ctx: State<'_, AppContext>,
    session_id: Option<String>,
) -> Result<(), String> {
    let sid = session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DRAWER_SESSION_ID);
    let _ = ctx.acp_pool.disconnect_session(sid).await;
    Ok(())
}

#[tauri::command]
pub fn acp_take_auto_resume_notice(
    ctx: State<'_, AppContext>,
) -> Option<core_protocol::AcpAutoResumeNotice> {
    ctx.acp_pool.take_auto_resume_notice()
}

#[tauri::command]
pub async fn acp_probe_engine_capabilities(
    ctx: State<'_, AppContext>,
    args: AcpProbeEngineCapabilitiesArgs,
) -> Result<AcpEngineCapabilitiesProbe, String> {
    ctx.acp_pool
        .probe_engine_capabilities(&args.engine, args.cwd.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn acp_get_observer_status(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Option<AcpObserverSessionStatusSnapshot> {
    ctx.acp_pool.get_observer_status_snapshot(&session_id)
}

#[cfg(test)]
mod tests {
    use super::resolve_acp_cwd;
    use std::path::PathBuf;

    #[test]
    fn acp_cwd_falls_back_to_home_for_packaged_gui_root_or_exe_dirs() {
        let home = Some(PathBuf::from("/Users/tester"));
        let exe_dir = Some(PathBuf::from("/Applications/Pulse Hub.app/Contents/MacOS"));

        assert_eq!(
            resolve_acp_cwd(
                Some("/tmp/project".into()),
                Some(PathBuf::from("/")),
                exe_dir.clone(),
                home.clone(),
            ),
            "/tmp/project"
        );
        assert_eq!(
            resolve_acp_cwd(
                None,
                Some(PathBuf::from("/")),
                exe_dir.clone(),
                home.clone()
            ),
            "/Users/tester"
        );
        assert_eq!(
            resolve_acp_cwd(None, exe_dir.clone(), exe_dir, home.clone()),
            "/Users/tester"
        );
        assert_eq!(
            resolve_acp_cwd(
                None,
                Some(PathBuf::from("C:\\Windows\\System32")),
                None,
                home.clone(),
            ),
            "/Users/tester"
        );
        assert_eq!(
            resolve_acp_cwd(
                None,
                Some(PathBuf::from("/Users/tester/workspace")),
                None,
                home
            ),
            "/Users/tester/workspace"
        );
    }

    #[test]
    fn acp_create_session_args_accepts_optional_model_and_thought_level() {
        let with_prefs: crate::state::AcpCreateSessionArgs =
            serde_json::from_value(serde_json::json!({
                "engine": "codex",
                "cwd": "/tmp/demo",
                "modelId": "gpt-5.4-mini",
                "thoughtLevel": "high"
            }))
            .expect("deserialize args with modelId and thoughtLevel");
        assert_eq!(with_prefs.model_id.as_deref(), Some("gpt-5.4-mini"));
        assert_eq!(with_prefs.thought_level.as_deref(), Some("high"));

        let legacy: crate::state::AcpCreateSessionArgs =
            serde_json::from_value(serde_json::json!({
                "engine": "claude",
                "cwd": "/tmp/demo"
            }))
            .expect("deserialize legacy args without thoughtLevel");
        assert_eq!(legacy.model_id, None);
        assert_eq!(legacy.thought_level, None);
    }
}
