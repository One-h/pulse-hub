use crate::state::{
    AcpArchiveSessionArgs, AcpConnectArgs, AcpCreateSessionArgs, AcpEnsureDrawerArgs,
    AcpListTimelinePageArgs, AcpPickAttachmentsArgs, AcpPickDirectoryArgs,
    AcpPrepareAttachmentPathsArgs, AcpProbeEngineCapabilitiesArgs, AcpReadAttachmentPreviewArgs,
    AcpRecentCwdArgs, AcpRespondPermissionArgs, AcpRestoreSessionArgs, AcpSaveInlineAttachmentArgs,
    AcpSetPermissionModeArgs, AcpSetSessionModelArgs, AcpSetSessionThoughtLevelArgs, AcpStatusDto,
    AcpSyncSessionTimelineArgs, AcpUpdateSessionConfigArgs, AcpUpdateSessionLayoutArgs, AppContext,
};
use agent_workspace::{
    decode_base64, detect_available_agents, prepare_attachment_from_local_path,
    read_managed_image_preview_data_url, save_managed_attachment_bytes, AcpArchiveSessionParams,
    AcpConnectSessionParams, AcpCreateSessionParams, AcpDeleteSessionParams, AcpDrawerEnsureParams,
    AcpEngineCapabilitiesProbe, AcpModelSetResult, AcpObserverSessionStatusSnapshot,
    AcpRestoreSessionParams, AcpSendOutcome, AcpSessionConfigPatch, AcpSessionError,
    AcpSessionTimelineSnapshot, AcpUpdateSessionLayoutParams, DetectedAcpAgent,
    ACP_DRAWER_SESSION_ID,
};
use core_bus::expand_tilde_path;
use hub_contracts::acp::{
    AcpPromptAttachment, AcpSessionCardRecord, AcpThoughtLevelSetResult, AcpTimelineEntry,
    AcpTimelinePage, ACP_MAX_ATTACHMENTS_PER_PROMPT, ACP_MAX_FILE_ATTACHMENT_BYTES,
    DEFAULT_ACP_TIMELINE_WINDOW_LIMIT, MAX_ACP_TIMELINE_PAGE_LIMIT,
};
use hub_contracts::artifact::CascadeArtifactsPolicy;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

