mod edge_summon;
mod hotkeys;
mod locale;
mod quick_capture;
#[cfg(test)]
mod quick_capture_tests;
#[cfg(test)]
mod tests;
mod window_state;

pub use locale::detect_system_locale;

#[cfg(not(target_os = "macos"))]
pub use edge_summon::handle_window_geometry_drift;
#[allow(unused_imports)]
pub use edge_summon::{
    emit_edge_mode_changed, resize_active_edge_drawer, summon_edge_with_options,
    trigger_edge_summon,
};
#[allow(unused_imports)]
pub use hotkeys::{
    set_hotkey_recording_mode, sync_global_shortcut, transition_hotkey_recording_mode,
};
#[allow(unused_imports)]
pub use quick_capture::{
    capture_region_screenshot, close_quick_capture_window_for_quit, compute_quick_capture_position,
    handle_quick_capture_focus_change, hide_quick_capture_window, read_clipboard_once,
    should_auto_hide_quick_capture_on_blur, take_pending_clipboard_snapshot, trigger_quick_capture,
};
#[allow(unused_imports)]
pub use window_state::{
    apply_window_settings, build_desktop_state, decide_toggle_action, handle_window_focus_change,
    hide_main_window, load_or_default_settings, persist_and_apply_settings, quit_application,
    should_clear_hidden_on_focus, show_main_window, switch_active_canvas, sync_window_hidden,
    toggle_main_window, WindowToggleAction,
};

use crate::os_notifications::OsNotificationEvalContext;
use crate::state::AppContext;
use agent_workspace::HitlEvent;
use core_bus::{EventBus, NotificationRuleEngine};
use hub_contracts::ipc::{AcpEvent, AcpSessionEvent};
use hub_contracts::notifications::NotificationTriggerEvent;
use std::sync::atomic::Ordering;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tracing::warn;

pub const TRAY_ID: &str = "pulse-hub-tray";
const MENU_TOGGLE_WINDOW: &str = "tray:toggle-window";
const MENU_QUICK_CAPTURE: &str = "tray:quick-capture";
const MENU_ALWAYS_ON_TOP: &str = "tray:always-on-top";
const MENU_FRAMELESS_GLASS: &str = "tray:frameless-glass";
const MENU_OPEN_SETTINGS: &str = "tray:open-settings";
const MENU_CHECK_UPDATES: &str = "tray:check-updates";
const MENU_QUIT: &str = "tray:quit";
const MENU_CANVAS_PREFIX: &str = "tray:canvas:";

pub fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let resolved_locale = settings.locale.resolve_with(detect_system_locale);
    let is_zh = resolved_locale.is_zh();
    let is_hidden = ctx.bus.is_window_hidden();
    let canvases = ctx.services.canvas.list().unwrap_or_default();

    let toggle_label = match (is_zh, is_hidden) {
        (true, true) => "显示主窗口",
        (true, false) => "隐藏主窗口",
        (false, true) => "Show Main Window",
        (false, false) => "Hide Main Window",
    };
    let toggle_item = MenuItemBuilder::with_id(MENU_TOGGLE_WINDOW, toggle_label).build(app)?;
    let quick_capture_item = MenuItemBuilder::with_id(
        MENU_QUICK_CAPTURE,
        if is_zh {
            "极速捕获…"
        } else {
            "Quick Capture…"
        },
    )
    .build(app)?;

    let mut canvas_submenu_builder = SubmenuBuilder::new(
        app,
        if is_zh {
            "快速切换画布"
        } else {
            "Switch Canvas"
        },
    );
    for canvas in canvases {
        let item_id = format!("{MENU_CANVAS_PREFIX}{}", canvas.id);
        let checked = canvas.id == settings.active_canvas_id;
        let display_name = match (is_zh, canvas.id.as_str(), canvas.name.as_str()) {
            (false, "default", "默认画布") => "Default Canvas",
            (false, "focus", "专注雷达") => "Focus Radar",
            _ => canvas.name.as_str(),
        };
        let item = CheckMenuItemBuilder::with_id(item_id, display_name)
            .checked(checked)
            .build(app)?;
        canvas_submenu_builder = canvas_submenu_builder.item(&item);
    }
    let canvas_submenu = canvas_submenu_builder.build()?;

    let always_on_top_item = CheckMenuItemBuilder::with_id(
        MENU_ALWAYS_ON_TOP,
        if is_zh {
            "窗口置顶"
        } else {
            "Always on Top"
        },
    )
    .checked(settings.always_on_top)
    .build(app)?;

    let frameless_glass_item = CheckMenuItemBuilder::with_id(
        MENU_FRAMELESS_GLASS,
        if is_zh {
            "无边框半透明玻璃态"
        } else {
            "Frameless Glass Mode"
        },
    )
    .checked(settings.frameless_glass)
    .build(app)?;

    let open_settings_item = MenuItemBuilder::with_id(
        MENU_OPEN_SETTINGS,
        if is_zh { "设置…" } else { "Settings…" },
    )
    .build(app)?;
    let check_updates_item = MenuItemBuilder::with_id(
        MENU_CHECK_UPDATES,
        if is_zh {
            "检查更新…"
        } else {
            "Check for Updates…"
        },
    )
    .build(app)?;
    let quit_item = MenuItemBuilder::with_id(
        MENU_QUIT,
        if is_zh {
            "退出 Pulse Hub"
        } else {
            "Quit Pulse Hub"
        },
    )
    .build(app)?;

    MenuBuilder::new(app)
        .item(&toggle_item)
        .item(&quick_capture_item)
        .separator()
        .item(&canvas_submenu)
        .separator()
        .item(&always_on_top_item)
        .item(&frameless_glass_item)
        .item(&open_settings_item)
        .item(&check_updates_item)
        .separator()
        .item(&quit_item)
        .build()
}

