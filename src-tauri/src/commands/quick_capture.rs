use crate::desktop;
use crate::state::AppContext;
use agent_workspace::default_acp_cwd;
use hub_contracts::ipc::{
    QuickCaptureAttachmentPreview, QuickCaptureClipboardSnapshot, QuickCaptureContextDto,
    QuickCaptureDispatchArgs, QuickCaptureDispatchOutcome, QuickCaptureSaveNoteArgs,
    QuickCaptureSaveNoteOutcome,
};
use tauri::{AppHandle, State};

#[tauri::command]
pub fn quick_capture_summon(app: AppHandle) {
    desktop::trigger_quick_capture(&app);
}

#[tauri::command]
pub fn quick_capture_hide(app: AppHandle, restore_focus: Option<bool>) {
    desktop::hide_quick_capture_window(&app, restore_focus.unwrap_or(true));
}

#[tauri::command]
pub fn quick_capture_get_context(
    ctx: State<'_, AppContext>,
) -> Result<QuickCaptureContextDto, String> {
    let fallback_cwd = default_acp_cwd();
    let pending_clipboard = desktop::take_pending_clipboard_snapshot(&ctx);
    ctx.services
        .quick_capture
        .get_context(&fallback_cwd, pending_clipboard)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn quick_capture_read_clipboard(
    ctx: State<'_, AppContext>,
) -> Result<QuickCaptureClipboardSnapshot, String> {
    let service = ctx.services.quick_capture.clone();
    tokio::task::spawn_blocking(move || desktop::read_clipboard_once(&service))
        .await
        .map_err(|e| format!("failed to read clipboard: {e}"))
}

#[tauri::command]
pub async fn quick_capture_capture_screenshot(
    app: AppHandle,
    ctx: State<'_, AppContext>,
) -> Result<Option<QuickCaptureAttachmentPreview>, String> {
    desktop::capture_region_screenshot(&app, &ctx.services.quick_capture).await
}

#[tauri::command]
pub async fn quick_capture_dispatch(
    ctx: State<'_, AppContext>,
    args: QuickCaptureDispatchArgs,
) -> Result<QuickCaptureDispatchOutcome, String> {
    let fallback_cwd = default_acp_cwd();
    ctx.services
        .quick_capture
        .dispatch_acp_task(args, Some(&fallback_cwd))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn quick_capture_save_note(
    ctx: State<'_, AppContext>,
    args: QuickCaptureSaveNoteArgs,
) -> Result<QuickCaptureSaveNoteOutcome, String> {
    ctx.services
        .quick_capture
        .save_canvas_note(args)
        .map_err(|e| e.to_string())
}
