use crate::edge_geometry::{
    decide_edge_summon_action, should_auto_hide_on_blur, EdgeSummonAction, WindowPresentationMode,
};
use crate::os_notifications::OsNotificationEvalContext;
use crate::platform;
use crate::state::{AppContext, DesktopStateDto};
use core_bus::{EventBus, HitlEvent, NotificationRuleEngine};
use core_protocol::{AcpEvent, AcpSessionEvent};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};
use tracing::{info, warn};
use widget_pkg::{
    normalize_hotkey_spec, DesktopSettings, EdgeDirection, NotificationTriggerEvent,
    DEFAULT_CANVAS_ID,
};

pub const TRAY_ID: &str = "pulse-hub-tray";
const MENU_TOGGLE_WINDOW: &str = "tray:toggle-window";
const MENU_ALWAYS_ON_TOP: &str = "tray:always-on-top";
const MENU_FRAMELESS_GLASS: &str = "tray:frameless-glass";
const MENU_OPEN_SETTINGS: &str = "tray:open-settings";
const MENU_CHECK_UPDATES: &str = "tray:check-updates";
const MENU_QUIT: &str = "tray:quit";
const MENU_CANVAS_PREFIX: &str = "tray:canvas:";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeModeChangedPayload {
    pub edge: Option<EdgeDirection>,
    pub auto_adapt_layout: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeDrawerResizeDto {
    pub edge: EdgeDirection,
    pub size_percent: u8,
    pub inner_width: u32,
    pub inner_height: u32,
}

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

fn update_edge_hotkey_status(
    ctx: &AppContext,
    dir: EdgeDirection,
    registered: bool,
    shortcut: impl Into<String>,
    error: Option<String>,
) {
    if let Ok(mut guard) = ctx.edge_hotkey_statuses.lock() {
        let slot = guard.slot_mut(dir);
        slot.registered = registered;
        slot.shortcut = shortcut.into();
        slot.error = error;
    }
}

fn set_all_hotkeys_unavailable(ctx: &AppContext, settings: &DesktopSettings, error: &str) {
    update_hotkey_status(
        ctx,
        false,
        &settings.global_hotkey,
        settings.global_hotkey_enabled.then(|| error.to_string()),
    );
    for dir in EdgeDirection::ALL {
        let slot = settings.edge_summon.slot(dir);
        update_edge_hotkey_status(
            ctx,
            dir,
            false,
            &slot.hotkey,
            slot.enabled.then(|| error.to_string()),
        );
    }
}

#[derive(Debug)]
struct ShortcutRegistrationFailure {
    edge: Option<EdgeDirection>,
    shortcut: String,
    reason: String,
}

fn apply_shortcut_registrations(
    ctx: &AppContext,
    gs: &GlobalShortcut<tauri::Wry>,
    settings: &DesktopSettings,
    stop_on_error: bool,
) -> Result<(), ShortcutRegistrationFailure> {
    if settings.global_hotkey_enabled {
        match normalize_hotkey_spec(&settings.global_hotkey) {
            Ok(normalized) => {
                if let Err(err) =
                    gs.on_shortcut(normalized.as_str(), |app_handle, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            toggle_main_window(app_handle);
                        }
                    })
                {
                    let reason = err.to_string();
                    update_hotkey_status(ctx, false, &normalized, Some(reason.clone()));
                    if stop_on_error {
                        return Err(ShortcutRegistrationFailure {
                            edge: None,
                            shortcut: normalized,
                            reason,
                        });
                    }
                } else {
                    update_hotkey_status(ctx, true, &normalized, None);
                    info!(shortcut = %normalized, "registered global hotkey");
                }
            }
            Err(err) => {
                let reason = err.to_string();
                update_hotkey_status(ctx, false, &settings.global_hotkey, Some(reason.clone()));
                if stop_on_error {
                    return Err(ShortcutRegistrationFailure {
                        edge: None,
                        shortcut: settings.global_hotkey.clone(),
                        reason,
                    });
                }
            }
        }
    } else {
        update_hotkey_status(ctx, false, &settings.global_hotkey, None);
    }

    for dir in EdgeDirection::ALL {
        let slot = settings.edge_summon.slot(dir);
        if !slot.enabled {
            update_edge_hotkey_status(ctx, dir, false, &slot.hotkey, None);
            continue;
        }
        match normalize_hotkey_spec(&slot.hotkey) {
            Ok(normalized) => {
                if let Err(err) =
                    gs.on_shortcut(normalized.as_str(), move |app_handle, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            trigger_edge_summon(app_handle, dir);
                        }
                    })
                {
                    let reason = err.to_string();
                    update_edge_hotkey_status(ctx, dir, false, &normalized, Some(reason.clone()));
                    if stop_on_error {
                        return Err(ShortcutRegistrationFailure {
                            edge: Some(dir),
                            shortcut: normalized,
                            reason,
                        });
                    }
                } else {
                    update_edge_hotkey_status(ctx, dir, true, &normalized, None);
                    info!(edge = dir.as_str(), shortcut = %normalized, "registered directional edge hotkey");
                }
            }
            Err(err) => {
                let reason = err.to_string();
                update_edge_hotkey_status(ctx, dir, false, &slot.hotkey, Some(reason.clone()));
                if stop_on_error {
                    return Err(ShortcutRegistrationFailure {
                        edge: Some(dir),
                        shortcut: slot.hotkey.clone(),
                        reason,
                    });
                }
            }
        }
    }

    Ok(())
}