fn map_acp_session_error(err: AcpSessionError) -> String {
    match err {
        AcpSessionError::InvalidCwd(cwd) => format!("工作目录不存在或不可访问：{cwd}"),
        AcpSessionError::EmptyEngine => "请选择有效的 ACP 引擎".to_string(),
        AcpSessionError::InvalidParams(msg) => msg,
        other => other.to_string(),
    }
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
    ctx.acp_service
        .list_canvas_cards(canvas_id.as_deref())
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_get_drawer_session(
    ctx: State<'_, AppContext>,
    args: Option<AcpEnsureDrawerArgs>,
) -> Result<AcpSessionCardRecord, String> {
    let opts = args.unwrap_or_default();
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .ensure_drawer(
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
            Some(&fallback_cwd),
        )
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_create_session(
    ctx: State<'_, AppContext>,
    args: AcpCreateSessionArgs,
) -> Result<AcpSessionCardRecord, String> {
    ctx.acp_service
        .create(AcpCreateSessionParams {
            session_id: args.session_id,
            canvas_id: args.canvas_id,
            title: args.title,
            engine: args.engine,
            command: args.command,
            args: args.args,
            cwd: args.cwd,
            system_prompt: args.system_prompt,
            model_id: args.model_id,
            thought_level: args.thought_level,
            permission_mode: args.permission_mode,
            auto_deliver_artifacts: args.auto_deliver_artifacts,
            x: args.x,
            y: args.y,
            w: args.w,
            h: args.h,
            z_index: args.z_index,
            pinned: args.pinned,
        })
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_update_session_layout(
    ctx: State<'_, AppContext>,
    args: AcpUpdateSessionLayoutArgs,
) -> Result<bool, String> {
    ctx.acp_service
        .update_layout(AcpUpdateSessionLayoutParams {
            session_id: args.session_id,
            canvas_id: args.canvas_id,
            x: args.x,
            y: args.y,
            w: args.w,
            h: args.h,
            visible: args.visible,
            z_index: args.z_index,
            pinned: args.pinned,
        })
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_update_session_config(
    ctx: State<'_, AppContext>,
    args: AcpUpdateSessionConfigArgs,
) -> Result<AcpSessionCardRecord, String> {
    let fallback_cwd = default_acp_cwd();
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
    ctx.acp_service
        .update_config(&args.session_id, patch, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_prompt_session(
    ctx: State<'_, AppContext>,
    session_id: String,
    text: String,
    display_text: Option<String>,
    attachments: Option<Vec<AcpPromptAttachment>>,
) -> Result<Value, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .prompt_with_attachments(
            &session_id,
            &text,
            display_text.as_deref(),
            attachments.unwrap_or_default(),
            Some(&fallback_cwd),
        )
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_send_session_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    text: String,
    display_text: Option<String>,
    attachments: Option<Vec<AcpPromptAttachment>>,
) -> Result<AcpSendOutcome, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .send_prompt_with_attachments(
            &session_id,
            &text,
            display_text.as_deref(),
            attachments.unwrap_or_default(),
            None,
            Some(&fallback_cwd),
        )
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_remove_queued_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    index: usize,
) -> Result<bool, String> {
    ctx.acp_service
        .remove_queued_prompt(&session_id, index)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_run_queued_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    index: usize,
    force: Option<bool>,
) -> Result<Option<AcpSendOutcome>, String> {
    ctx.acp_service
        .run_queued_prompt(&session_id, index, force.unwrap_or(false))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_get_session_snapshot(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<AcpSessionTimelineSnapshot, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .get_session_timeline(&session_id, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_get_session_timeline(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<Vec<AcpTimelineEntry>, String> {
    ctx.acp_service
        .get_timeline(&session_id)
        .map_err(map_acp_session_error)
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
    ctx.acp_service
        .get_timeline_page(&args.session_id, args.before_seq, limit)
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_cancel_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    ctx.acp_service
        .cancel(&session_id)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_respond_permission(
    ctx: State<'_, AppContext>,
    args: AcpRespondPermissionArgs,
) -> Result<(), String> {
    ctx.acp_service
        .respond_permission(&args.session_id, &args.request_id, args.decision)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_disconnect_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    ctx.acp_service
        .disconnect(&session_id)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_shutdown_all_hosts(ctx: State<'_, AppContext>) -> Result<usize, String> {
    Ok(ctx.acp_service.shutdown_all_hosts().await)
}

#[tauri::command]
pub async fn acp_reset_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .reset(&session_id, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)?;
    Ok(true)
}

#[tauri::command]
pub async fn acp_destroy_session(
    ctx: State<'_, AppContext>,
    session_id: String,
    cascade_artifacts: Option<CascadeArtifactsPolicy>,
) -> Result<bool, String> {
    let policy = cascade_artifacts.unwrap_or(CascadeArtifactsPolicy::Keep);
    let outcome = ctx
        .acp_service
        .delete(AcpDeleteSessionParams {
            session_id,
            confirmed: true,
            force: true,
            cascade_artifacts: policy,
            origin: "ui:acp_destroy".to_string(),
        })
        .await
        .map_err(map_acp_session_error)?;
    Ok(outcome.deleted)
}

#[tauri::command]
pub async fn acp_set_session_model(
    ctx: State<'_, AppContext>,
    args: AcpSetSessionModelArgs,
) -> Result<AcpModelSetResult, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .set_model(&args.session_id, &args.model_id, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_set_session_thought_level(
    ctx: State<'_, AppContext>,
    args: AcpSetSessionThoughtLevelArgs,
) -> Result<AcpThoughtLevelSetResult, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .set_thought_level(&args.session_id, &args.thought_level, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_set_session_permission_mode(
    ctx: State<'_, AppContext>,
    args: AcpSetPermissionModeArgs,
) -> Result<bool, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .set_permission_mode(&args.session_id, args.permission_mode, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)?;
    Ok(true)
}

#[tauri::command]
pub async fn acp_sync_session_timeline(
    ctx: State<'_, AppContext>,
    args: AcpSyncSessionTimelineArgs,
) -> Result<bool, String> {
    ctx.acp_service
        .sync_timeline(&args.session_id, args.timeline)
        .await
        .map_err(map_acp_session_error)?;
    Ok(true)
}

#[tauri::command]
pub async fn acp_archive_session(
    ctx: State<'_, AppContext>,
    args: AcpArchiveSessionArgs,
) -> Result<Option<AcpSessionCardRecord>, String> {
    let policy = args
        .cascade_artifacts
        .unwrap_or(CascadeArtifactsPolicy::Keep);
    let outcome = ctx
        .acp_service
        .archive(AcpArchiveSessionParams {
            session_id: args.session_id,
            timeline: args.timeline,
            cascade_artifacts: policy,
            force: true,
            origin: "ui:acp_archive".to_string(),
        })
        .await
        .map_err(map_acp_session_error)?;
    Ok(Some(outcome.record))
}

#[tauri::command]
pub async fn acp_restore_session(
    ctx: State<'_, AppContext>,
    args: AcpRestoreSessionArgs,
) -> Result<Option<AcpSessionCardRecord>, String> {
    ctx.acp_service
        .restore(AcpRestoreSessionParams {
            session_id: args.session_id,
            fallback_canvas_id: args.fallback_canvas_id,
        })
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_list_recent_cwds(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.acp_service
        .list_recent_cwds()
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_remove_recent_cwd(
    ctx: State<'_, AppContext>,
    args: AcpRecentCwdArgs,
) -> Result<Vec<String>, String> {
    ctx.acp_service
        .remove_recent_cwd(&args.cwd)
        .map_err(map_acp_session_error)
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
    let snap = ctx.acp_service.status(session_id.as_deref()).await;
    Ok(AcpStatusDto {
        connected: snap.connected,
        command: snap.command,
        session_id: snap.session_id,
        mcp_url: snap.mcp_url,
        permission_mode: snap.permission_mode,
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
    let snap = ctx
        .acp_service
        .connect(AcpConnectSessionParams {
            session_id: args.session_id,
            command: args.command,
            args: args.args,
            cwd: args.cwd,
            permission_mode: args.permission_mode,
            fallback_cwd: default_acp_cwd(),
        })
        .await
        .map_err(map_acp_session_error)?;
    Ok(AcpStatusDto {
        connected: snap.connected,
        command: snap.command,
        session_id: snap.session_id,
        mcp_url: snap.mcp_url,
        permission_mode: snap.permission_mode,
    })
}

#[tauri::command]
pub async fn acp_prompt(
    ctx: State<'_, AppContext>,
    text: String,
    session_id: Option<String>,
    display_text: Option<String>,
) -> Result<Value, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.acp_service
        .prompt_with_display(
            session_id.as_deref(),
            &text,
            display_text.as_deref(),
            Some(&fallback_cwd),
        )
        .await
        .map_err(map_acp_session_error)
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
        .unwrap_or(ACP_DRAWER_SESSION_ID);
    let _ = ctx.acp_service.disconnect(sid).await;
    Ok(())
}

#[tauri::command]
pub fn acp_take_auto_resume_notice(
    ctx: State<'_, AppContext>,
) -> Option<agent_workspace::AcpAutoResumeNotice> {
    ctx.acp_service.take_auto_resume_notice()
}

#[tauri::command]
pub async fn acp_probe_engine_capabilities(
    ctx: State<'_, AppContext>,
    args: AcpProbeEngineCapabilitiesArgs,
) -> Result<AcpEngineCapabilitiesProbe, String> {
    ctx.acp_service
        .probe_engine_capabilities(&args.engine, args.cwd.as_deref())
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_get_observer_status(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Option<AcpObserverSessionStatusSnapshot> {
    ctx.acp_service.get_observer_status_snapshot(&session_id)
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