pub fn refresh_tray_menu(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_tray_menu(app) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                warn!(error = %err, "failed to refresh tray menu");
            }
        }
        Err(err) => warn!(error = %err, "failed to build updated tray menu"),
    }
}

fn handle_tray_menu_event(app: &AppHandle, id: &str) {
    if id == MENU_TOGGLE_WINDOW {
        toggle_main_window(app);
        return;
    }
    if id == MENU_QUICK_CAPTURE {
        trigger_quick_capture(app);
        return;
    }
    if id == MENU_ALWAYS_ON_TOP {
        let ctx = app.state::<AppContext>();
        let mut settings = load_or_default_settings(&ctx);
        settings.always_on_top = !settings.always_on_top;
        if let Err(err) = persist_and_apply_settings(app, settings) {
            warn!(error = %err, "failed to toggle always_on_top from tray");
        }
        return;
    }
    if id == MENU_FRAMELESS_GLASS {
        let ctx = app.state::<AppContext>();
        let mut settings = load_or_default_settings(&ctx);
        settings.frameless_glass = !settings.frameless_glass;
        if let Err(err) = persist_and_apply_settings(app, settings) {
            warn!(error = %err, "failed to toggle frameless_glass from tray");
        }
        return;
    }
    if id == MENU_OPEN_SETTINGS {
        show_main_window(app);
        let _ = app.emit("open-settings", true);
        return;
    }
    if id == MENU_CHECK_UPDATES {
        show_main_window(app);
        let _ = app.emit(crate::updater::APP_UPDATE_OPEN_MODAL_EVENT, true);
        let ctx = app.state::<AppContext>();
        let handle = app.clone();
        let _ = ctx.bus.spawn_source(async move {
            let _ = crate::updater::check_for_updates(&handle, false).await;
        });
        return;
    }
    if id == MENU_QUIT {
        quit_application(app);
        return;
    }
    if let Some(canvas_id) = id.strip_prefix(MENU_CANVAS_PREFIX) {
        if let Err(err) = switch_active_canvas(app, canvas_id) {
            warn!(error = %err, canvas_id = %canvas_id, "failed to switch canvas from tray");
        } else {
            show_main_window(app);
        }
    }
}

pub fn should_dispatch_os_notification(trigger: &NotificationTriggerEvent) -> bool {
    trigger
        .os_notification
        .as_ref()
        .is_some_and(|os| os.enabled)
}

/// Unified native OS notification sender shared by custom rules, HITL inbox, ACP sessions,
/// and manual test notifications.
pub fn send_native_os_notification(app: &AppHandle, title: &str, body: &str) -> Result<(), String> {
    if app
        .try_state::<tauri_plugin_notification::Notification<tauri::Wry>>()
        .is_none()
    {
        return Err("notification plugin is unavailable in this environment".into());
    }
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|err| err.to_string())
}