pub fn sync_global_shortcut(
    app: &AppHandle,
    previous: Option<&DesktopSettings>,
    next: &DesktopSettings,
    strict: bool,
) -> Result<(), String> {
    let ctx = app.state::<AppContext>();
    let resolved_locale = next.locale.resolve();
    let Some(gs) = app.try_state::<GlobalShortcut<tauri::Wry>>() else {
        let msg = if resolved_locale.is_zh() {
            "当前系统环境不支持全局快捷键注册".to_string()
        } else {
            "Global shortcut registration is not supported in the current environment".to_string()
        };
        set_all_hotkeys_unavailable(&ctx, next, &msg);
        let any_enabled = next.global_hotkey_enabled
            || EdgeDirection::ALL
                .iter()
                .any(|d| next.edge_summon.slot(*d).enabled);
        return if strict && any_enabled {
            Err(msg)
        } else {
            Ok(())
        };
    };

    if let Err(err) = gs.unregister_all() {
        warn!(error = %err, "failed to unregister previous global shortcuts");
    }

    match apply_shortcut_registrations(&ctx, &gs, next, strict) {
        Ok(()) => Ok(()),
        Err(failure) => {
            if let Err(err) = gs.unregister_all() {
                warn!(error = %err, "failed to clean partial shortcuts on rollback");
            }
            if let Some(prev) = previous {
                let _ = apply_shortcut_registrations(&ctx, &gs, prev, false);
            }
            let target_label = match failure.edge {
                Some(dir) => {
                    if resolved_locale.is_zh() {
                        format!("{}快捷键", dir.label(resolved_locale))
                    } else {
                        format!("{} hotkey", dir.label(resolved_locale))
                    }
                }
                None => {
                    if resolved_locale.is_zh() {
                        "主全局快捷键".to_string()
                    } else {
                        "Primary global shortcut".to_string()
                    }
                }
            };
            match failure.edge {
                Some(dir) => {
                    if let Ok(mut guard) = ctx.edge_hotkey_statuses.lock() {
                        guard.slot_mut(dir).error = Some(failure.reason.clone());
                    }
                }
                None => {
                    if let Ok(mut guard) = ctx.hotkey_status.lock() {
                        guard.error = Some(failure.reason.clone());
                    }
                }
            }
            let err_msg = if resolved_locale.is_zh() {
                format!(
                    "{target_label} '{}' 注册失败（可能与系统或其它应用冲突）：{}",
                    failure.shortcut, failure.reason
                )
            } else {
                format!(
                    "Failed to register {} '{}' (it may conflict with the system or another app): {}",
                    target_label, failure.shortcut, failure.reason
                )
            };
            Err(err_msg)
        }
    }
}

