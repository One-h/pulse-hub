use crate::desktop;
use crate::state::{
    remove_widget_from_disk, write_widget_to_disk, AcpArchiveSessionArgs, AcpConnectArgs,
    AcpCreateSessionArgs, AcpPickDirectoryArgs, AcpRecentCwdArgs, AcpRespondPermissionArgs,
    AcpRestoreSessionArgs, AcpSetPermissionModeArgs, AcpSetSessionModelArgs, AcpStatusDto,
    AcpSyncSessionTimelineArgs, AcpUpdateSessionConfigArgs, AcpUpdateSessionLayoutArgs,
    AdoptWidgetAiActionArgs, AppContext, DesktopStateDto, RuntimeInfo, StartWidgetAiActionArgs,
    StartWidgetAiActionResp, WidgetAiStreamEvent, WidgetBundleDto,
};
use core_bus::{
    normalize_engine_id, ActionExecutionResult, AgentTaskState, AiActionBackfillOutcome, EventBus,
};
use core_protocol::{
    compute_auto_layout_for_layouts, detect_available_agents, infer_acp_engine,
    resolve_agent_command_for_engine, run_acp_prompt_once, AcpAgentConfig, AcpEvent,
    AcpModelSetResult, AcpRunOutcome, AcpSendOutcome, AcpSessionSpec, AcpSessionTimelineSnapshot,
    AutoLayoutStrategy, DetectedAcpAgent,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use widget_pkg::{
    derive_default_acp_title, expand_tilde_path, render_ai_prompt_template, resolve_action_cwd,
    AcpPermissionMode, AcpRoutingHistoryEntry, AcpSessionCardRecord, AcpSessionStatus,
    AcpTimelineEntry, BusEvent, CanvasInfo, CanvasLayoutItem, DesktopSettings, EdgeDirection,
    HitlAskResult, HitlAskSubmission, HitlInboxSnapshot, NotificationHistoryEntry,
    NotificationRule, NotificationSettings, NotificationTriggerEvent, TopicSummary,
    WidgetConfigRecord, WidgetPackage, DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
    DEFAULT_CANVAS_ID, MAX_ACP_ROUTING_HISTORY, MAX_NOTIFICATION_HISTORY,
};

#[tauri::command]
pub fn get_runtime_info(ctx: State<'_, AppContext>) -> RuntimeInfo {
    ctx.runtime.clone()
}

#[tauri::command]
pub fn get_desktop_state(ctx: State<'_, AppContext>) -> DesktopStateDto {
    desktop::build_desktop_state(&ctx)
}

#[tauri::command]
pub fn update_desktop_settings(
    app: AppHandle,
    settings: DesktopSettings,
) -> Result<DesktopSettings, String> {
    desktop::persist_and_apply_settings(&app, settings)
}

#[tauri::command]
pub fn toggle_window_visibility(app: AppHandle) {
    desktop::toggle_main_window(&app);
}

#[tauri::command]
pub fn summon_edge(app: AppHandle, edge: Option<EdgeDirection>) {
    desktop::summon_edge_with_options(&app, edge, false);
}

#[tauri::command]
pub fn resize_edge_drawer(
    app: AppHandle,
    edge: EdgeDirection,
    size_px: Option<f64>,
    size_percent: Option<u8>,
    persist: Option<bool>,
) -> Result<desktop::EdgeDrawerResizeDto, String> {
    desktop::resize_active_edge_drawer(&app, edge, size_px, size_percent, persist.unwrap_or(false))
}

#[tauri::command]
pub fn list_canvases(ctx: State<'_, AppContext>) -> Result<Vec<CanvasInfo>, String> {
    ctx.bus.store().list_canvases().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    name: String,
    id: Option<String>,
) -> Result<CanvasInfo, String> {
    let canvas_id = id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("canvas-{}", &Uuid::new_v4().simple().to_string()[..8]));
    let created = ctx
        .bus
        .store()
        .create_canvas(&canvas_id, &name)
        .map_err(|e| e.to_string())?;
    desktop::refresh_tray_menu(&app);
    let _ = app.emit("canvas-list-changed", &created);
    ctx.bus.publish(
        "hub.canvas.updated",
        json!({ "canvas": created }),
        "ui:canvas.create",
    );
    Ok(created)
}

#[tauri::command]
pub fn rename_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    id: String,
    name: String,
) -> Result<bool, String> {
    let updated = ctx
        .bus
        .store()
        .rename_canvas(&id, &name)
        .map_err(|e| e.to_string())?;
    if updated {
        desktop::refresh_tray_menu(&app);
        let _ = app.emit("canvas-list-changed", &id);
        ctx.bus.publish(
            "hub.canvas.updated",
            json!({ "canvasId": id, "name": name }),
            "ui:canvas.rename",
        );
    }
    Ok(updated)
}

