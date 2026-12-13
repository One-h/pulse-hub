use super::edge_summon::{emit_edge_mode_changed, restore_standard_mode_if_needed};
use super::hotkeys::{set_hotkey_recording_mode, sync_global_shortcut};
use super::refresh_tray_menu;
use crate::edge_geometry::{should_auto_hide_on_blur, WindowPresentationMode};
use crate::platform;
use crate::state::{AppContext, DesktopStateDto};
use core_bus::EventBus;
use std::sync::atomic::Ordering;
use std::time::Instant;
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tracing::warn;
use widget_pkg::{detect_system_locale, DesktopSettings, EdgeDirection, DEFAULT_CANVAS_ID};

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
    for dir in EdgeDirection::ALL {
        let slot = settings.edge_summon.slot_mut(dir);
        if ctx
            .bus
            .store()
            .get_canvas(&slot.canvas_id)
            .ok()
            .flatten()
            .is_none()
        {
            slot.canvas_id = DEFAULT_CANVAS_ID.to_string();
        }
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

/// Determine whether gaining window focus guarantees the window is visible and should clear hidden freeze state.
pub fn should_clear_hidden_on_focus(focused: bool, visible: bool, minimized: bool) -> bool {
    focused && visible && !minimized
}

pub fn build_desktop_state(ctx: &AppContext) -> DesktopStateDto {
    let settings = load_or_default_settings(ctx);
    let (hotkey_registered, hotkey_error) = ctx
        .hotkey_status
        .lock()
        .map(|g| (g.registered, g.error.clone()))
        .unwrap_or((false, None));
    let edge_hotkeys = ctx
        .edge_hotkey_statuses
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let active_edge = ctx
        .presentation
        .lock()
        .ok()
        .and_then(|g| g.mode.active_edge());
    DesktopStateDto {
        settings,
        hotkey_registered,
        hotkey_error,
        edge_hotkeys,
        active_edge,
        window_hidden: ctx.bus.is_window_hidden(),
    }
}

pub fn sync_window_hidden(app: &AppHandle, hidden: bool, force_emit: bool) -> bool {
    let ctx = app.state::<AppContext>();
    let changed = ctx.bus.is_window_hidden() != hidden;
    ctx.bus.set_window_hidden(hidden);
    if changed || force_emit {
        let state_dto = build_desktop_state(&ctx);
        let _ = app.emit("window-visibility-changed", hidden);
        let _ = app.emit("desktop-state-changed", state_dto);
    }
    if changed {
        refresh_tray_menu(app);
    }
    changed
}

pub fn show_main_window(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let changed = sync_window_hidden(app, false, true);
    ctx.window_focused.store(true, Ordering::SeqCst);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_always_on_top(settings.always_on_top);
        let _ = window.set_focus();
    }

    if !changed {
        refresh_tray_menu(app);
    }
}

