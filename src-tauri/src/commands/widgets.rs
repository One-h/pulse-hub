use super::acp::default_acp_cwd;
use crate::state::{
    AdoptWidgetAiActionArgs, AppContext, AutoLayoutCanvasResult, StartWidgetAiActionArgs,
    StartWidgetAiActionResp, WidgetBundleDto,
};
#[cfg(test)]
pub use agent_workspace::default_artifact_export_filename;
use agent_workspace::{decode_base64, AdoptWidgetAiActionInput, StartWidgetAiActionInput};
use core_bus::{ActionExecutionResult, AiActionBackfillOutcome};
use hub_app::{AutoLayoutInput, AutoLayoutStrategy, InstallOptions, Origin, Placement};
use hub_contracts::artifact::{AffectedArtifactsSummary, ArtifactFileExportResult};
use hub_contracts::bus::{BusEvent, WidgetConfigRecord};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use serde::Serialize;
use serde_json::Value;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use widget_pkg::{ArtifactSourceReloadResult, WidgetPackage};

#[tauri::command]
pub fn remove_widget_from_canvas(
    ctx: State<'_, AppContext>,
    canvas_id: String,
    widget_id: String,
) -> Result<bool, String> {
    ctx.canvas_service
        .remove_widget(&canvas_id, &widget_id, Origin::UiCanvasRemoveWidget)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_widgets_with_state(
    ctx: State<'_, AppContext>,
    canvas_id: Option<String>,
) -> Result<Vec<WidgetBundleDto>, String> {
    ctx.widget_service
        .list_with_state(canvas_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_widget_ai_readable(
    ctx: State<'_, AppContext>,
    widget_id: String,
    allow_ai_read: bool,
) -> Result<bool, String> {
    ctx.widget_service
        .set_ai_readable(&widget_id, allow_ai_read, Origin::UiContextSharing)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_widget_state(
    ctx: State<'_, AppContext>,
    widget_id: String,
    state: Value,
) -> Result<(), String> {
    ctx.widget_service
        .save_state(&widget_id, &state)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_widget_config(
    ctx: State<'_, AppContext>,
    widget_id: String,
    config: Value,
) -> Result<WidgetConfigRecord, String> {
    ctx.widget_service
        .save_config(&widget_id, config)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn execute_widget_action(
    ctx: State<'_, AppContext>,
    widget_id: String,
    action_id: String,
    confirmed: bool,
    payload: Option<Value>,
) -> Result<ActionExecutionResult, String> {
    ctx.widget_service
        .execute_action(&widget_id, &action_id, confirmed, payload)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_layout(ctx: State<'_, AppContext>, item: CanvasLayoutItem) -> Result<(), String> {
    ctx.canvas_service
        .save_layout(item)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn auto_layout_canvas(
    ctx: State<'_, AppContext>,
    strategy: String,
    columns: Option<usize>,
    canvas_id: Option<String>,
) -> Result<AutoLayoutCanvasResult, String> {
    let outcome = ctx
        .canvas_service
        .auto_layout(AutoLayoutInput {
            canvas_id,
            strategy: AutoLayoutStrategy::parse(Some(&strategy)),
            columns,
            gap: None,
            origin: Origin::UiAutoLayout,
        })
        .map_err(|e| e.to_string())?;
    Ok(AutoLayoutCanvasResult {
        widgets: outcome.widgets,
        acp_sessions: outcome.acp_sessions,
    })
}

#[tauri::command]
pub async fn install_widget_package(
    ctx: State<'_, AppContext>,
    package: WidgetPackage,
) -> Result<(), String> {
    ctx.widget_service
        .install(
            package,
            InstallOptions {
                placement: None,
                origin: Origin::UiInstall,
            },
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_widget_package(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<String, String> {
    let path = ctx
        .widget_service
        .export_package(&widget_id)
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

pub const MAX_EXPORTED_MEDIA_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORTED_MEDIA_FILENAME_LEN: usize = 128;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedMediaFileResult {
    pub path: String,
    pub filename: String,
    pub size_bytes: usize,
}

/// Strictly validate an exported media filename:
/// - Single safe path component (no `/`, `\`, `..`, drive prefix, leading `.`, or control chars)
/// - ASCII alphanumeric / `-` / `_` / `.` stem
/// - Extension strictly whitelisted to `.mp4` or `.webm`
pub fn validate_exported_media_filename(filename: &str) -> Result<String, String> {
    if filename.is_empty() || filename.len() > MAX_EXPORTED_MEDIA_FILENAME_LEN {
        return Err("exported media filename must be 1..=128 characters".to_string());
    }
    if filename.chars().any(char::is_control) {
        return Err("exported media filename must not contain control characters".to_string());
    }
    if filename != filename.trim() {
        return Err(
            "exported media filename must not have leading or trailing whitespace".to_string(),
        );
    }
    if filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || filename.contains(':')
        || filename.starts_with('.')
    {
        return Err("exported media filename contains disallowed path characters".to_string());
    }

    let path = Path::new(filename);
    let mut components = path.components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(name)), None) if name.to_str() == Some(filename) => {}
        _ => return Err("exported media filename must be a single path segment".to_string()),
    }

    let (stem, ext) = filename.rsplit_once('.').ok_or_else(|| {
        "exported media filename must include .mp4 or .webm extension".to_string()
    })?;
    if stem.is_empty() {
        return Err("exported media filename stem must not be empty".to_string());
    }
    if !stem
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        || !stem
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        return Err("exported media filename contains unsupported characters".to_string());
    }

    let ext_lower = ext.to_ascii_lowercase();
    if ext_lower != "mp4" && ext_lower != "webm" {
        return Err(format!(
            "unsupported exported media extension '.{ext}' (allowed: .mp4, .webm)"
        ));
    }

    Ok(format!("{stem}.{ext_lower}"))
}

/// Persist validated media bytes inside `export_dir/<filename>` with size and containment checks.
pub fn save_exported_media_bytes_to_dir(
    export_dir: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<ExportedMediaFileResult, String> {
    let safe_name = validate_exported_media_filename(filename)?;
    if bytes.is_empty() {
        return Err("exported media payload must not be empty".to_string());
    }
    if bytes.len() > MAX_EXPORTED_MEDIA_BYTES {
        return Err(format!(
            "exported media payload exceeds maximum size of {} bytes",
            MAX_EXPORTED_MEDIA_BYTES
        ));
    }

    std::fs::create_dir_all(export_dir).map_err(|e| e.to_string())?;
    let canonical_dir = std::fs::canonicalize(export_dir).map_err(|e| e.to_string())?;
    let target_path = canonical_dir.join(&safe_name);
    if target_path.parent() != Some(canonical_dir.as_path()) {
        return Err("resolved exported media path escapes exports directory".to_string());
    }

    std::fs::write(&target_path, bytes).map_err(|e| e.to_string())?;
    Ok(ExportedMediaFileResult {
        path: target_path.to_string_lossy().to_string(),
        filename: safe_name,
        size_bytes: bytes.len(),
    })
}

/// Verify that `raw_path` resolves to an existing `.mp4`/`.webm` file strictly inside `export_dir`.
pub fn resolve_exported_media_path_in_dir(
    export_dir: &Path,
    raw_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("exported media path must not be empty".to_string());
    }
    let canonical_dir = std::fs::canonicalize(export_dir).map_err(|e| e.to_string())?;
    let canonical_file = std::fs::canonicalize(trimmed).map_err(|e| e.to_string())?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err("target path is outside the Pulse Hub exports directory".to_string());
    }
    if !canonical_file.is_file() {
        return Err("target path is not a regular file".to_string());
    }
    let name = canonical_file
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "target path has invalid filename".to_string())?;
    validate_exported_media_filename(name)?;
    Ok(canonical_file)
}

#[tauri::command]
pub fn save_exported_media_file(
    ctx: State<'_, AppContext>,
    filename: String,
    base64_data: String,
) -> Result<ExportedMediaFileResult, String> {
    let safe_name = validate_exported_media_filename(&filename)?;
    let max_b64_len = MAX_EXPORTED_MEDIA_BYTES
        .saturating_mul(4)
        .div_ceil(3)
        .saturating_add(1024);
    if base64_data.len() > max_b64_len {
        return Err(format!(
            "exported media payload exceeds maximum size of {} bytes",
            MAX_EXPORTED_MEDIA_BYTES
        ));
    }
    let bytes = decode_base64(&base64_data).map_err(|e| e.to_string())?;
    save_exported_media_bytes_to_dir(&ctx.export_dir, &safe_name, &bytes)
}

#[tauri::command]
pub async fn reveal_exported_media_file(
    ctx: State<'_, AppContext>,
    path: String,
) -> Result<(), String> {
    let target = resolve_exported_media_path_in_dir(&ctx.export_dir, &path)?;
    tokio::task::spawn_blocking(move || crate::platform::reveal_file_in_file_manager(&target))
        .await
        .map_err(|e| format!("Failed to reveal exported media file: {e}"))?
}

#[tauri::command]
pub fn set_secret(ctx: State<'_, AppContext>, key: String, value: String) -> Result<(), String> {
    ctx.secret_service
        .set_secret(&key, &value)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_secret(ctx: State<'_, AppContext>, key: String) -> Result<bool, String> {
    ctx.secret_service
        .delete_secret(&key)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_secret_keys(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.secret_service.list_keys().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_recent_topic_events(ctx: State<'_, AppContext>, topics: Vec<String>) -> Vec<BusEvent> {
    ctx.widget_service.get_recent_topic_events(&topics)
}

#[tauri::command]
pub fn preview_widget_zip(bytes: Vec<u8>) -> Result<WidgetPackage, String> {
    WidgetPackage::import_zip_bytes(&bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn import_widget_zip(
    ctx: State<'_, AppContext>,
    bytes: Vec<u8>,
    canvas_id: Option<String>,
) -> Result<WidgetPackage, String> {
    let pkg = WidgetPackage::import_zip_bytes(&bytes).map_err(|e| e.to_string())?;
    let cid = canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID)
        .to_string();
    ctx.widget_service
        .install(
            pkg,
            InstallOptions {
                placement: Some(Placement::NextSlot { canvas_id: cid }),
                origin: Origin::UiImport,
            },
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_activate_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
    enable_feedback: Option<bool>,
) -> Result<WidgetPackage, String> {
    ctx.artifact_service
        .activate_live(&widget_id, enable_feedback.unwrap_or(true))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_set_artifact_feedback_enabled(
    ctx: State<'_, AppContext>,
    widget_id: String,
    enabled: bool,
) -> Result<Vec<hub_contracts::notifications::NotificationRule>, String> {
    ctx.artifact_service
        .set_feedback_enabled(&widget_id, enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_pause_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.artifact_service
        .pause_live(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_refresh_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<bool, String> {
    ctx.artifact_service
        .refresh_live(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_promote_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.artifact_service
        .promote(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_archive_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.artifact_service
        .archive(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_restore_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
    fallback_canvas_id: Option<String>,
) -> Result<WidgetBundleDto, String> {
    ctx.artifact_service
        .restore(&widget_id, fallback_canvas_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_list_archived_artifacts(
    ctx: State<'_, AppContext>,
) -> Result<Vec<WidgetBundleDto>, String> {
    ctx.artifact_service
        .list_archived()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reload_artifact_from_source(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<ArtifactSourceReloadResult, String> {
    ctx.artifact_service
        .reload_from_source(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn sync_artifact_sources(
    ctx: State<'_, AppContext>,
    widget_ids: Vec<String>,
) -> Result<Vec<ArtifactSourceReloadResult>, String> {
    ctx.artifact_service
        .sync_sources(&widget_ids)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reveal_artifact_source_file(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<(), String> {
    let target = ctx
        .artifact_service
        .resolve_source_file_for_reveal(&widget_id)
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || crate::platform::reveal_file_in_file_manager(&target))
        .await
        .map_err(|e| format!("Failed to reveal artifact source file: {e}"))?
}

#[tauri::command]
pub async fn export_artifact_file(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    widget_id: String,
    target_path: Option<String>,
) -> Result<ArtifactFileExportResult, String> {
    let prepared = ctx
        .artifact_service
        .prepare_export(&widget_id)
        .map_err(|e| e.to_string())?;

    let dest_path = if let Some(raw_target) = target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(raw_target);
        if !p.is_absolute() {
            return Err("targetPath must be an absolute path".to_string());
        }
        p
    } else if app
        .try_state::<tauri_plugin_dialog::Dialog<tauri::Wry>>()
        .is_some()
    {
        let mut builder = app
            .dialog()
            .file()
            .set_file_name(&prepared.filename)
            .add_filter(prepared.ext.to_ascii_uppercase(), &[prepared.ext]);
        if let Some(ref default_dir) = prepared.default_dir {
            builder = builder.set_directory(default_dir);
        } else if ctx.export_dir.is_dir() {
            builder = builder.set_directory(&ctx.export_dir);
        }
        if let Some(window) = app.get_webview_window("main") {
            builder = builder.set_parent(&window);
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        builder.save_file(move |selected| {
            let resolved = selected.and_then(|fp| fp.into_path().ok());
            let _ = tx.send(resolved);
        });
        match rx
            .await
            .map_err(|_| "save file dialog closed unexpectedly".to_string())?
        {
            Some(chosen) => chosen,
            None => {
                return Ok(ArtifactFileExportResult {
                    saved: false,
                    cancelled: true,
                    path: None,
                    filename: prepared.filename,
                    size_bytes: 0,
                });
            }
        }
    } else {
        std::fs::create_dir_all(&ctx.export_dir).map_err(|e| e.to_string())?;
        ctx.export_dir.join(&prepared.filename)
    };

    ctx.artifact_service
        .write_exported_file(&dest_path, &prepared.content, &prepared.filename)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_clear_archived_artifacts(
    ctx: State<'_, AppContext>,
    confirmed: bool,
) -> Result<AffectedArtifactsSummary, String> {
    ctx.artifact_service
        .clear_archived(confirmed)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_widget(
    ctx: State<'_, AppContext>,
    widget_id: String,
    confirmed: bool,
) -> Result<bool, String> {
    if !confirmed {
        return Err("widget deletion requires explicit confirmation".into());
    }
    ctx.widget_service
        .delete(&widget_id, Origin::UiDelete)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_widget_ai_action(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    args: StartWidgetAiActionArgs,
) -> Result<StartWidgetAiActionResp, String> {
    let app_for_emit = app.clone();
    ctx.widget_ai_action_service
        .start(
            StartWidgetAiActionInput {
                widget_id: args.widget_id,
                action_id: args.action_id,
                confirmed: args.confirmed,
                payload: args.payload,
                current_state: args.current_state,
                agent_command: args.agent_command,
                agent_args: args.agent_args,
                fallback_cwd: default_acp_cwd(),
            },
            move |evt| {
                let _ = app_for_emit.emit("widget-ai-event", evt);
            },
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cancel_widget_ai_action(
    ctx: State<'_, AppContext>,
    run_id: String,
) -> Result<bool, String> {
    Ok(ctx.widget_ai_action_service.cancel(&run_id).await)
}

#[tauri::command]
pub fn adopt_widget_ai_action(
    ctx: State<'_, AppContext>,
    args: AdoptWidgetAiActionArgs,
) -> Result<AiActionBackfillOutcome, String> {
    ctx.widget_ai_action_service
        .adopt(AdoptWidgetAiActionInput {
            widget_id: args.widget_id,
            action_id: args.action_id,
            cwd: args.cwd,
            text: args.text,
            structured: args.structured,
            current_state: args.current_state,
        })
        .map_err(|e| e.to_string())
}
