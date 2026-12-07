use super::window_state::{
    hide_main_window, load_or_default_settings, show_main_window, switch_active_canvas,
};
use crate::edge_geometry::{decide_edge_summon_action, EdgeSummonAction, WindowPresentationMode};
use crate::platform;
use crate::state::AppContext;
use core_bus::EventBus;
use serde::Serialize;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};
use tracing::warn;
use widget_pkg::{DesktopSettings, EdgeDirection};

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

pub(super) fn restore_standard_mode_if_needed(app: &AppHandle, settings: &DesktopSettings) -> bool {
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
