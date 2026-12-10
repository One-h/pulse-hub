use super::acp::default_acp_cwd;
use crate::desktop;
use crate::state::{
    remove_widget_from_disk, write_widget_to_disk, AdoptWidgetAiActionArgs, AppContext,
    AutoLayoutCanvasResult, StartWidgetAiActionArgs, StartWidgetAiActionResp, WidgetAiStreamEvent,
    WidgetBundleDto,
};
use core_bus::{
    extract_artifact_export_content, sanitize_managed_path_segment, ActionExecutionResult,
    AgentTaskState, AiActionBackfillOutcome, EventBus,
};
use core_protocol::{
    compute_auto_layout_for_canvas, compute_restore_artifact_layout, decode_base64,
    detect_available_agents, infer_acp_engine, run_acp_prompt_once, AcpAgentConfig, AcpEvent,
    AcpRunOutcome, AutoLayoutStrategy,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use widget_pkg::{
    render_ai_prompt_template, resolve_action_cwd, AffectedArtifactsSummary,
    ArtifactFileExportResult, ArtifactSourceReloadResult, BusEvent, CanvasLayoutItem,
    WidgetArtifactKind, WidgetConfigRecord, WidgetPackage, DEFAULT_CANVAS_ID,
};

#[tauri::command]
pub fn remove_widget_from_canvas(
    ctx: State<'_, AppContext>,
    canvas_id: String,
    widget_id: String,
) -> Result<bool, String> {
    let removed = ctx
        .bus
        .store()
        .remove_layout_from_canvas(&canvas_id, &widget_id)
        .map_err(|e| e.to_string())?;
    if removed {
        ctx.bus.publish(
            "hub.layout.updated",
            json!({ "canvasId": canvas_id, "widgetId": widget_id, "removed": true }),
            "ui:canvas.remove_widget",
        );
    }
    Ok(removed)
}

#[tauri::command]
pub fn list_widgets_with_state(
    ctx: State<'_, AppContext>,
    canvas_id: Option<String>,
) -> Result<Vec<WidgetBundleDto>, String> {
    let cid = canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID);
    let widgets = ctx.bus.store().list_widgets().map_err(|e| e.to_string())?;
    let layouts = ctx
        .bus
        .store()
        .list_layouts_for_canvas(cid)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(widgets.len());
    for pkg in widgets {
        let state = ctx
            .bus
            .store()
            .get_widget_state(&pkg.manifest.id)
            .map_err(|e| e.to_string())?;
        let layout = layouts
            .iter()
            .find(|l| l.widget_id == pkg.manifest.id)
            .cloned();
        let config = ctx
            .bus
            .store()
            .get_widget_config(&pkg.manifest.id)
            .map_err(|e| e.to_string())?;
        let allow_ai_read = ctx
            .bus
            .is_widget_ai_readable(&pkg)
            .map_err(|e| e.to_string())?;
        out.push(WidgetBundleDto {
            package: pkg,
            state,
            layout,
            config,
            allow_ai_read,
        });
    }
    Ok(out)
}

#[tauri::command]
pub fn set_widget_ai_readable(
    ctx: State<'_, AppContext>,
    widget_id: String,
    allow_ai_read: bool,
) -> Result<bool, String> {
    let updated = ctx
        .bus
        .set_widget_ai_readable(&widget_id, allow_ai_read)
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.widget.updated",
        json!({ "widgetId": widget_id, "allowAiRead": updated }),
        "ui:context_sharing",
    );
    Ok(updated)
}