pub fn hide_main_window(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    ctx.window_focused.store(false, Ordering::SeqCst);
    if ctx.hotkey_recording_mode.load(Ordering::SeqCst) {
        if let Err(err) = set_hotkey_recording_mode(app, false) {
            warn!(error = %err, "failed to restore global shortcuts while hiding window");
        }
    }
    let changed = sync_window_hidden(app, true, true);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }

    if !changed {
        refresh_tray_menu(app);
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let bus_hidden = ctx.bus.is_window_hidden();

    if restore_standard_mode_if_needed(app, &settings) {
        show_main_window(app);
        return;
    }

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

pub fn handle_window_focus_change(app: &AppHandle, focused: bool) {
    let ctx = app.state::<AppContext>();
    ctx.window_focused.store(focused, Ordering::SeqCst);
    if focused {
        let (visible, minimized) = match app.get_webview_window("main") {
            Some(win) => (
                win.is_visible().unwrap_or(true),
                win.is_minimized().unwrap_or(false),
            ),
            None => (true, false),
        };
        if should_clear_hidden_on_focus(true, visible, minimized) {
            sync_window_hidden(app, false, false);
        }
        crate::updater::maybe_trigger_focus_check(app);
    }
    let _ = app.emit("window-focus-changed", focused);
    if focused {
        return;
    }
    let settings = load_or_default_settings(&ctx);
    let bus_hidden = ctx.bus.is_window_hidden();
    let (mode, elapsed_ms) = match ctx.presentation.lock() {
        Ok(pres) => (
            pres.mode,
            pres.last_summon_at
                .map(|t| t.elapsed().as_millis())
                .unwrap_or(u128::MAX),
        ),
        Err(_) => return,
    };

    if should_auto_hide_on_blur(mode, &settings, bus_hidden, elapsed_ms) {
        hide_main_window(app);
    }
}

pub fn persist_and_apply_settings(
    app: &AppHandle,
    next: DesktopSettings,
) -> Result<DesktopSettings, String> {
    let ctx = app.state::<AppContext>();
    let prev = load_or_default_settings(&ctx);
    let normalized = next
        .normalized_with(detect_system_locale)
        .map_err(|e| e.to_string())?;

    let hotkeys_changed = prev.global_hotkey_enabled != normalized.global_hotkey_enabled
        || prev.global_hotkey != normalized.global_hotkey
        || prev.edge_summon.left.enabled != normalized.edge_summon.left.enabled
        || prev.edge_summon.left.hotkey != normalized.edge_summon.left.hotkey
        || prev.edge_summon.right.enabled != normalized.edge_summon.right.enabled
        || prev.edge_summon.right.hotkey != normalized.edge_summon.right.hotkey
        || prev.edge_summon.top.enabled != normalized.edge_summon.top.enabled
        || prev.edge_summon.top.hotkey != normalized.edge_summon.top.hotkey
        || prev.edge_summon.bottom.enabled != normalized.edge_summon.bottom.enabled
        || prev.edge_summon.bottom.hotkey != normalized.edge_summon.bottom.hotkey;

    let was_recording = ctx.hotkey_recording_mode.swap(false, Ordering::SeqCst);
    if hotkeys_changed {
        sync_global_shortcut(app, Some(&prev), &normalized, true)?;
    } else if was_recording {
        if let Err(err) = sync_global_shortcut(app, None, &normalized, false) {
            warn!(error = %err, "failed to restore global shortcuts after settings save");
        }
    }

    let saved = ctx
        .bus
        .store()
        .save_desktop_settings(&normalized, EventBus::now_ms())
        .map_err(|e| e.to_string())?;

    let active_edge = ctx
        .presentation
        .lock()
        .ok()
        .and_then(|pres| pres.mode.active_edge());

    if let Some(window) = app.get_webview_window("main") {
        apply_window_settings(&window, &saved);
        if let Some(edge) = active_edge {
            platform::set_edge_window_locked(&window, true);
            let slot_changed = prev.frameless_glass != saved.frameless_glass
                || prev.edge_summon.slot(edge).size_percent
                    != saved.edge_summon.slot(edge).size_percent;
            if slot_changed {
                if let Some(res) = platform::compute_target_edge_resize_placement(
                    app,
                    &window,
                    edge,
                    None,
                    Some(saved.edge_summon.slot(edge).size_percent),
                    saved.frameless_glass,
                ) {
                    platform::apply_edge_window_placement(&window, res.placement, true);
                    if let Ok(mut pres) = ctx.presentation.lock() {
                        if pres.mode == WindowPresentationMode::EdgeDrawer(edge) {
                            pres.expected_edge_placement = Some(res.placement);
                            pres.last_edge_apply_at = Some(Instant::now());
                        }
                    }
                }
            }
        }
    }

    if let Some(edge) = active_edge {
        emit_edge_mode_changed(app, &saved, Some(edge));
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

    ctx.acp_pool
        .sync_drawer_canvas_id_sync(&saved.active_canvas_id);

    refresh_tray_menu(app);
    let _ = app.emit("desktop-settings-changed", &saved);
    let _ = app.emit("canvas-switched", &saved.active_canvas_id);
    Ok(saved)
}

pub fn quit_application(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    ctx.quitting.store(true, Ordering::SeqCst);
    ctx.bus.set_window_hidden(true);

    let acp_pool = ctx.acp_pool.clone();
    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        rt.block_on(async {
            let _ = tokio::time::timeout(
                std::time::Duration::from_millis(500),
                acp_pool.shutdown_all(),
            )
            .await;
        });
    }

    app.exit(0);
}