/// Pure transition helper for pausing/resuming global shortcuts while the user records a hotkey.
pub fn transition_hotkey_recording_mode<FUnreg, FRestore>(
    recording_flag: &AtomicBool,
    active: bool,
    unregister_all: FUnreg,
    restore_all: FRestore,
) -> Result<bool, String>
where
    FUnreg: FnOnce() -> Result<(), String>,
    FRestore: FnOnce() -> Result<(), String>,
{
    if active {
        if recording_flag.swap(true, Ordering::SeqCst) {
            return Ok(true);
        }
        if let Err(err) = unregister_all() {
            recording_flag.store(false, Ordering::SeqCst);
            return Err(err);
        }
        Ok(true)
    } else {
        if !recording_flag.swap(false, Ordering::SeqCst) {
            return Ok(false);
        }
        restore_all()?;
        Ok(false)
    }
}

pub fn set_hotkey_recording_mode(app: &AppHandle, active: bool) -> Result<bool, String> {
    let ctx = app.state::<AppContext>();
    transition_hotkey_recording_mode(
        &ctx.hotkey_recording_mode,
        active,
        || {
            if let Some(gs) = app.try_state::<GlobalShortcut<tauri::Wry>>() {
                gs.unregister_all().map_err(|err| err.to_string())?;
                info!("paused global shortcuts while recording hotkey");
            }
            Ok(())
        },
        || {
            let settings = load_or_default_settings(&ctx);
            sync_global_shortcut(app, None, &settings, false)?;
            info!("restored global shortcuts after hotkey recording");
            Ok(())
        },
    )
}

pub fn emit_edge_mode_changed(
    app: &AppHandle,
    settings: &DesktopSettings,
    edge: Option<EdgeDirection>,
) {
    let auto_adapt_layout = edge
        .map(|d| settings.edge_summon.slot(d).auto_adapt_layout)
        .unwrap_or(false);
    let _ = app.emit(
        "edge-mode-changed",
        EdgeModeChangedPayload {
            edge,
            auto_adapt_layout,
        },
    );
}