#[tauri::command]
pub fn save_widget_state(
    ctx: State<'_, AppContext>,
    widget_id: String,
    state: Value,
) -> Result<(), String> {
    ctx.bus
        .store()
        .save_widget_state(&widget_id, &state, EventBus::now_ms())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_widget_config(
    ctx: State<'_, AppContext>,
    widget_id: String,
    config: Value,
) -> Result<WidgetConfigRecord, String> {
    ctx.bus
        .update_widget_config(&widget_id, config)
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
    ctx.bus
        .execute_widget_action_with_payload(&widget_id, &action_id, confirmed, payload)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_layout(ctx: State<'_, AppContext>, mut item: CanvasLayoutItem) -> Result<(), String> {
    if item.w == 0 || item.h == 0 {
        return Err("layout width and height must be > 0".into());
    }
    if item.canvas_id.trim().is_empty() {
        item.canvas_id = DEFAULT_CANVAS_ID.to_string();
    }
    ctx.bus
        .store()
        .upsert_layout(&item)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn auto_layout_canvas(
    ctx: State<'_, AppContext>,
    strategy: String,
    columns: Option<usize>,
    canvas_id: Option<String>,
) -> Result<AutoLayoutCanvasResult, String> {
    let cid = canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID);
    let strat = AutoLayoutStrategy::parse(Some(&strategy));
    let all_widgets = ctx.bus.store().list_widgets().map_err(|e| e.to_string())?;
    let existing_layouts = ctx
        .bus
        .store()
        .list_layouts_for_canvas(cid)
        .map_err(|e| e.to_string())?;
    let mut acp_sessions = ctx
        .bus
        .store()
        .list_acp_sessions(Some(cid))
        .map_err(|e| e.to_string())?;
    acp_sessions.retain(|s| {
        s.session_id != core_protocol::ACP_DRAWER_SESSION_ID
            && !widget_pkg::is_acp_observer_session_id(&s.session_id)
    });
    let widgets = if cid == DEFAULT_CANVAS_ID {
        all_widgets
    } else {
        all_widgets
            .into_iter()
            .filter(|w| {
                existing_layouts
                    .iter()
                    .any(|l| l.widget_id == w.manifest.id && l.visible)
            })
            .collect()
    };
    let mut outcome = compute_auto_layout_for_canvas(
        &widgets,
        &existing_layouts,
        &acp_sessions,
        strat,
        columns,
        None,
    );
    for item in &mut outcome.widgets {
        item.canvas_id = cid.to_string();
        ctx.bus
            .store()
            .upsert_layout(item)
            .map_err(|e| e.to_string())?;
    }
    let now_ms = EventBus::now_ms();
    for item in &mut outcome.acp_sessions {
        item.canvas_id = cid.to_string();
        ctx.bus
            .store()
            .update_acp_session_layout(item, now_ms)
            .map_err(|e| e.to_string())?;
    }
    ctx.bus.publish(
        "hub.layout.updated",
        json!({
            "canvasId": cid,
            "strategy": strat.as_str(),
            "items": outcome.widgets,
            "acpItems": outcome.acp_sessions,
        }),
        "ui:auto_layout",
    );
    if !outcome.acp_sessions.is_empty() {
        ctx.bus.publish(
            "hub.acp.updated",
            json!({
                "canvasId": cid,
                "action": "auto_layout",
                "items": outcome.acp_sessions,
            }),
            "ui:auto_layout",
        );
    }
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
    package.validate().map_err(|e| e.to_string())?;
    write_widget_to_disk(&ctx.widgets_dir, &package)?;
    ctx.bus
        .store()
        .upsert_widget(&package, EventBus::now_ms())
        .map_err(|e| e.to_string())?;
    ctx.bus
        .schedule_widget_sources(&package)
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.widget.updated",
        json!({ "widgetId": package.manifest.id }),
        "ui:install",
    );
    Ok(())
}

#[tauri::command]
pub fn export_widget_package(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<String, String> {
    let pkg = ctx
        .bus
        .store()
        .get_widget(&widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{widget_id}' not found"))?;
    let bytes = pkg.export_zip_bytes().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&ctx.export_dir).map_err(|e| e.to_string())?;
    let path = ctx.export_dir.join(format!("{widget_id}.pulsewidget"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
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
    ctx.secrets
        .set_secret(&key, &value)
        .map_err(|e| e.to_string())?;
    let _ = ctx.bus.refresh_secret_dependent_sources_for_key(Some(&key));
    Ok(())
}

#[tauri::command]
pub fn delete_secret(ctx: State<'_, AppContext>, key: String) -> Result<bool, String> {
    let deleted = ctx.secrets.delete_secret(&key).map_err(|e| e.to_string())?;
    if deleted {
        let _ = ctx.bus.refresh_secret_dependent_sources_for_key(Some(&key));
    }
    Ok(deleted)
}

#[tauri::command]
pub fn list_secret_keys(ctx: State<'_, AppContext>) -> Result<Vec<String>, String> {
    ctx.secrets.list_secret_keys().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_recent_topic_events(ctx: State<'_, AppContext>, topics: Vec<String>) -> Vec<BusEvent> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for topic in topics {
        if !seen.insert(topic.clone()) {
            continue;
        }
        if let Some(evt) = ctx.bus.inspect_topic(&topic, 1).into_iter().next() {
            out.push(evt);
        }
    }
    out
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
    write_widget_to_disk(&ctx.widgets_dir, &pkg)?;
    ctx.bus
        .store()
        .upsert_widget(&pkg, EventBus::now_ms())
        .map_err(|e| e.to_string())?;
    let cid = canvas_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_CANVAS_ID);
    let existing_layouts = ctx
        .bus
        .store()
        .list_layouts_for_canvas(cid)
        .map_err(|e| e.to_string())?;
    if !existing_layouts
        .iter()
        .any(|l| l.widget_id == pkg.manifest.id)
    {
        let idx = existing_layouts.len();
        let next_z = existing_layouts
            .iter()
            .map(|l| l.z_index)
            .max()
            .unwrap_or(0)
            + 1;
        let _ = ctx.bus.store().upsert_layout(&CanvasLayoutItem {
            canvas_id: cid.to_string(),
            widget_id: pkg.manifest.id.clone(),
            x: if pkg.manifest.default_pinned {
                20.0
            } else {
                60.0 + (idx % 3) as f64 * 360.0
            },
            y: if pkg.manifest.default_pinned {
                80.0
            } else {
                80.0 + (idx / 3) as f64 * 240.0
            },
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: next_z,
            pinned: pkg.manifest.default_pinned,
        });
    }
    ctx.bus
        .schedule_widget_sources(&pkg)
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.widget.updated",
        json!({ "widgetId": pkg.manifest.id }),
        "ui:import",
    );
    Ok(pkg)
}

#[tauri::command]
pub fn widget_activate_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
    enable_feedback: Option<bool>,
) -> Result<WidgetPackage, String> {
    ctx.bus
        .activate_artifact_live_with_options(&widget_id, enable_feedback.unwrap_or(true))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_set_artifact_feedback_enabled(
    ctx: State<'_, AppContext>,
    widget_id: String,
    enabled: bool,
) -> Result<Vec<widget_pkg::NotificationRule>, String> {
    ctx.bus
        .set_artifact_feedback_enabled(&widget_id, enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_pause_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.bus
        .pause_artifact_live(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_refresh_artifact_live(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<bool, String> {
    ctx.bus
        .refresh_artifact_live(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_promote_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    let pkg = ctx
        .bus
        .promote_artifact(&widget_id)
        .map_err(|e| e.to_string())?;
    write_widget_to_disk(&ctx.widgets_dir, &pkg)?;
    Ok(pkg)
}

#[tauri::command]
pub fn widget_archive_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<WidgetPackage, String> {
    ctx.bus
        .archive_artifact_widget(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn widget_restore_artifact(
    ctx: State<'_, AppContext>,
    widget_id: String,
    fallback_canvas_id: Option<String>,
) -> Result<WidgetBundleDto, String> {
    let pkg = ctx
        .bus
        .store()
        .get_widget(&widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{widget_id}' not found"))?;
    let next_layout =
        compute_restore_artifact_layout(ctx.bus.store(), &pkg, fallback_canvas_id.as_deref())
            .map_err(|e| e.to_string())?;
    let (restored_pkg, applied_layout) = ctx
        .bus
        .restore_artifact_widget_with_layout(&widget_id, next_layout)
        .map_err(|e| e.to_string())?;
    let state = ctx
        .bus
        .store()
        .get_widget_state(&widget_id)
        .map_err(|e| e.to_string())?;
    let config = ctx
        .bus
        .store()
        .get_widget_config(&widget_id)
        .map_err(|e| e.to_string())?;
    let allow_ai_read = ctx
        .bus
        .is_widget_ai_readable(&restored_pkg)
        .map_err(|e| e.to_string())?;
    Ok(WidgetBundleDto {
        package: restored_pkg,
        state,
        layout: Some(applied_layout),
        config,
        allow_ai_read,
    })
}

#[tauri::command]
pub fn widget_list_archived_artifacts(
    ctx: State<'_, AppContext>,
) -> Result<Vec<WidgetBundleDto>, String> {
    let archived = ctx
        .bus
        .store()
        .list_archived_artifacts()
        .map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(archived.len());
    for pkg in archived {
        let id = pkg.manifest.id.clone();
        let state = ctx
            .bus
            .store()
            .get_widget_state(&id)
            .map_err(|e| e.to_string())?;
        let layout = ctx
            .bus
            .store()
            .list_layouts_for_widget(&id)
            .map_err(|e| e.to_string())?
            .into_iter()
            .next();
        let config = ctx
            .bus
            .store()
            .get_widget_config(&id)
            .map_err(|e| e.to_string())?;
        let allow_ai_read = ctx
            .bus
            .is_widget_ai_readable(&pkg)
            .map_err(|e| e.to_string())?;
        out.push(WidgetBundleDto {
            package: pkg,
            state,
            layout,
            config,
            allow_ai_read,
        });
    }
    Ok(out)
}

pub fn remove_managed_artifact_file_if_owned(artifacts_dir: &Path, pkg: &WidgetPackage) {
    let Some(art) = pkg.manifest.artifact.as_ref() else {
        return;
    };
    if art.source_managed != Some(true) {
        return;
    }
    let Some(ref raw_path) = art.source_path else {
        return;
    };
    if let (Ok(canon_dir), Ok(canon_file)) = (
        std::fs::canonicalize(artifacts_dir),
        std::fs::canonicalize(raw_path),
    ) {
        if canon_file.starts_with(&canon_dir) && canon_file.is_file() {
            let _ = std::fs::remove_file(canon_file);
        }
    }
}

pub fn default_artifact_export_filename(pkg: &WidgetPackage, default_ext: &str) -> String {
    let artifact = pkg.manifest.artifact.as_ref();
    if let Some(raw_path) = artifact.and_then(|a| a.source_path.as_deref()) {
        if let Some(name) = Path::new(raw_path).file_name().and_then(|n| n.to_str()) {
            let trimmed = name.trim();
            if !trimmed.is_empty()
                && !trimmed.chars().any(char::is_control)
                && !trimmed.contains('/')
                && !trimmed.contains('\\')
            {
                let ext = Path::new(trimmed)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(str::to_ascii_lowercase)
                    .unwrap_or_default();
                let valid_ext = match artifact.map(|a| a.kind) {
                    Some(WidgetArtifactKind::Markdown) => {
                        matches!(ext.as_str(), "md" | "markdown" | "txt")
                    }
                    Some(WidgetArtifactKind::Html) => matches!(ext.as_str(), "html" | "htm"),
                    _ => false,
                };
                if valid_ext {
                    return trimmed.to_string();
                }
            }
        }
    }
    let slug = artifact
        .map(|a| sanitize_managed_path_segment(&a.artifact_id, "artifact"))
        .unwrap_or_else(|| sanitize_managed_path_segment(&pkg.manifest.id, "artifact"));
    format!("{slug}.{default_ext}")
}

#[tauri::command]
pub fn reload_artifact_from_source(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<ArtifactSourceReloadResult, String> {
    ctx.bus
        .reload_artifact_from_source(&widget_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn sync_artifact_sources(
    ctx: State<'_, AppContext>,
    widget_ids: Vec<String>,
) -> Result<Vec<ArtifactSourceReloadResult>, String> {
    ctx.bus
        .sync_artifact_sources(&widget_ids)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reveal_artifact_source_file(
    ctx: State<'_, AppContext>,
    widget_id: String,
) -> Result<(), String> {
    let pkg = ctx
        .bus
        .store()
        .get_widget(&widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{widget_id}' not found"))?;
    let source_path = pkg
        .manifest
        .artifact
        .and_then(|a| a.source_path)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "artifact does not have a bound local file".to_string())?;
    let target = PathBuf::from(&source_path);
    if !target.is_absolute() {
        return Err("artifact sourcePath must be an absolute path".to_string());
    }
    let meta = std::fs::metadata(&target)
        .map_err(|_| format!("source file does not exist: {source_path}"))?;
    if !meta.is_file() {
        return Err(format!("source path is not a regular file: {source_path}"));
    }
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
    let pkg = ctx
        .bus
        .store()
        .get_widget(&widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{widget_id}' not found"))?;
    let state = ctx
        .bus
        .store()
        .get_widget_state(&widget_id)
        .map_err(|e| e.to_string())?;
    let (content, ext) = extract_artifact_export_content(&pkg, state.as_ref().map(|s| &s.state))
        .map_err(|e| e.to_string())?;
    let filename = default_artifact_export_filename(&pkg, ext);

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
            .set_file_name(&filename)
            .add_filter(ext.to_ascii_uppercase(), &[ext]);
        if let Some(default_dir) = pkg
            .manifest
            .artifact
            .as_ref()
            .and_then(|a| a.source_path.as_deref())
            .and_then(|p| Path::new(p).parent())
            .filter(|d| d.is_dir())
        {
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
                    filename,
                    size_bytes: 0,
                });
            }
        }
    } else {
        std::fs::create_dir_all(&ctx.export_dir).map_err(|e| e.to_string())?;
        ctx.export_dir.join(&filename)
    };

    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&dest_path, content.as_bytes()).map_err(|e| e.to_string())?;
    let resolved_name = dest_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(ToString::to_string)
        .unwrap_or(filename);
    Ok(ArtifactFileExportResult {
        saved: true,
        cancelled: false,
        path: Some(dest_path.to_string_lossy().to_string()),
        filename: resolved_name,
        size_bytes: content.len(),
    })
}

#[tauri::command]
pub fn widget_clear_archived_artifacts(
    ctx: State<'_, AppContext>,
    confirmed: bool,
) -> Result<AffectedArtifactsSummary, String> {
    if !confirmed {
        return Err("clearing archived artifacts requires explicit confirmation".into());
    }
    let archived_pkgs = ctx
        .bus
        .store()
        .list_archived_artifacts()
        .map_err(|e| e.to_string())?;
    let summary = ctx
        .bus
        .clear_archived_artifacts()
        .map_err(|e| e.to_string())?;
    for pkg in &archived_pkgs {
        if summary.widget_ids.contains(&pkg.manifest.id) {
            remove_managed_artifact_file_if_owned(&ctx.artifacts_dir, pkg);
        }
    }
    for wid in &summary.widget_ids {
        remove_widget_from_disk(&ctx.widgets_dir, wid);
    }
    Ok(summary)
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
    ctx.bus.stop_widget_sources(&widget_id);
    let _ = ctx
        .bus
        .cleanup_widget_feedback_rules(&widget_id, "ui:delete")
        .map_err(|e| e.to_string())?;
    if let Ok(Some(existing)) = ctx.bus.store().get_widget(&widget_id) {
        remove_managed_artifact_file_if_owned(&ctx.artifacts_dir, &existing);
    }
    remove_widget_from_disk(&ctx.widgets_dir, &widget_id);
    let deleted = ctx
        .bus
        .store()
        .delete_widget(&widget_id)
        .map_err(|e| e.to_string())?;
    ctx.bus.publish(
        "hub.widget.deleted",
        json!({ "widgetId": widget_id }),
        "ui:delete",
    );
    Ok(deleted)
}

#[tauri::command]
pub async fn start_widget_ai_action(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    args: StartWidgetAiActionArgs,
) -> Result<StartWidgetAiActionResp, String> {
    let pkg = ctx
        .bus
        .store()
        .get_widget(&args.widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{}' not found", args.widget_id))?;

    let action = pkg
        .manifest
        .actions
        .iter()
        .find(|a| a.id == args.action_id)
        .cloned()
        .ok_or_else(|| {
            format!(
                "action '{}' not found on widget '{}'",
                args.action_id, args.widget_id
            )
        })?;

    if action.effective_kind() != "ai_prompt" {
        return Err(format!(
            "action '{}' has type '{}', expected 'ai_prompt'",
            action.id,
            action.effective_kind()
        ));
    }

    if action.requires_confirm && !args.confirmed {
        return Err(format!(
            "confirmation required before executing action '{}'",
            action.id
        ));
    }

    let tpl = action
        .prompt_template
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("ai_prompt action '{}' missing promptTemplate", action.id))?;

    let effective_config = ctx
        .bus
        .load_effective_config(&pkg)
        .map_err(|e| e.to_string())?;
    let desktop_settings = desktop::load_or_default_settings(&ctx);
    let fallback_cwd = default_acp_cwd();

    let cwd = resolve_action_cwd(
        &action,
        &pkg.manifest.config_schema,
        &effective_config,
        desktop_settings.default_cwd.as_deref(),
        &fallback_cwd,
    )
    .map_err(|e| e.to_string())?;

    if !Path::new(&cwd).is_dir() {
        return Err(format!("工作目录不存在：{cwd}"));
    }

    let state_val = match args.current_state {
        Some(val) if val.is_object() => val,
        _ => ctx
            .bus
            .store()
            .get_widget_state(&args.widget_id)
            .map_err(|e| e.to_string())?
            .map(|rec| rec.state)
            .unwrap_or_else(|| json!({})),
    };

    let rendered_prompt = render_ai_prompt_template(
        tpl,
        &pkg.manifest,
        &state_val,
        &pkg.manifest.config_schema,
        &effective_config,
        &cwd,
        args.payload.as_ref(),
    )
    .map_err(|e| e.to_string())?;

    let (agent_cmd, agent_args) = if let Some(cmd) = args
        .agent_command
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        (cmd.to_string(), args.agent_args.clone())
    } else if let Some(installed) = detect_available_agents().into_iter().find(|a| a.installed) {
        (installed.command, installed.args)
    } else {
        return Err("未检测到可用的本地 ACP Agent，请在「设置 → Agent (ACP)」中配置命令".into());
    };

    let acp_engine = infer_acp_engine(&agent_cmd, &agent_args);
    let run_id = format!("ai-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
    ctx.ai_action_runs
        .lock()
        .await
        .insert(run_id.clone(), cancel_tx);

    let resp = StartWidgetAiActionResp {
        run_id: run_id.clone(),
        widget_id: args.widget_id.clone(),
        action_id: action.id.clone(),
        label: action.label.clone(),
        cwd: cwd.clone(),
    };

    let bus = ctx.bus.clone();
    let runs_map = ctx.ai_action_runs.clone();
    let mcp_url = ctx.runtime.mcp_url.clone();
    let mcp_token = ctx.runtime.token.clone();
    let widget_id = args.widget_id;
    let action_label = action.label.clone();
    let action_id = action.id.clone();
    let result_topic = action.result_topic.clone();
    let result_target = action.result_target.clone();
    let app_for_task = app.clone();

    tokio::spawn(async move {
        let emit_event = |evt: WidgetAiStreamEvent| {
            let _ = app_for_task.emit("widget-ai-event", evt);
        };
        let make_base = |kind: &str| WidgetAiStreamEvent {
            run_id: run_id.clone(),
            widget_id: widget_id.clone(),
            action_id: action_id.clone(),
            label: action_label.clone(),
            cwd: cwd.clone(),
            kind: kind.to_string(),
            text: None,
            title: None,
            status: None,
            structured: None,
            stop_reason: None,
            result_topic: result_topic.clone(),
            result_target: result_target.clone(),
            backfilled_state: None,
            published_event: None,
            message: None,
        };

        emit_event(make_base("started"));

        let session_key = format!("card-action:{run_id}");
        if let Some(engine) = acp_engine {
            bus.update_in_app_acp_session(
                engine,
                &session_key,
                AgentTaskState::Running,
                Some(&action_label),
            );
        }

        let (acp_tx, mut acp_rx) = tokio::sync::mpsc::unbounded_channel::<AcpEvent>();
        let app_for_stream = app_for_task.clone();
        let stream_run_id = run_id.clone();
        let stream_widget_id = widget_id.clone();
        let stream_action_id = action_id.clone();
        let stream_label = action_label.clone();
        let stream_cwd = cwd.clone();
        let forwarder = tokio::spawn(async move {
            while let Some(evt) = acp_rx.recv().await {
                let mut payload = WidgetAiStreamEvent {
                    run_id: stream_run_id.clone(),
                    widget_id: stream_widget_id.clone(),
                    action_id: stream_action_id.clone(),
                    label: stream_label.clone(),
                    cwd: stream_cwd.clone(),
                    kind: String::new(),
                    text: None,
                    title: None,
                    status: None,
                    structured: None,
                    stop_reason: None,
                    result_topic: None,
                    result_target: None,
                    backfilled_state: None,
                    published_event: None,
                    message: None,
                };
                match evt {
                    AcpEvent::TextChunk { text } => {
                        payload.kind = "textChunk".into();
                        payload.text = Some(text);
                    }
                    AcpEvent::ThoughtChunk { text } => {
                        payload.kind = "thoughtChunk".into();
                        payload.text = Some(text);
                    }
                    AcpEvent::ToolCall { title, status, .. } => {
                        payload.kind = "toolCall".into();
                        payload.title = Some(title);
                        payload.status = Some(status);
                    }
                    AcpEvent::PermissionApproved { title } => {
                        payload.kind = "permissionApproved".into();
                        payload.title = Some(title);
                    }
                    AcpEvent::Error { message } => {
                        payload.kind = "error".into();
                        payload.message = Some(message);
                    }
                    AcpEvent::UserPrompt { .. }
                    | AcpEvent::TurnFinished { .. }
                    | AcpEvent::PermissionRequest { .. }
                    | AcpEvent::PermissionResolved { .. }
                    | AcpEvent::SessionMetaUpdated { .. }
                    | AcpEvent::ModelUpdated { .. }
                    | AcpEvent::TitleUpdated { .. }
                    | AcpEvent::StatusChanged { .. }
                    | AcpEvent::QueueUpdated { .. }
                    | AcpEvent::ObserverStatusChanged { .. } => continue,
                }
                let _ = app_for_stream.emit("widget-ai-event", payload);
            }
        });

        let acp_cfg = AcpAgentConfig {
            command: agent_cmd,
            args: agent_args,
            cwd: cwd.clone(),
        };
        let run_res = run_acp_prompt_once(
            &acp_cfg,
            &mcp_url,
            &mcp_token,
            &rendered_prompt,
            cancel_rx,
            acp_tx,
        )
        .await;

        let _ = forwarder.await;
        runs_map.lock().await.remove(&run_id);
        if let Some(engine) = acp_engine {
            bus.update_in_app_acp_session(engine, &session_key, AgentTaskState::Done, None);
        }

        match run_res {
            Ok(AcpRunOutcome::Cancelled) => {
                emit_event(make_base("cancelled"));
            }
            Ok(AcpRunOutcome::Completed(output)) => {
                match bus.apply_widget_ai_action_result(
                    &widget_id,
                    &action,
                    &cwd,
                    &output.text,
                    output.structured.as_ref(),
                    Some(state_val),
                    false,
                    false,
                ) {
                    Ok(backfill) => {
                        let mut done = make_base("completed");
                        done.text = Some(output.text);
                        done.structured = output.structured;
                        done.stop_reason = Some(output.stop_reason);
                        done.backfilled_state = backfill.backfilled_state;
                        done.published_event = backfill.published_event;
                        emit_event(done);
                    }
                    Err(err) => {
                        let mut fail = make_base("error");
                        fail.message = Some(err.to_string());
                        emit_event(fail);
                    }
                }
            }
            Err(err) => {
                let mut fail = make_base("error");
                fail.message = Some(err.to_string());
                emit_event(fail);
            }
        }
    });

    Ok(resp)
}

#[tauri::command]
pub async fn cancel_widget_ai_action(
    ctx: State<'_, AppContext>,
    run_id: String,
) -> Result<bool, String> {
    let tx = ctx.ai_action_runs.lock().await.remove(&run_id);
    if let Some(sender) = tx {
        let _ = sender.send(());
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn adopt_widget_ai_action(
    ctx: State<'_, AppContext>,
    args: AdoptWidgetAiActionArgs,
) -> Result<AiActionBackfillOutcome, String> {
    let pkg = ctx
        .bus
        .store()
        .get_widget(&args.widget_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("widget '{}' not found", args.widget_id))?;

    let action = pkg
        .manifest
        .actions
        .iter()
        .find(|a| a.id == args.action_id)
        .cloned()
        .ok_or_else(|| {
            format!(
                "action '{}' not found on widget '{}'",
                args.action_id, args.widget_id
            )
        })?;

    ctx.bus
        .apply_widget_ai_action_result(
            &args.widget_id,
            &action,
            &args.cwd,
            &args.text,
            args.structured.as_ref(),
            args.current_state,
            true,
            true,
        )
        .map_err(|e| e.to_string())
}
