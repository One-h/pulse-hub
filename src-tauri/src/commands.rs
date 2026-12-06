use crate::desktop;
use crate::state::{
    remove_widget_from_disk, write_widget_to_disk, AcpConnectArgs, AcpStatusDto, ActiveAcpSession,
    AdoptWidgetAiActionArgs, AppContext, DesktopStateDto, RuntimeInfo, StartWidgetAiActionArgs,
    StartWidgetAiActionResp, WidgetAiStreamEvent, WidgetBundleDto,
};
use core_bus::{
    normalize_engine_id, ActionExecutionResult, AgentTaskState, AiActionBackfillOutcome, EventBus,
};
use core_protocol::{
    compute_auto_layout, detect_available_agents, run_acp_prompt_once, AcpAgentConfig, AcpClient,
    AcpEvent, AcpRunOutcome, AutoLayoutStrategy, DetectedAcpAgent,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;
use widget_pkg::{
    expand_tilde_path, render_ai_prompt_template, resolve_action_cwd, BusEvent, CanvasInfo,
    CanvasLayoutItem, DesktopSettings, EdgeDirection, HitlAskResult, HitlAskSubmission,
    HitlInboxSnapshot, NotificationHistoryEntry, NotificationRule, NotificationSettings,
    NotificationTriggerEvent, TopicSummary, WidgetConfigRecord, WidgetPackage, DEFAULT_CANVAS_ID,
    MAX_NOTIFICATION_HISTORY,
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
pub fn delete_canvas(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    id: String,
) -> Result<bool, String> {
    let deleted = ctx
        .bus
        .store()
        .delete_canvas(&id)
        .map_err(|e| e.to_string())?;
    if deleted {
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
        out.push(WidgetBundleDto {
            package: pkg,
            state,
            layout,
            config,
        });
    }
    Ok(out)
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
    let widgets = if cid == DEFAULT_CANVAS_ID {
        all_widgets
    } else {
        let existing_layouts = ctx
            .bus
            .store()
            .list_layouts_for_canvas(cid)
            .map_err(|e| e.to_string())?;
        all_widgets
            .into_iter()
            .filter(|w| {
                existing_layouts
                    .iter()
                    .any(|l| l.widget_id == w.manifest.id && l.visible)
            })
            .collect()
    };
    let mut items = compute_auto_layout(&widgets, strat, columns, None);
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
            x: 60.0 + (idx % 3) as f64 * 360.0,
            y: 80.0 + (idx / 3) as f64 * 240.0,
            w: pkg.manifest.default_size.w,
            h: pkg.manifest.default_size.h,
            visible: true,
            z_index: next_z,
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

#[tauri::command]
pub fn acp_detect_agents() -> Vec<DetectedAcpAgent> {
    detect_available_agents()
}

#[tauri::command]
pub async fn acp_status(ctx: State<'_, AppContext>) -> Result<AcpStatusDto, String> {
    let guard = ctx.acp.lock().await;
    Ok(match guard.as_ref() {
        Some(sess) => AcpStatusDto {
            connected: true,
            command: Some(sess.command.clone()),
            session_id: Some(sess.session_id.clone()),
            mcp_url: ctx.runtime.mcp_url.clone(),
        },
        None => AcpStatusDto {
            connected: false,
            command: None,
            session_id: None,
            mcp_url: ctx.runtime.mcp_url.clone(),
        },
    })
}

fn infer_acp_engine(command: &str, args: &[String]) -> Option<&'static str> {
    let base = std::path::Path::new(command)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(command);
    if let Some(engine) = normalize_engine_id(base) {
        return Some(engine);
    }
    for arg in args {
        let lower = arg.to_ascii_lowercase();
        if lower.contains("claude") {
            return Some("claude");
        }
        if lower.contains("codex") {
            return Some("codex");
        }
        if lower.contains("opencode") {
            return Some("opencode");
        }
        if lower.contains("agy") || lower.contains("antigravity") {
            return Some("agy");
        }
    }
    None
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
    app: tauri::AppHandle,
    ctx: State<'_, AppContext>,
    args: AcpConnectArgs,
) -> Result<AcpStatusDto, String> {
    let mut guard = ctx.acp.lock().await;
    if let Some(prev) = guard.take() {
        let _ = prev.client.shutdown().await;
    }
    ctx.bus.clear_in_app_acp_sessions();

    let acp_engine = infer_acp_engine(&args.command, &args.args);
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
    let config = AcpAgentConfig {
        command: args.command.clone(),
        args: args.args,
        cwd: cwd.clone(),
    };

    let mut client = AcpClient::spawn(&config).await.map_err(|e| e.to_string())?;
    let mut evt_rx = client.subscribe();
    let app_clone = app.clone();
    let acp_bus = ctx.bus.clone();
    let acp_sid = std::sync::Arc::new(std::sync::OnceLock::<String>::new());
    let acp_sid_rx = acp_sid.clone();
    tokio::spawn(async move {
        while let Ok(evt) = evt_rx.recv().await {
            if let (Some(engine), Some(sid)) = (acp_engine, acp_sid_rx.get()) {
                match &evt {
                    AcpEvent::TextChunk { .. }
                    | AcpEvent::ThoughtChunk { .. }
                    | AcpEvent::ToolCall { .. } => {
                        acp_bus.update_in_app_acp_session(
                            engine,
                            sid,
                            AgentTaskState::Running,
                            Some("ACP Drawer"),
                        );
                    }
                    AcpEvent::TurnFinished { .. } => {
                        acp_bus.update_in_app_acp_session(
                            engine,
                            sid,
                            AgentTaskState::Waiting,
                            Some("ACP Drawer · Reply"),
                        );
                    }
                    AcpEvent::Error { .. } => {
                        acp_bus.update_in_app_acp_session(
                            engine,
                            sid,
                            AgentTaskState::Idle,
                            Some("ACP Drawer"),
                        );
                    }
                    AcpEvent::PermissionApproved { .. } => {}
                }
            }
            let _ = app_clone.emit("acp-event", evt);
        }
    });

    client.initialize().await.map_err(|e| e.to_string())?;
    let session_id = client
        .start_session(&cwd, &ctx.runtime.mcp_url, &ctx.runtime.token)
        .await
        .map_err(|e| e.to_string())?;
    let _ = acp_sid.set(session_id.clone());

    if let Some(engine) = acp_engine {
        ctx.bus.update_in_app_acp_session(
            engine,
            &session_id,
            AgentTaskState::Idle,
            Some("ACP Drawer"),
        );
    }

    *guard = Some(ActiveAcpSession {
        client,
        command: args.command.clone(),
        engine: acp_engine,
        session_id: session_id.clone(),
        last_active: Instant::now(),
    });

    Ok(AcpStatusDto {
        connected: true,
        command: Some(args.command),
        session_id: Some(session_id),
        mcp_url: ctx.runtime.mcp_url.clone(),
    })
}

#[tauri::command]
pub async fn acp_prompt(ctx: State<'_, AppContext>, text: String) -> Result<Value, String> {
    let mut guard = ctx.acp.lock().await;
    let sess = guard
        .as_mut()
        .ok_or_else(|| "ACP agent is not connected".to_string())?;
    sess.last_active = Instant::now();
    if let Some(engine) = sess.engine {
        ctx.bus.update_in_app_acp_session(
            engine,
            &sess.session_id,
            AgentTaskState::Running,
            Some("ACP Drawer"),
        );
    }
    sess.client.prompt(&text).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_disconnect(ctx: State<'_, AppContext>) -> Result<(), String> {
    let mut guard = ctx.acp.lock().await;
    if let Some(prev) = guard.take() {
        let _ = prev.client.shutdown().await;
    }
    ctx.bus.clear_in_app_acp_sessions();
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
                    AcpEvent::ToolCall { title, status } => {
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
                    AcpEvent::TurnFinished { .. } => continue,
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
