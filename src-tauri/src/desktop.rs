use crate::state::AppContext;
use core_bus::EventBus;
use std::sync::atomic::Ordering;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};
use tracing::{info, warn};
use widget_pkg::{normalize_hotkey_spec, DesktopSettings, DEFAULT_CANVAS_ID};

pub const TRAY_ID: &str = "pulse-hub-tray";
const MENU_TOGGLE_WINDOW: &str = "tray:toggle-window";
const MENU_ALWAYS_ON_TOP: &str = "tray:always-on-top";
const MENU_FRAMELESS_GLASS: &str = "tray:frameless-glass";
const MENU_OPEN_SETTINGS: &str = "tray:open-settings";
const MENU_QUIT: &str = "tray:quit";
const MENU_CANVAS_PREFIX: &str = "tray:canvas:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowToggleAction {
    Show,
    Hide,
}

/// Pure state transition rule for toggling window visibility from tray click or global hotkey.
pub fn decide_toggle_action(
    window_hidden: bool,
    visible: bool,
    minimized: bool,
    focused: bool,
    always_on_top: bool,
) -> WindowToggleAction {
    if window_hidden || !visible || minimized {
        return WindowToggleAction::Show;
    }
    if !focused && !always_on_top {
        return WindowToggleAction::Show;
    }
    WindowToggleAction::Hide
}

pub fn load_or_default_settings(ctx: &AppContext) -> DesktopSettings {
    let mut settings = ctx.bus.store().load_desktop_settings().unwrap_or_default();
    if ctx
        .bus
        .store()
        .get_canvas(&settings.active_canvas_id)
        .ok()
        .flatten()
        .is_none()
    {
        settings.active_canvas_id = DEFAULT_CANVAS_ID.to_string();
    }
    settings
}

pub fn apply_window_settings(window: &WebviewWindow, settings: &DesktopSettings) {
    if let Err(err) = window.set_always_on_top(settings.always_on_top) {
        warn!(error = %err, "failed to update always_on_top");
    }
    if let Err(err) = window.set_decorations(!settings.frameless_glass) {
        warn!(error = %err, "failed to update window decorations");
    }

    if settings.frameless_glass {
        let effects = EffectsBuilder::new()
            .effects([Effect::HudWindow, Effect::Acrylic])
            .state(EffectState::Active)
            .radius(16.0)
            .build();
        if let Err(err) = window.set_effects(effects) {
            warn!(error = %err, "failed to apply frosted glass window effects");
        }
    } else if let Err(err) = window.set_effects(None) {
        warn!(error = %err, "failed to clear frosted glass window effects");
    }
}

fn update_hotkey_status(
    ctx: &AppContext,
    registered: bool,
    shortcut: impl Into<String>,
    error: Option<String>,
) {
    if let Ok(mut guard) = ctx.hotkey_status.lock() {
        guard.registered = registered;
        guard.shortcut = shortcut.into();
        guard.error = error;
    }
}

pub fn sync_global_shortcut(
    app: &AppHandle,
    previous: Option<&DesktopSettings>,
    next: &DesktopSettings,
    strict: bool,
) -> Result<(), String> {
    let ctx = app.state::<AppContext>();
    let Some(gs) = app.try_state::<GlobalShortcut<tauri::Wry>>() else {
        let msg = "当前系统环境不支持全局快捷键注册".to_string();
        update_hotkey_status(&ctx, false, &next.global_hotkey, Some(msg.clone()));
        return if strict && next.global_hotkey_enabled {
            Err(msg)
        } else {
            Ok(())
        };
    };

    if let Err(err) = gs.unregister_all() {
        warn!(error = %err, "failed to unregister previous global shortcuts");
    }

    if !next.global_hotkey_enabled {
        update_hotkey_status(&ctx, false, &next.global_hotkey, None);
        return Ok(());
    }

    let normalized = normalize_hotkey_spec(&next.global_hotkey).map_err(|e| e.to_string())?;
    if let Err(err) = gs.register(normalized.as_str()) {
        // Attempt to restore previous working shortcut so user never loses hotkey support on conflict
        let mut restored = false;
        if let Some(prev) = previous.filter(|p| p.global_hotkey_enabled) {
            if let Ok(prev_norm) = normalize_hotkey_spec(&prev.global_hotkey) {
                if gs.register(prev_norm.as_str()).is_ok() {
                    restored = true;
                    update_hotkey_status(&ctx, true, prev_norm, Some(err.to_string()));
                }
            }
        }
        if !restored {
            update_hotkey_status(&ctx, false, &normalized, Some(err.to_string()));
        }
        return Err(format!(
            "全局快捷键 '{normalized}' 注册失败（可能与系统或其它应用冲突）：{err}"
        ));
    }

    update_hotkey_status(&ctx, true, &normalized, None);
    info!(shortcut = %normalized, "registered global hotkey");
    Ok(())
}

pub fn show_main_window(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    ctx.bus.set_window_hidden(false);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_always_on_top(settings.always_on_top);
        let _ = window.set_focus();
    }

    let _ = app.emit("window-visibility-changed", false);
    refresh_tray_menu(app);
}

pub fn hide_main_window(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    ctx.bus.set_window_hidden(true);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }

    let _ = app.emit("window-visibility-changed", true);
    refresh_tray_menu(app);
}

pub fn toggle_main_window(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let bus_hidden = ctx.bus.is_window_hidden();

    let (visible, minimized, focused) = match app.get_webview_window("main") {
        Some(win) => (
            win.is_visible().unwrap_or(!bus_hidden),
            win.is_minimized().unwrap_or(false),
            win.is_focused().unwrap_or(false),
        ),
        None => (!bus_hidden, false, false),
    };

    match decide_toggle_action(
        bus_hidden,
        visible,
        minimized,
        focused,
        settings.always_on_top,
    ) {
        WindowToggleAction::Show => show_main_window(app),
        WindowToggleAction::Hide => hide_main_window(app),
    }
}