fn restore_standard_mode_if_needed(app: &AppHandle, settings: &DesktopSettings) -> bool {
    let ctx = app.state::<AppContext>();
    let snapshot = {
        let Ok(mut pres) = ctx.presentation.lock() else {
            return false;
        };
        if !matches!(pres.mode, WindowPresentationMode::EdgeDrawer(_)) {
            return false;
        }
        pres.mode = WindowPresentationMode::Standard;
        pres.last_summon_at = None;
        pres.expected_edge_placement = None;
        pres.last_edge_apply_at = None;
        pres.saved_standard_geometry.take()
    };

    if let Some(window) = app.get_webview_window("main") {
        platform::set_edge_window_locked(&window, false);
        platform::configure_edge_workspace_behavior(&window, false);
        if let Some(geom) = snapshot {
            platform::restore_window_snapshot(&window, geom);
        }
    }
    emit_edge_mode_changed(app, settings, None);
    true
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

pub fn trigger_edge_summon(app: &AppHandle, edge: EdgeDirection) {
    summon_edge_with_options(app, Some(edge), true);
}

pub fn summon_edge_with_options(
    app: &AppHandle,
    edge: Option<EdgeDirection>,
    require_enabled: bool,
) {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);

    let Some(target_edge) = edge else {
        restore_standard_mode_if_needed(app, &settings);
        show_main_window(app);
        return;
    };

    let slot = settings.edge_summon.slot(target_edge).clone();
    if require_enabled && !slot.enabled {
        return;
    }

    let bus_hidden = ctx.bus.is_window_hidden();
    let mode = ctx
        .presentation
        .lock()
        .map(|g| g.mode)
        .unwrap_or(WindowPresentationMode::Standard);

    let (visible, minimized) = match app.get_webview_window("main") {
        Some(win) => (
            win.is_visible().unwrap_or(!bus_hidden),
            win.is_minimized().unwrap_or(false),
        ),
        None => (!bus_hidden, false),
    };

    if require_enabled
        && decide_edge_summon_action(bus_hidden, visible, minimized, mode, target_edge)
            == EdgeSummonAction::Hide
    {
        hide_main_window(app);
        return;
    }

    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let captured_standard = if matches!(mode, WindowPresentationMode::Standard) {
        platform::capture_window_snapshot(&window)
    } else {
        None
    };

    if minimized {
        let _ = window.unminimize();
    }
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    if let Ok(mut pres) = ctx.presentation.lock() {
        if matches!(pres.mode, WindowPresentationMode::Standard)
            && pres.saved_standard_geometry.is_none()
        {
            pres.saved_standard_geometry = captured_standard;
        }
        pres.mode = WindowPresentationMode::EdgeDrawer(target_edge);
        pres.last_summon_at = Some(Instant::now());
    }

    if settings.active_canvas_id != slot.canvas_id {
        if let Err(err) = switch_active_canvas(app, &slot.canvas_id) {
            warn!(
                error = %err,
                canvas_id = %slot.canvas_id,
                edge = target_edge.as_str(),
                "failed to switch edge-bound canvas"
            );
        }
    }

    platform::configure_edge_workspace_behavior(&window, true);
    let applied_placement = platform::compute_target_edge_placement(
        app,
        &window,
        target_edge,
        slot.size_percent,
        settings.frameless_glass,
    );
    if let Some(placement) = applied_placement {
        platform::apply_edge_window_placement(&window, placement, false);
    }
    platform::set_edge_window_locked(&window, true);

    if let Ok(mut pres) = ctx.presentation.lock() {
        let now = Instant::now();
        pres.last_summon_at = Some(now);
        pres.expected_edge_placement = applied_placement;
        pres.last_edge_apply_at = applied_placement.map(|_| now);
    }

    emit_edge_mode_changed(app, &settings, Some(target_edge));
    show_main_window(app);
}

pub fn resize_active_edge_drawer(
    app: &AppHandle,
    edge: EdgeDirection,
    size_px: Option<f64>,
    size_percent: Option<u8>,
    persist: bool,
) -> Result<EdgeDrawerResizeDto, String> {
    if let Some(px) = size_px {
        if !px.is_finite() {
            return Err("invalid edge drawer size".to_string());
        }
    }
    if size_px.is_none() && size_percent.is_none() {
        return Err("sizePx or sizePercent is required".to_string());
    }

    let ctx = app.state::<AppContext>();
    let active_mode = ctx
        .presentation
        .lock()
        .map(|pres| pres.mode)
        .map_err(|_| "presentation state lock poisoned".to_string())?;
    if active_mode != WindowPresentationMode::EdgeDrawer(edge) {
        return Err("window is not docked to the requested edge".to_string());
    }

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let mut settings = load_or_default_settings(&ctx);
    let result = platform::compute_target_edge_resize_placement(
        app,
        &window,
        edge,
        size_px,
        size_percent,
        settings.frameless_glass,
    )
    .ok_or_else(|| "unable to resolve monitor geometry for edge resize".to_string())?;

    platform::apply_edge_window_placement(&window, result.placement, true);
    if let Ok(mut pres) = ctx.presentation.lock() {
        if pres.mode == WindowPresentationMode::EdgeDrawer(edge) {
            pres.expected_edge_placement = Some(result.placement);
            pres.last_edge_apply_at = Some(Instant::now());
        }
    }

    if persist && settings.edge_summon.slot(edge).size_percent != result.size_percent {
        settings.edge_summon.slot_mut(edge).size_percent = result.size_percent;
        let saved = ctx
            .bus
            .store()
            .save_desktop_settings(&settings, EventBus::now_ms())
            .map_err(|e| e.to_string())?;
        let _ = app.emit("desktop-settings-changed", &saved);
    }

    Ok(EdgeDrawerResizeDto {
        edge,
        size_percent: result.size_percent,
        inner_width: result.placement.inner_width,
        inner_height: result.placement.inner_height,
    })
}

