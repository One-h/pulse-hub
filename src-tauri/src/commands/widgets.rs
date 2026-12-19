use crate::state::AppContext;
#[cfg(test)]
pub use agent_workspace::default_artifact_export_filename;
use agent_workspace::{
    decode_base64, default_acp_cwd, AdoptWidgetAiActionInput, StartWidgetAiActionInput,
};
use hub_app::{
    AutoLayoutInput, AutoLayoutStrategy, InstallOptions, Origin, Placement,
    MAX_EXPORTED_MEDIA_BYTES,
};
use hub_contracts::artifact::{AffectedArtifactsSummary, ArtifactFileExportResult};
use hub_contracts::bus::{BusEvent, WidgetConfigRecord};
use hub_contracts::canvas::{CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::ipc::{
    ActionExecutionResult, AdoptWidgetAiActionArgs, AiActionBackfillOutcome,
    AutoLayoutCanvasResult, ExportedMediaFileResult, PlaceCardArgs, PlaceCardResult,
    StartWidgetAiActionArgs, StartWidgetAiActionOutcome,
};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use widget_pkg::{ArtifactSourceReloadResult, WidgetBundle, WidgetPackage};

#[tauri::command]
pub fn remove_widget_from_canvas(
    ctx: State<'_, AppContext>,
    canvas_id: String,
    widget_id: String,
) -> Result<bool, String> {
    ctx.services
        .canvas
        .remove_widget(&canvas_id, &widget_id, Origin::UiCanvasRemoveWidget)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_widgets_with_state(
    ctx: State<'_, AppContext>,
    canvas_id: Option<String>,
) -> Result<Vec<WidgetBundle>, String> {
    ctx.services
        .widget
        .list_with_state(canvas_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_widget_ai_readable(
    ctx: State<'_, AppContext>,
    widget_id: String,
    allow_ai_read: bool,
) -> Result<bool, String> {
    ctx.services
        .widget
        .set_ai_readable(&widget_id, allow_ai_read, Origin::UiContextSharing)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_widget_state(
    ctx: State<'_, AppContext>,
    widget_id: String,
    state: Value,
) -> Result<(), String> {
    ctx.services
        .widget
        .save_state(&widget_id, &state)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_widget_config(
    ctx: State<'_, AppContext>,
    widget_id: String,
    config: Value,
) -> Result<WidgetConfigRecord, String> {
    ctx.services
        .widget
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
    ctx.services
        .widget
        .execute_action(&widget_id, &action_id, confirmed, payload)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_layout(ctx: State<'_, AppContext>, item: CanvasLayoutItem) -> Result<(), String> {
    ctx.services
        .canvas
        .save_layout(item)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn place_card(
    ctx: State<'_, AppContext>,
    args: PlaceCardArgs,
) -> Result<PlaceCardResult, String> {
    let canvas_id = args.canvas_id.clone().unwrap_or_default();
    ctx.services
        .canvas
        .place_card(&canvas_id, args.into())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn auto_layout_canvas(
    ctx: State<'_, AppContext>,
    strategy: String,
    columns: Option<usize>,
    canvas_id: Option<String>,
    sync_zones: Option<bool>,
) -> Result<AutoLayoutCanvasResult, String> {
    let outcome = ctx
        .services
        .canvas
        .auto_layout(AutoLayoutInput {
            canvas_id,
            strategy: AutoLayoutStrategy::parse(Some(&strategy)),
            columns,
            gap: None,
            sync_zones: sync_zones.unwrap_or(false),
            origin: Origin::UiAutoLayout,
        })
        .map_err(|e| e.to_string())?;
    Ok(AutoLayoutCanvasResult {
        widgets: outcome.widgets,
        acp_sessions: outcome.acp_sessions,
        zones: outcome.zones,
    })
}

#[tauri::command]
pub async fn install_widget_package(
    ctx: State<'_, AppContext>,
    package: WidgetPackage,
) -> Result<(), String> {
    ctx.services
        .widget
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
        .services
        .widget
        .export_package(&widget_id)
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn save_exported_media_file(
    ctx: State<'_, AppContext>,
    filename: String,
    base64_data: String,
) -> Result<ExportedMediaFileResult, String> {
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
    ctx.services
        .widget
        .save_exported_media_bytes(&filename, &bytes)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reveal_exported_media_file(
    ctx: State<'_, AppContext>,
    path: String,
) -> Result<(), String> {
    let target = ctx
        .services
        .widget
        .resolve_exported_media_path(&path)
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || crate::platform::reveal_file_in_file_manager(&target))
        .await
        .map_err(|e| format!("Failed to reveal exported media file: {e}"))?
}

#[tauri::command]
pub fn set_secret(ctx: State<'_, AppContext>, key: String, value: String) -> Result<(), String> {
    ctx.services
        .secret
        .set_secret(&key, &value)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_secret(ctx: State<'_, AppContext>, key: String) -> Result<bool, String> {
    ctx.services
        .secret
        .delete_secret(&key)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_secret_keys(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.services.secret.list_keys().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_recent_topic_events(ctx: State<'_, AppContext>, topics: Vec<String>) -> Vec<BusEvent> {
    ctx.services.widget.get_recent_topic_events(&topics)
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
    ctx.services
        .widget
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
    ctx.services
        .artifact
        .activate_live(&widget_id, enable_feedback.unwrap_or(true))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_set_artifact_feedback_enabled(
    ctx: State<'_, AppContext>,
    widget_id: String,
    enabled: bool,
) -> Result<Vec<hub_contracts::notifications::NotificationRule>, String> {
    ctx.services
        .artifact
        .set_feedback_enabled(&widget_id, enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_pause_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.services
        .artifact
        .pause_live(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_refresh_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<bool, String> {
    ctx.services
        .artifact
        .refresh_live(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_promote_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.services
        .artifact
        .promote(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_archive_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.services
        .artifact
        .archive(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_restore_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
    fallback_canvas_id: Option<String>,
) -> Result<WidgetBundle, String> {
    ctx.services
        .artifact
        .restore(&widget_id, fallback_canvas_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_list_archived_artifacts(
    ctx: State<'_, AppContext>,
) -> Result<Vec<WidgetBundle>, String> {
    ctx.services
        .artifact
        .list_archived()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reload_artifact_from_source(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<ArtifactSourceReloadResult, String> {
    ctx.services
        .artifact
        .reload_from_source(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn sync_artifact_sources(
    ctx: State<'_, AppContext>,
    widget_ids: Vec<String>,
) -> Result<Vec<ArtifactSourceReloadResult>, String> {
    ctx.services
        .artifact
        .sync_sources(&widget_ids)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reveal_artifact_source_file(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<(), String> {
    let target = ctx
        .services
        .artifact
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
        .services
        .artifact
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
        ctx.export_dir.join(&prepared.filename)
    };

    ctx.services
        .artifact
        .write_exported_file(&dest_path, &prepared.content, &prepared.filename)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_clear_archived_artifacts(
    ctx: State<'_, AppContext>,
    confirmed: bool,
) -> Result<AffectedArtifactsSummary, String> {
    ctx.services
        .artifact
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
    ctx.services
        .widget
        .delete(&widget_id, Origin::UiDelete)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_widget_ai_action(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    args: StartWidgetAiActionArgs,
) -> Result<StartWidgetAiActionOutcome, String> {
    let app_for_emit = app.clone();
    ctx.services
        .widget_ai_action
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
    Ok(ctx.services.widget_ai_action.cancel(&run_id).await)
}

#[tauri::command]
pub fn adopt_widget_ai_action(
    ctx: State<'_, AppContext>,
    args: AdoptWidgetAiActionArgs,
) -> Result<AiActionBackfillOutcome, String> {
    ctx.services
        .widget_ai_action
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