pub fn persist_and_apply_settings(
    app: &AppHandle,
    next: DesktopSettings,
) -> Result<DesktopSettings, String> {
    let ctx = app.state::<AppContext>();
    let prev = load_or_default_settings(&ctx);
    let normalized = next.normalized().map_err(|e| e.to_string())?;

    if prev.global_hotkey_enabled != normalized.global_hotkey_enabled
        || prev.global_hotkey != normalized.global_hotkey
    {
        sync_global_shortcut(app, Some(&prev), &normalized, true)?;
    }

    let saved = ctx
        .bus
        .store()
        .save_desktop_settings(&normalized, EventBus::now_ms())
        .map_err(|e| e.to_string())?;

    if let Some(window) = app.get_webview_window("main") {
        apply_window_settings(&window, &saved);
    }

    refresh_tray_menu(app);
    let _ = app.emit("desktop-settings-changed", &saved);
    Ok(saved)
}

pub fn switch_active_canvas(app: &AppHandle, canvas_id: &str) -> Result<DesktopSettings, String> {
    let ctx = app.state::<AppContext>();
    let mut settings = load_or_default_settings(&ctx);
    settings.active_canvas_id = canvas_id.trim().to_string();

    let saved = ctx
        .bus
        .store()
        .save_desktop_settings(&settings, EventBus::now_ms())
        .map_err(|e| e.to_string())?;

    refresh_tray_menu(app);
    let _ = app.emit("desktop-settings-changed", &saved);
    let _ = app.emit("canvas-switched", &saved.active_canvas_id);
    Ok(saved)
}

pub fn quit_application(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    ctx.quitting.store(true, Ordering::SeqCst);
    ctx.bus.set_window_hidden(true);

    let acp = ctx.acp.clone();
    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        rt.block_on(async {
            if let Ok(mut guard) =
                tokio::time::timeout(std::time::Duration::from_millis(250), acp.lock()).await
            {
                if let Some(session) = guard.take() {
                    let _ = tokio::time::timeout(
                        std::time::Duration::from_millis(250),
                        session.client.shutdown(),
                    )
                    .await;
                }
            }
        });
    }

    app.exit(0);
}

pub fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let is_hidden = ctx.bus.is_window_hidden();
    let canvases = ctx.bus.store().list_canvases().unwrap_or_default();

    let toggle_label = if is_hidden {
        "显示主窗口"
    } else {
        "隐藏主窗口"
    };
    let toggle_item = MenuItemBuilder::with_id(MENU_TOGGLE_WINDOW, toggle_label).build(app)?;

    let mut canvas_submenu_builder = SubmenuBuilder::new(app, "快速切换画布");
    for canvas in canvases {
        let item_id = format!("{MENU_CANVAS_PREFIX}{}", canvas.id);
        let checked = canvas.id == settings.active_canvas_id;
        let item = CheckMenuItemBuilder::with_id(item_id, canvas.name)
            .checked(checked)
            .build(app)?;
        canvas_submenu_builder = canvas_submenu_builder.item(&item);
    }
    let canvas_submenu = canvas_submenu_builder.build()?;

    let always_on_top_item = CheckMenuItemBuilder::with_id(MENU_ALWAYS_ON_TOP, "窗口置顶")
        .checked(settings.always_on_top)
        .build(app)?;

    let frameless_glass_item =
        CheckMenuItemBuilder::with_id(MENU_FRAMELESS_GLASS, "无边框半透明玻璃态")
            .checked(settings.frameless_glass)
            .build(app)?;

    let open_settings_item = MenuItemBuilder::with_id(MENU_OPEN_SETTINGS, "设置…").build(app)?;
    let quit_item = MenuItemBuilder::with_id(MENU_QUIT, "退出 Pulse Hub").build(app)?;

    MenuBuilder::new(app)
        .item(&toggle_item)
        .separator()
        .item(&canvas_submenu)
        .separator()
        .item(&always_on_top_item)
        .item(&frameless_glass_item)
        .item(&open_settings_item)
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

pub fn setup_desktop(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle();
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);

    if let Some(window) = app.get_webview_window("main") {
        apply_window_settings(&window, &settings);
    }

    let gs_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app_handle, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                toggle_main_window(app_handle);
            }
        })
        .build();

    if let Err(err) = handle.plugin(gs_plugin) {
        warn!(error = %err, "global shortcut plugin unavailable on this platform session");
        update_hotkey_status(&ctx, false, &settings.global_hotkey, Some(err.to_string()));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggle_action_handles_hidden_unfocused_and_always_on_top_states() {
        // Hidden in tray -> Show
        assert_eq!(
            decide_toggle_action(true, false, false, false, false),
            WindowToggleAction::Show
        );
        // Minimized -> Show
        assert_eq!(
            decide_toggle_action(false, true, true, false, false),
            WindowToggleAction::Show
        );
        // Visible behind other windows (unfocused, not pinned) -> Bring to front (Show)
        assert_eq!(
            decide_toggle_action(false, true, false, false, false),
            WindowToggleAction::Show
        );
        // Visible and focused -> Hide to tray
        assert_eq!(
            decide_toggle_action(false, true, false, true, false),
            WindowToggleAction::Hide
        );
        // Visible and already always-on-top even if unfocused -> Hide out of the way
        assert_eq!(
            decide_toggle_action(false, true, false, false, true),
            WindowToggleAction::Hide
        );
    }
}