#[cfg(not(target_os = "macos"))]
pub fn handle_window_geometry_drift(app: &AppHandle) {
    const DRIFT_GUARD_MS: u128 = 150;
    let ctx = app.state::<AppContext>();
    let expected = {
        let Ok(pres) = ctx.presentation.lock() else {
            return;
        };
        if !matches!(pres.mode, WindowPresentationMode::EdgeDrawer(_)) {
            return;
        }
        let elapsed_ok = pres
            .last_edge_apply_at
            .map(|t| t.elapsed().as_millis() >= DRIFT_GUARD_MS)
            .unwrap_or(false);
        if !elapsed_ok {
            return;
        }
        pres.expected_edge_placement
    };
    let Some(expected_placement) = expected else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if platform::window_drifted_from_placement(&window, expected_placement) {
        if let Ok(mut pres) = ctx.presentation.lock() {
            pres.last_edge_apply_at = Some(Instant::now());
        }
        platform::apply_edge_window_placement(&window, expected_placement, true);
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
    let normalized = next.normalized().map_err(|e| e.to_string())?;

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

pub fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let resolved_locale = settings.locale.resolve();
    let is_zh = resolved_locale.is_zh();
    let is_hidden = ctx.bus.is_window_hidden();
    let canvases = ctx.bus.store().list_canvases().unwrap_or_default();

    let toggle_label = match (is_zh, is_hidden) {
        (true, true) => "显示主窗口",
        (true, false) => "隐藏主窗口",
        (false, true) => "Show Main Window",
        (false, false) => "Hide Main Window",
    };
    let toggle_item = MenuItemBuilder::with_id(MENU_TOGGLE_WINDOW, toggle_label).build(app)?;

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
    if let Some(meta) = ctx.bus.acp_state().get_live_session(session_id) {
        let trimmed = meta.title.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(Some(record)) = ctx.bus.store().get_acp_session(session_id) {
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
    let notif_settings = match ctx.bus.notifications().get_settings() {
        Ok(s) => s,
        Err(_) => return,
    };
    let locale = load_or_default_settings(&ctx).locale.resolve();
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
            let notif_settings = match ctx.bus.notifications().get_settings() {
                Ok(s) => s,
                Err(_) => return,
            };
            let locale = load_or_default_settings(&ctx).locale.resolve();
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
            let notif_settings = match ctx.bus.notifications().get_settings() {
                Ok(s) => s,
                Err(_) => return,
            };
            let locale = load_or_default_settings(&ctx).locale.resolve();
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

    let mut hitl_rx = ctx.bus.hitl().subscribe_events();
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
        set_all_hotkeys_unavailable(&ctx, &settings, &err.to_string());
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

    #[test]
    fn focus_clears_stale_hidden_state_only_when_visible_and_unminimized() {
        assert!(should_clear_hidden_on_focus(true, true, false));
        assert!(!should_clear_hidden_on_focus(false, true, false));
        assert!(!should_clear_hidden_on_focus(true, false, false));
        assert!(!should_clear_hidden_on_focus(true, true, true));
    }

    #[test]
    fn os_notification_dispatch_predicate_respects_enabled_flag() {
        use widget_pkg::OsNotificationAction;
        let base = NotificationTriggerEvent {
            history_id: "h1".into(),
            rule_id: "r1".into(),
            rule_name: "Rule".into(),
            topic: "system.pulse".into(),
            title: "CPU".into(),
            body: "95%".into(),
            os_notification: None,
            highlight_widget_id: None,
            summon_edge: None,
            payload_preview: None,
            is_test: false,
            fired_at: 1000,
        };
        assert!(!should_dispatch_os_notification(&base));
        let disabled = NotificationTriggerEvent {
            os_notification: Some(OsNotificationAction {
                enabled: false,
                title: "CPU".into(),
                body: "95%".into(),
            }),
            ..base.clone()
        };
        assert!(!should_dispatch_os_notification(&disabled));
        let enabled = NotificationTriggerEvent {
            os_notification: Some(OsNotificationAction {
                enabled: true,
                title: "CPU".into(),
                body: "95%".into(),
            }),
            ..base
        };
        assert!(should_dispatch_os_notification(&enabled));
    }

    #[test]
    fn hotkey_recording_mode_pauses_resumes_idempotently_and_rolls_back_on_error() {
        use std::sync::atomic::AtomicUsize;

        let flag = AtomicBool::new(false);
        let unreg_calls = AtomicUsize::new(0);
        let restore_calls = AtomicUsize::new(0);

        // Entering recording mode pauses once
        let active = transition_hotkey_recording_mode(
            &flag,
            true,
            || {
                unreg_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            || {
                restore_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        )
        .expect("enter recording mode");
        assert!(active);
        assert!(flag.load(Ordering::SeqCst));
        assert_eq!(unreg_calls.load(Ordering::SeqCst), 1);
        assert_eq!(restore_calls.load(Ordering::SeqCst), 0);

        // Repeated enter is idempotent
        let still_active = transition_hotkey_recording_mode(
            &flag,
            true,
            || {
                unreg_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            || {
                restore_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        )
        .expect("idempotent enter");
        assert!(still_active);
        assert_eq!(unreg_calls.load(Ordering::SeqCst), 1);

        // Exiting recording mode restores once
        let inactive = transition_hotkey_recording_mode(
            &flag,
            false,
            || {
                unreg_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            || {
                restore_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        )
        .expect("exit recording mode");
        assert!(!inactive);
        assert!(!flag.load(Ordering::SeqCst));
        assert_eq!(restore_calls.load(Ordering::SeqCst), 1);

        // Repeated exit is an idempotent no-op
        let still_inactive = transition_hotkey_recording_mode(
            &flag,
            false,
            || {
                unreg_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
            || {
                restore_calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        )
        .expect("idempotent exit");
        assert!(!still_inactive);
        assert_eq!(restore_calls.load(Ordering::SeqCst), 1);

        // Failure while unregistering rolls flag back to false
        let err = transition_hotkey_recording_mode(
            &flag,
            true,
            || Err("unregister failed".to_string()),
            || Ok(()),
        )
        .expect_err("unregister error should propagate");
        assert_eq!(err, "unregister failed");
        assert!(!flag.load(Ordering::SeqCst));
    }

    #[test]
    fn normalized_hotkeys_parse_cleanly_in_tauri_global_shortcut() {
        use std::str::FromStr;
        use tauri_plugin_global_shortcut::Shortcut;

        let samples = [
            "CommandOrControl+Shift+P",
            "Control+Alt+Space",
            "CommandOrControl+Control+K",
            "Super+Shift+K",
            "Alt+Backquote",
            "Alt+Minus",
            "Alt+Equal",
            "CommandOrControl+BracketLeft",
            "CommandOrControl+BracketRight",
            "Alt+Backslash",
            "Alt+Semicolon",
            "Alt+Quote",
            "CommandOrControl+Comma",
            "Alt+Period",
            "Alt+Slash",
            "CommandOrControl+Alt+ArrowLeft",
            "Alt+Tab",
            "CommandOrControl+Shift+Enter",
            "Alt+Backspace",
            "Alt+Delete",
            "Alt+Numpad0",
            "CommandOrControl+NumpadAdd",
            "F1",
            "F12",
            "Control+Shift+F24",
        ];

        for raw in samples {
            let normalized =
                normalize_hotkey_spec(raw).unwrap_or_else(|e| panic!("normalize {raw}: {e}"));
            Shortcut::from_str(&normalized)
                .unwrap_or_else(|e| panic!("tauri shortcut parse {normalized}: {e}"));
        }
    }
}