fn snapshot_window_activity(app: &AppHandle, ctx: &AppContext) -> (bool, bool) {
    let bus_hidden = ctx.bus.is_window_hidden();
    let tracked_focused = ctx.window_focused.load(Ordering::SeqCst);
    match app.get_webview_window("main") {
        Some(win) => {
            let visible = win.is_visible().unwrap_or(!bus_hidden);
            let minimized = win.is_minimized().unwrap_or(false);
            let focused = win.is_focused().unwrap_or(tracked_focused);
            (bus_hidden || !visible || minimized, focused)
        }
        None => (bus_hidden, tracked_focused),
    }
}

fn resolve_acp_session_display_title(ctx: &AppContext, session_id: &str, engine: &str) -> String {
    if let Some(meta) = ctx
        .services
        .acp_pool
        .acp_state()
        .get_live_session(session_id)
    {
        let trimmed = meta.title.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(Some(record)) = ctx.services.acp_session.get_stored_session(session_id, 0) {
        let trimmed = record.title.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let eng = engine.trim();
    if !eng.is_empty() {
        eng.to_string()
    } else {
        session_id.to_string()
    }
}

pub fn handle_hitl_event_os_notification(app: &AppHandle, event: HitlEvent) {
    let ctx = app.state::<AppContext>();
    let notif_settings = match ctx.services.settings.get_notification_settings() {
        Ok(s) => s,
        Err(_) => return,
    };
    let locale = load_or_default_settings(&ctx)
        .locale
        .resolve_with(detect_system_locale);
    let (window_hidden, window_focused) = snapshot_window_activity(app, &ctx);
    let eval_ctx = OsNotificationEvalContext {
        settings: &notif_settings,
        locale,
        now_ms: EventBus::now_ms(),
        local_minute_of_day: NotificationRuleEngine::current_local_minute_of_day(),
        window_hidden,
        window_focused,
    };

    let payload = {
        let Ok(mut policy) = ctx.os_notification_policy.lock() else {
            return;
        };
        match &event {
            HitlEvent::AskCreated(card) => policy.evaluate_hitl_ask(card, &eval_ctx),
            HitlEvent::PresentUpserted(card) => policy.evaluate_hitl_present(card, &eval_ctx),
        }
    };

    if let Some(notif) = payload {
        if let Err(err) = send_native_os_notification(app, &notif.title, &notif.body) {
            warn!(
                dedup_key = %notif.dedup_key,
                error = %err,
                "failed to dispatch HITL native OS notification"
            );
        }
    }
}

pub fn handle_acp_event_os_notification(app: &AppHandle, event: &AcpSessionEvent) {
    match &event.event {
        AcpEvent::PermissionRequest {
            request_id,
            title,
            tool_kind,
            ..
        } => {
            let ctx = app.state::<AppContext>();
            let notif_settings = match ctx.services.settings.get_notification_settings() {
                Ok(s) => s,
                Err(_) => return,
            };
            let locale = load_or_default_settings(&ctx)
                .locale
                .resolve_with(detect_system_locale);
            let (window_hidden, window_focused) = snapshot_window_activity(app, &ctx);
            let session_title =
                resolve_acp_session_display_title(&ctx, &event.session_id, &event.engine);
            let eval_ctx = OsNotificationEvalContext {
                settings: &notif_settings,
                locale,
                now_ms: EventBus::now_ms(),
                local_minute_of_day: NotificationRuleEngine::current_local_minute_of_day(),
                window_hidden,
                window_focused,
            };
            let payload = ctx
                .os_notification_policy
                .lock()
                .ok()
                .and_then(|mut policy| {
                    policy.evaluate_acp_permission(
                        &event.session_id,
                        &session_title,
                        request_id,
                        title,
                        tool_kind.as_deref(),
                        &eval_ctx,
                    )
                });
            if let Some(notif) = payload {
                if let Err(err) = send_native_os_notification(app, &notif.title, &notif.body) {
                    warn!(
                        dedup_key = %notif.dedup_key,
                        error = %err,
                        "failed to dispatch ACP permission OS notification"
                    );
                }
            }
        }
        AcpEvent::StatusChanged { status, message } => {
            let ctx = app.state::<AppContext>();
            let notif_settings = match ctx.services.settings.get_notification_settings() {
                Ok(s) => s,
                Err(_) => return,
            };
            let locale = load_or_default_settings(&ctx)
                .locale
                .resolve_with(detect_system_locale);
            let (window_hidden, window_focused) = snapshot_window_activity(app, &ctx);
            let session_title =
                resolve_acp_session_display_title(&ctx, &event.session_id, &event.engine);
            let eval_ctx = OsNotificationEvalContext {
                settings: &notif_settings,
                locale,
                now_ms: EventBus::now_ms(),
                local_minute_of_day: NotificationRuleEngine::current_local_minute_of_day(),
                window_hidden,
                window_focused,
            };
            let payload = ctx
                .os_notification_policy
                .lock()
                .ok()
                .and_then(|mut policy| {
                    policy.evaluate_acp_status_change(
                        &event.session_id,
                        &session_title,
                        *status,
                        message.as_deref(),
                        &eval_ctx,
                    )
                });
            if let Some(notif) = payload {
                if let Err(err) = send_native_os_notification(app, &notif.title, &notif.body) {
                    warn!(
                        dedup_key = %notif.dedup_key,
                        error = %err,
                        "failed to dispatch ACP status OS notification"
                    );
                }
            }
        }
        _ => {}
    }
}

pub fn dispatch_notification_actions(app: &AppHandle, trigger: NotificationTriggerEvent) {
    if should_dispatch_os_notification(&trigger) {
        if let Err(err) = send_native_os_notification(app, &trigger.title, &trigger.body) {
            warn!(
                rule_id = %trigger.rule_id,
                error = %err,
                "failed to dispatch native OS desktop notification"
            );
        }
    }

    if let Some(edge) = trigger.summon_edge {
        let app_edge = app.clone();
        let _ = app.run_on_main_thread(move || {
            summon_edge_with_options(&app_edge, Some(edge), false);
        });
    }

    let _ = app.emit("notification-fired", &trigger);
}

pub fn setup_desktop(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle();
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);

    if let Some(window) = app.get_webview_window("main") {
        apply_window_settings(&window, &settings);
    }

    if let Err(err) = handle.plugin(tauri_plugin_notification::init()) {
        warn!(error = %err, "notification plugin unavailable on this platform session");
    }
    if let Err(err) = handle.plugin(tauri_plugin_dialog::init()) {
        warn!(error = %err, "dialog plugin unavailable on this platform session");
    }
    if let Err(err) = handle.plugin(tauri_plugin_process::init()) {
        warn!(error = %err, "process plugin unavailable on this platform session");
    }

    let config_pubkey = crate::updater::read_config_pubkey(handle);
    ctx.updater.apply_config_pubkey(config_pubkey.as_deref());
    let mut updater_builder = tauri_plugin_updater::Builder::new();
    if let Some(pubkey) = ctx.updater.pubkey() {
        updater_builder = updater_builder.pubkey(pubkey);
    }
    if let Err(err) = handle.plugin(updater_builder.build()) {
        warn!(error = %err, "updater plugin unavailable on this platform session; falling back to check-only mode");
    }
    crate::updater::spawn_background_updater(handle.clone());

    let mut notif_rx = ctx.bus.notifications().subscribe_triggers();
    let notif_app = handle.clone();
    if let Err(err) = ctx.bus.spawn_source(async move {
        loop {
            match notif_rx.recv().await {
                Ok(trigger) => {
                    dispatch_notification_actions(&notif_app, trigger);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    }) {
        warn!(error = %err, "failed to start notification action dispatcher");
    }

    let mut hitl_rx = ctx.services.hitl.subscribe_events();
    let hitl_app = handle.clone();
    if let Err(err) = ctx.bus.spawn_source(async move {
        loop {
            match hitl_rx.recv().await {
                Ok(event) => {
                    handle_hitl_event_os_notification(&hitl_app, event);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    }) {
        warn!(error = %err, "failed to start HITL OS notification dispatcher");
    }

    let gs_plugin = tauri_plugin_global_shortcut::Builder::new().build();

    if let Err(err) = handle.plugin(gs_plugin) {
        warn!(error = %err, "global shortcut plugin unavailable on this platform session");
        hotkeys::set_all_hotkeys_unavailable(&ctx, &settings, &err.to_string());
    } else if let Err(err) = sync_global_shortcut(handle, None, &settings, false) {
        warn!(error = %err, "initial global shortcut registration failed");
    }

    let menu = build_tray_menu(handle)?;
    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Pulse Hub")
        .autosave_name("com.pulsehub.desktop.tray")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        })
        .on_menu_event(|app_handle, event| {
            handle_tray_menu_event(app_handle, event.id().as_ref());
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }

    tray_builder.build(app)?;
    Ok(())
}