#[tauri::command]
pub async fn delete_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    id: String,
) -> Result<bool, String> {
    let canvas_acp_sessions = ctx
        .bus
        .store()
        .list_acp_sessions(Some(&id))
        .unwrap_or_default();
    let deleted = ctx
        .bus
        .store()
        .delete_canvas(&id)
        .map_err(|e| e.to_string())?;
    if deleted {
        for sess in canvas_acp_sessions {
            let _ = ctx.acp_pool.destroy_session(&sess.session_id).await;
        }
        let mut settings = desktop::load_or_default_settings(&ctx);
        let mut settings_dirty = false;
        if settings.active_canvas_id == id {
            settings.active_canvas_id = DEFAULT_CANVAS_ID.to_string();
            settings_dirty = true;
        }
        for dir in EdgeDirection::ALL {
            let slot = settings.edge_summon.slot_mut(dir);
            if slot.canvas_id == id {
                slot.canvas_id = DEFAULT_CANVAS_ID.to_string();
                settings_dirty = true;
            }
        }
        if settings_dirty {
            let _ = ctx
                .bus
                .store()
                .save_desktop_settings(&settings, EventBus::now_ms());
            let _ = app.emit("desktop-settings-changed", &settings);
        }
        desktop::refresh_tray_menu(&app);
        let _ = app.emit("canvas-list-changed", &id);
        ctx.bus.publish(
            "hub.canvas.updated",
            json!({ "canvasId": id, "deleted": true }),
            "ui:canvas.delete",
        );
    }
    Ok(deleted)
}

