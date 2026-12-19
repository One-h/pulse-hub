use crate::platform;
use crate::state::AppContext;
use agent_workspace::{
    default_acp_cwd, detect_available_agents, AcpArchiveBatchParams, AcpArchiveSessionParams,
    AcpConnectSessionParams, AcpDeleteSessionParams, AcpRestoreSessionParams,
    AcpSessionConfigPatch, AcpSessionError, ACP_DRAWER_SESSION_ID,
};
use hub_contracts::acp::{
    AcpPromptAttachment, AcpSessionCardRecord, AcpThoughtLevelSetResult, AcpTimelineEntry,
    AcpTimelinePage, DEFAULT_ACP_TIMELINE_WINDOW_LIMIT, MAX_ACP_TIMELINE_PAGE_LIMIT,
};
use hub_contracts::artifact::CascadeArtifactsPolicy;
use hub_contracts::ipc::{
    AcpArchiveBatchArgs, AcpArchiveBatchResult, AcpArchiveSessionArgs, AcpAutoResumeNotice,
    AcpConnectArgs, AcpCreateSessionArgs, AcpEngineCapabilitiesProbe, AcpEnsureDrawerArgs,
    AcpListTimelinePageArgs, AcpModelSetResult, AcpObserverSessionStatusSnapshot,
    AcpPickAttachmentsArgs, AcpPickDirectoryArgs, AcpPrepareAttachmentPathsArgs,
    AcpProbeEngineCapabilitiesArgs, AcpReadAttachmentPreviewArgs, AcpRecentCwdArgs,
    AcpRespondPermissionArgs, AcpRestoreSessionArgs, AcpSaveInlineAttachmentArgs, AcpSendOutcome,
    AcpSessionTimelineSnapshot, AcpSetPermissionModeArgs, AcpSetSessionModelArgs,
    AcpSetSessionThoughtLevelArgs, AcpStatusDto, AcpSyncSessionTimelineArgs,
    AcpUpdateSessionConfigArgs, AcpUpdateSessionLayoutArgs, DetectedAcpAgent,
};
use serde_json::Value;
use std::path::Path;
use tauri::{AppHandle, State};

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
    ctx.services
        .acp_session
        .list_canvas_cards(canvas_id.as_deref())
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_get_drawer_session(
    ctx: State<'_, AppContext>,
    args: Option<AcpEnsureDrawerArgs>,
) -> Result<AcpSessionCardRecord, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.services
        .acp_session
        .ensure_drawer(args.unwrap_or_default().into(), Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_create_session(
    ctx: State<'_, AppContext>,
    args: AcpCreateSessionArgs,
) -> Result<AcpSessionCardRecord, String> {
    ctx.services
        .acp_session
        .create(args.into())
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_update_session_layout(
    ctx: State<'_, AppContext>,
    args: AcpUpdateSessionLayoutArgs,
) -> Result<bool, String> {
    ctx.services
        .acp_session
        .update_layout(args.into())
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_update_session_config(
    ctx: State<'_, AppContext>,
    args: AcpUpdateSessionConfigArgs,
) -> Result<AcpSessionCardRecord, String> {
    let fallback_cwd = default_acp_cwd();
    let (session_id, patch) = AcpSessionConfigPatch::from_update_args(args);
    ctx.services
        .acp_session
        .update_config(&session_id, patch, Some(&fallback_cwd))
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
        .get_session_timeline(&session_id, Some(&fallback_cwd))
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_get_session_timeline(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<Vec<AcpTimelineEntry>, String> {
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
        .get_timeline_page(&args.session_id, args.before_seq, limit)
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_cancel_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    ctx.services
        .acp_session
        .cancel(&session_id)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_respond_permission(
    ctx: State<'_, AppContext>,
    args: AcpRespondPermissionArgs,
) -> Result<(), String> {
    ctx.services
        .acp_session
        .respond_permission(&args.session_id, &args.request_id, args.decision)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_disconnect_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    ctx.services
        .acp_session
        .disconnect(&session_id)
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_shutdown_all_hosts(ctx: State<'_, AppContext>) -> Result<usize, String> {
    Ok(ctx.services.acp_session.shutdown_all_hosts().await)
}

#[tauri::command]
pub async fn acp_reset_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.services
        .acp_session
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
    let outcome = ctx
        .services
        .acp_session
        .delete(AcpDeleteSessionParams {
            session_id,
            confirmed: true,
            force: true,
            cascade_artifacts: cascade_artifacts.unwrap_or(CascadeArtifactsPolicy::Keep),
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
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
    ctx.services
        .acp_session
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
    let outcome = ctx
        .services
        .acp_session
        .archive(AcpArchiveSessionParams {
            session_id: args.session_id,
            timeline: args.timeline,
            cascade_artifacts: args
                .cascade_artifacts
                .unwrap_or(CascadeArtifactsPolicy::Keep),
            force: true,
            origin: "ui:acp_archive".to_string(),
        })
        .await
        .map_err(map_acp_session_error)?;
    Ok(Some(outcome.record))
}

#[tauri::command]
pub async fn acp_archive_sessions_batch(
    ctx: State<'_, AppContext>,
    args: AcpArchiveBatchArgs,
) -> Result<AcpArchiveBatchResult, String> {
    ctx.services
        .acp_session
        .archive_batch(AcpArchiveBatchParams {
            session_ids: args.session_ids,
            cascade_artifacts: args
                .cascade_artifacts
                .unwrap_or(CascadeArtifactsPolicy::Archive),
            origin: "ui:acp_archive_batch".to_string(),
        })
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_restore_session(
    ctx: State<'_, AppContext>,
    args: AcpRestoreSessionArgs,
) -> Result<Option<AcpSessionCardRecord>, String> {
    ctx.services
        .acp_session
        .restore(AcpRestoreSessionParams {
            session_id: args.session_id,
            fallback_canvas_id: args.fallback_canvas_id,
        })
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_list_recent_cwds(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.services
        .acp_session
        .list_recent_cwds()
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_remove_recent_cwd(
    ctx: State<'_, AppContext>,
    args: AcpRecentCwdArgs,
) -> Result<Vec<String>, String> {
    ctx.services
        .acp_session
        .remove_recent_cwd(&args.cwd)
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_pick_directory(
    app: AppHandle,
    args: Option<AcpPickDirectoryArgs>,
) -> Result<Option<String>, String> {
    let opts = args.unwrap_or_default();
    let fallback = default_acp_cwd();
    platform::pick_folder_dialog(
        &app,
        opts.title.as_deref(),
        opts.default_path.as_deref(),
        Some(Path::new(&fallback)),
    )
    .await
}

#[tauri::command]
pub async fn acp_pick_attachments(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    args: AcpPickAttachmentsArgs,
) -> Result<Vec<AcpPromptAttachment>, String> {
    let paths =
        platform::pick_files_dialog(&app, args.title.as_deref(), args.default_path.as_deref())
            .await?;
    ctx.services
        .acp_session
        .prepare_attachment_paths(&args.session_id, &paths)
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_prepare_attachment_paths(
    ctx: State<'_, AppContext>,
    args: AcpPrepareAttachmentPathsArgs,
) -> Result<Vec<AcpPromptAttachment>, String> {
    ctx.services
        .acp_session
        .prepare_attachment_path_strings(&args.session_id, &args.paths)
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_save_inline_attachment(
    ctx: State<'_, AppContext>,
    args: AcpSaveInlineAttachmentArgs,
) -> Result<AcpPromptAttachment, String> {
    ctx.services
        .acp_session
        .save_inline_attachment(
            &args.session_id,
            &args.name,
            &args.mime_type,
            &args.base64_data,
            args.kind,
        )
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_read_attachment_preview(
    ctx: State<'_, AppContext>,
    args: AcpReadAttachmentPreviewArgs,
) -> Result<String, String> {
    ctx.services
        .acp_session
        .read_attachment_preview(&args.path)
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub async fn acp_status(
    ctx: State<'_, AppContext>,
    session_id: Option<String>,
) -> Result<AcpStatusDto, String> {
    Ok(ctx
        .services
        .acp_session
        .status(session_id.as_deref())
        .await
        .into())
}

#[tauri::command]
pub async fn acp_connect(
    ctx: State<'_, AppContext>,
    args: AcpConnectArgs,
) -> Result<AcpStatusDto, String> {
    let snap = ctx
        .services
        .acp_session
        .connect(AcpConnectSessionParams::from_connect_args(
            args,
            default_acp_cwd(),
        ))
        .await
        .map_err(map_acp_session_error)?;
    Ok(snap.into())
}

#[tauri::command]
pub async fn acp_prompt(
    ctx: State<'_, AppContext>,
    text: String,
    session_id: Option<String>,
    display_text: Option<String>,
) -> Result<Value, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.services
        .acp_session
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
    let _ = ctx.services.acp_session.disconnect(sid).await;
    Ok(())
}

#[tauri::command]
pub fn acp_take_auto_resume_notice(ctx: State<'_, AppContext>) -> Option<AcpAutoResumeNotice> {
    ctx.services.acp_session.take_auto_resume_notice()
}

#[tauri::command]
pub async fn acp_probe_engine_capabilities(
    ctx: State<'_, AppContext>,
    args: AcpProbeEngineCapabilitiesArgs,
) -> Result<AcpEngineCapabilitiesProbe, String> {
    ctx.services
        .acp_session
        .probe_engine_capabilities(&args.engine, args.cwd.as_deref())
        .await
        .map_err(map_acp_session_error)
}

#[tauri::command]
pub fn acp_get_observer_status(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Option<AcpObserverSessionStatusSnapshot> {
    ctx.services
        .acp_session
        .get_observer_status_snapshot(&session_id)
}

#[cfg(test)]
mod tests {
    use agent_workspace::resolve_acp_cwd;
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
        let with_prefs: super::AcpCreateSessionArgs = serde_json::from_value(serde_json::json!({
            "engine": "codex",
            "cwd": "/tmp/demo",
            "modelId": "gpt-5.4-mini",
            "thoughtLevel": "high"
        }))
        .expect("deserialize args with modelId and thoughtLevel");
        assert_eq!(with_prefs.model_id.as_deref(), Some("gpt-5.4-mini"));
        assert_eq!(with_prefs.thought_level.as_deref(), Some("high"));

        let legacy: super::AcpCreateSessionArgs = serde_json::from_value(serde_json::json!({
            "engine": "claude",
            "cwd": "/tmp/demo"
        }))
        .expect("deserialize legacy args without thoughtLevel");
        assert_eq!(legacy.model_id, None);
        assert_eq!(legacy.thought_level, None);
    }
}