#[tauri::command]
pub fn switch_canvas(app: AppHandle, canvas_id: String) -> Result<DesktopSettings, String> {
    desktop::switch_active_canvas(&app, &canvas_id)
}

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
) -> Result<Vec<CanvasLayoutItem>, String> {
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
    let mut items =
        compute_auto_layout_for_layouts(&widgets, &existing_layouts, strat, columns, None);
    for item in &mut items {
        item.canvas_id = cid.to_string();
        ctx.bus
            .store()
            .upsert_layout(item)
            .map_err(|e| e.to_string())?;
    }
    ctx.bus.publish(
        "hub.layout.updated",
        json!({ "canvasId": cid, "strategy": strat.as_str(), "items": items }),
        "ui:auto_layout",
    );
    Ok(items)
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

#[tauri::command]
pub fn set_window_hidden(app: AppHandle, hidden: bool) {
    desktop::sync_window_hidden(&app, hidden, false);
}

#[tauri::command]
pub fn set_secret(ctx: State<'_, AppContext>, key: String, value: String) -> Result<(), String> {
    ctx.secrets
        .set_secret(&key, &value)
        .map_err(|e| e.to_string())?;
    let _ = ctx.bus.refresh_secret_dependent_sources();
    Ok(())
}

#[tauri::command]
pub fn delete_secret(ctx: State<'_, AppContext>, key: String) -> Result<bool, String> {
    let deleted = ctx.secrets.delete_secret(&key).map_err(|e| e.to_string())?;
    if deleted {
        let _ = ctx.bus.refresh_secret_dependent_sources();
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
pub fn delete_widget(
    ctx: State<'_, AppContext>,
    widget_id: String,
    confirmed: bool,
) -> Result<bool, String> {
    if !confirmed {
        return Err("widget deletion requires explicit confirmation".into());
    }
    ctx.bus.stop_widget_sources(&widget_id);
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

const DRAWER_SESSION_ID: &str = "acp-drawer";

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
    records.retain(|rec| rec.session_id != DRAWER_SESSION_ID);
    for rec in &mut records {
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
            rec.permission_mode = live.permission_mode;
            if live.remote_session_id.is_some() {
                rec.remote_session_id = live.remote_session_id;
            }
        }
    }
    Ok(records)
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
        .list_acp_sessions(Some(&canvas_id))
        .unwrap_or_default();
    let next_z = args
        .z_index
        .unwrap_or_else(|| existing.iter().map(|s| s.z_index).max().unwrap_or(0) + 1);
    let now = EventBus::now_ms();
    let perm_mode = args.permission_mode.unwrap_or_default();
    let initial_model = args.model_id.clone().filter(|s| !s.trim().is_empty());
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
        permission_mode: perm_mode,
        timeline: Vec::new(),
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
                engine,
                title,
                command: record.command.clone(),
                args: record.args.clone(),
                cwd,
                interactive_permissions: perm_mode != AcpPermissionMode::AutoSession,
                permission_mode: perm_mode,
                model_id: record.model_id.clone(),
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
    if args.w == 0 || args.h == 0 {
        return Err("ACP session card dimensions must be > 0".into());
    }
    let visible = args.visible.unwrap_or(true);
    let pinned = match args.pinned {
        Some(flag) => flag,
        None => ctx
            .bus
            .store()
            .get_acp_session(&args.session_id)
            .ok()
            .flatten()
            .is_some_and(|s| s.pinned),
    };
    let updated = ctx
        .bus
        .store()
        .update_acp_session_layout(
            &CanvasLayoutItem {
                canvas_id: args.canvas_id,
                widget_id: args.session_id.clone(),
                x: args.x,
                y: args.y,
                w: args.w,
                h: args.h,
                visible,
                z_index: args.z_index.unwrap_or(1),
                pinned,
            },
            EventBus::now_ms(),
        )
        .map_err(|e| e.to_string())?;
    if updated {
        if let Some(mut live_meta) = ctx.bus.acp_state().get_live_session(&args.session_id) {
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
    let existing = ctx
        .bus
        .store()
        .get_acp_session(&args.session_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("ACP session '{}' not found", args.session_id))?;

    let next_engine = args
        .engine
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|raw| normalize_engine_id(raw).unwrap_or(raw).to_string())
        .unwrap_or_else(|| existing.engine.clone());
    let next_cwd = args
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| existing.cwd.clone());
    if !Path::new(&next_cwd).is_dir() {
        return Err(format!("工作目录不存在或不可访问：{next_cwd}"));
    }
    let next_title = args
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| derive_default_acp_title(&next_engine, &next_cwd));

    let env_changed = next_engine != existing.engine || next_cwd != existing.cwd;
    if env_changed {
        let _ = ctx.acp_pool.disconnect_session(&args.session_id).await;
    }

    let (next_cmd, next_args) = if next_engine == existing.engine {
        (existing.command.clone(), existing.args.clone())
    } else {
        (None, Vec::new())
    };

    let mut updated = existing.clone();
    updated.title = next_title.clone();
    updated.engine = next_engine.clone();
    updated.cwd = next_cwd.clone();
    updated.command = next_cmd.clone();
    updated.args = next_args.clone();
    updated.updated_at = EventBus::now_ms();
    if env_changed {
        updated.status = AcpSessionStatus::Idle;
        updated.last_error = None;
    }

    ctx.bus
        .store()
        .upsert_acp_session(&updated)
        .map_err(|e| e.to_string())?;

    ctx.acp_pool
        .register_session_in_canvas(
            AcpSessionSpec {
                session_id: args.session_id.clone(),
                engine: next_engine,
                title: next_title,
                command: next_cmd,
                args: next_args,
                cwd: next_cwd,
                interactive_permissions: updated.permission_mode != AcpPermissionMode::AutoSession,
                permission_mode: updated.permission_mode,
                model_id: updated.model_id.clone(),
                available_models: updated.available_models.clone(),
                model_switch_supported: Some(updated.model_switch_supported),
                remote_session_id: updated.remote_session_id.clone(),
                timeline: updated.timeline.clone(),
                parent_session_id: updated.parent_session_id.clone(),
            },
            Some(&updated.canvas_id),
        )
        .await;

    Ok(updated)
}

#[tauri::command]
pub async fn acp_prompt_session(
    ctx: State<'_, AppContext>,
    session_id: String,
    text: String,
    display_text: Option<String>,
) -> Result<Value, String> {
    ctx.acp_pool
        .prompt_session_with_display(&session_id, &text, display_text.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_send_session_prompt(
    ctx: State<'_, AppContext>,
    session_id: String,
    text: String,
    display_text: Option<String>,
) -> Result<AcpSendOutcome, String> {
    ctx.acp_pool
        .send_prompt_with_display(&session_id, &text, display_text.as_deref(), None)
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
) -> Result<Option<AcpSendOutcome>, String> {
    ctx.acp_pool
        .run_queued_prompt(&session_id, index)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_get_session_snapshot(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<AcpSessionTimelineSnapshot, String> {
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
pub async fn acp_destroy_session(
    ctx: State<'_, AppContext>,
    session_id: String,
) -> Result<bool, String> {
    let _ = ctx.acp_pool.destroy_session(&session_id).await;
    ctx.bus
        .store()
        .delete_acp_session(&session_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_set_session_model(
    ctx: State<'_, AppContext>,
    args: AcpSetSessionModelArgs,
) -> Result<AcpModelSetResult, String> {
    ctx.acp_pool
        .set_session_model(&args.session_id, &args.model_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_set_session_permission_mode(
    ctx: State<'_, AppContext>,
    args: AcpSetPermissionModeArgs,
) -> Result<bool, String> {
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
    ctx.acp_pool
        .archive_session(&args.session_id, args.timeline)
        .await
        .map_err(|e| e.to_string())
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
        },
        None => AcpStatusDto {
            connected: false,
            command: None,
            session_id: None,
            mcp_url: ctx.runtime.mcp_url.clone(),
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

fn default_acp_cwd() -> String {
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
    let default_settings_cwd = desktop::load_or_default_settings(&ctx).default_cwd;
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

    let active_canvas_id = desktop::load_or_default_settings(&ctx).active_canvas_id;
    let _ = ctx.acp_pool.disconnect_session(&sid).await;
    let info = ctx
        .acp_pool
        .connect_session_in_canvas(
            AcpSessionSpec {
                session_id: sid.clone(),
                engine,
                title: "ACP Drawer".into(),
                command: Some(cmd),
                args: resolved_args,
                cwd,
                interactive_permissions: false,
                permission_mode: AcpPermissionMode::AutoSession,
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
        let active_canvas_id = desktop::load_or_default_settings(&ctx).active_canvas_id;
        ctx.acp_pool
            .set_session_canvas(sid, &active_canvas_id)
            .await;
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
                    | AcpEvent::StatusChanged { .. }
                    | AcpEvent::QueueUpdated { .. } => continue,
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

#[tauri::command]
pub fn list_bus_topics(ctx: State<'_, AppContext>) -> Vec<TopicSummary> {
    ctx.bus.list_topics()
}

#[tauri::command]
pub fn list_notification_rules(
    ctx: State<'_, AppContext>,
) -> Result<Vec<NotificationRule>, String> {
    ctx.bus
        .notifications()
        .list_rules()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_hitl_cards(ctx: State<'_, AppContext>) -> HitlInboxSnapshot {
    ctx.bus.hitl().snapshot()
}

#[tauri::command]
pub fn submit_hitl_response(
    ctx: State<'_, AppContext>,
    submission: HitlAskSubmission,
) -> Result<HitlAskResult, String> {
    ctx.bus
        .hitl()
        .submit_ask_response(submission)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_notification_rule(
    ctx: State<'_, AppContext>,
    rule: NotificationRule,
) -> Result<NotificationRule, String> {
    ctx.bus
        .notifications()
        .save_rule(&rule)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_notification_rule_enabled(
    ctx: State<'_, AppContext>,
    id: String,
    enabled: bool,
) -> Result<bool, String> {
    ctx.bus
        .notifications()
        .set_rule_enabled(&id, enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_notification_rule(ctx: State<'_, AppContext>, id: String) -> Result<bool, String> {
    ctx.bus
        .notifications()
        .delete_rule(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn test_fire_notification_rule(
    ctx: State<'_, AppContext>,
    id: Option<String>,
    rule: Option<NotificationRule>,
) -> Result<NotificationTriggerEvent, String> {
    let target = if let Some(rule_val) = rule {
        rule_val
    } else if let Some(rule_id) = id.as_deref() {
        ctx.bus
            .notifications()
            .get_rule(rule_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("notification rule '{rule_id}' not found"))?
    } else {
        return Err("id or rule is required".into());
    };
    let sample = ctx.bus.latest_matching_topic_sample(&target.topic);
    ctx.bus
        .notifications()
        .test_fire_rule(&target, sample)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_notification_settings(
    ctx: State<'_, AppContext>,
) -> Result<NotificationSettings, String> {
    ctx.bus
        .notifications()
        .get_settings()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_notification_settings(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    settings: NotificationSettings,
) -> Result<NotificationSettings, String> {
    let saved = ctx
        .bus
        .notifications()
        .update_settings(&settings)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("notification-settings-changed", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn list_notification_history(
    ctx: State<'_, AppContext>,
    limit: Option<usize>,
) -> Result<Vec<NotificationHistoryEntry>, String> {
    ctx.bus
        .notifications()
        .list_history(limit.unwrap_or(MAX_NOTIFICATION_HISTORY))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mark_notification_history_read(
    ctx: State<'_, AppContext>,
    id: Option<String>,
) -> Result<usize, String> {
    ctx.bus
        .notifications()
        .mark_history_read(id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_notification_history(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.bus
        .notifications()
        .clear_history()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_acp_routing_history(
    ctx: State<'_, AppContext>,
    limit: Option<usize>,
) -> Result<Vec<AcpRoutingHistoryEntry>, String> {
    ctx.bus
        .notifications()
        .list_acp_routing_history(limit.unwrap_or(MAX_ACP_ROUTING_HISTORY))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_acp_routing_history(ctx: State<'_, AppContext>) -> Result<usize, String> {
    ctx.bus
        .notifications()
        .clear_acp_routing_history()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn dismiss_hitl_present_card(
    ctx: State<'_, AppContext>,
    card_id: String,
) -> Result<bool, String> {
    ctx.bus
        .hitl()
        .dismiss_present(&card_id)
        .map_err(|e| e.to_string())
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
}
