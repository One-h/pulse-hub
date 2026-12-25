use super::detect_system_locale;
use super::edge_summon::trigger_edge_summon;
use super::quick_capture::trigger_quick_capture;
use super::window_state::{load_or_default_settings, toggle_main_window};
use crate::state::AppContext;
use hub_contracts::desktop::{normalize_hotkey_spec, DesktopSettings, EdgeDirection};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};
use tracing::{info, warn};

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

fn update_quick_capture_hotkey_status(
    ctx: &AppContext,
    registered: bool,
    shortcut: impl Into<String>,
    error: Option<String>,
) {
    if let Ok(mut guard) = ctx.quick_capture_hotkey_status.lock() {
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

pub(super) fn set_all_hotkeys_unavailable(
    ctx: &AppContext,
    settings: &DesktopSettings,
    error: &str,
) {
    update_hotkey_status(
        ctx,
        false,
        &settings.global_hotkey,
        settings.global_hotkey_enabled.then(|| error.to_string()),
    );
    update_quick_capture_hotkey_status(
        ctx,
        false,
        &settings.quick_capture_hotkey,
        settings
            .quick_capture_hotkey_enabled
            .then(|| error.to_string()),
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

#[derive(Debug, Clone, Copy)]
enum ShortcutTarget {
    Global,
    QuickCapture,
    Edge(EdgeDirection),
}

#[derive(Debug)]
struct ShortcutRegistrationFailure {
    target: ShortcutTarget,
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
                            target: ShortcutTarget::Global,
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
                        target: ShortcutTarget::Global,
                        shortcut: settings.global_hotkey.clone(),
                        reason,
                    });
                }
            }
        }
    } else {
        update_hotkey_status(ctx, false, &settings.global_hotkey, None);
    }

    if settings.quick_capture_hotkey_enabled {
        match normalize_hotkey_spec(&settings.quick_capture_hotkey) {
            Ok(normalized) => {
                if let Err(err) =
                    gs.on_shortcut(normalized.as_str(), |app_handle, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            trigger_quick_capture(app_handle);
                        }
                    })
                {
                    let reason = err.to_string();
                    update_quick_capture_hotkey_status(
                        ctx,
                        false,
                        &normalized,
                        Some(reason.clone()),
                    );
                    if stop_on_error {
                        return Err(ShortcutRegistrationFailure {
                            target: ShortcutTarget::QuickCapture,
                            shortcut: normalized,
                            reason,
                        });
                    }
                } else {
                    update_quick_capture_hotkey_status(ctx, true, &normalized, None);
                    info!(shortcut = %normalized, "registered quick capture global hotkey");
                }
            }
            Err(err) => {
                let reason = err.to_string();
                update_quick_capture_hotkey_status(
                    ctx,
                    false,
                    &settings.quick_capture_hotkey,
                    Some(reason.clone()),
                );
                if stop_on_error {
                    return Err(ShortcutRegistrationFailure {
                        target: ShortcutTarget::QuickCapture,
                        shortcut: settings.quick_capture_hotkey.clone(),
                        reason,
                    });
                }
            }
        }
    } else {
        update_quick_capture_hotkey_status(ctx, false, &settings.quick_capture_hotkey, None);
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
                            target: ShortcutTarget::Edge(dir),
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
                        target: ShortcutTarget::Edge(dir),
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
    let resolved_locale = next.locale.resolve_with(detect_system_locale);
    let Some(gs) = app.try_state::<GlobalShortcut<tauri::Wry>>() else {
        let msg = if resolved_locale.is_zh() {
            "当前系统环境不支持全局快捷键注册".to_string()
        } else {
            "Global shortcut registration is not supported in the current environment".to_string()
        };
        set_all_hotkeys_unavailable(&ctx, next, &msg);
        let any_enabled = next.global_hotkey_enabled
            || next.quick_capture_hotkey_enabled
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
            let target_label = match failure.target {
                ShortcutTarget::Edge(dir) => {
                    if resolved_locale.is_zh() {
                        format!("{}快捷键", dir.label(resolved_locale))
                    } else {
                        format!("{} hotkey", dir.label(resolved_locale))
                    }
                }
                ShortcutTarget::QuickCapture => {
                    if resolved_locale.is_zh() {
                        "极速捕获快捷键".to_string()
                    } else {
                        "Quick Capture shortcut".to_string()
                    }
                }
                ShortcutTarget::Global => {
                    if resolved_locale.is_zh() {
                        "主全局快捷键".to_string()
                    } else {
                        "Primary global shortcut".to_string()
                    }
                }
            };
            match failure.target {
                ShortcutTarget::Edge(dir) => {
                    if let Ok(mut guard) = ctx.edge_hotkey_statuses.lock() {
                        guard.slot_mut(dir).error = Some(failure.reason.clone());
                    }
                }
                ShortcutTarget::QuickCapture => {
                    if let Ok(mut guard) = ctx.quick_capture_hotkey_status.lock() {
                        guard.error = Some(failure.reason.clone());
                    }
                }
                ShortcutTarget::Global => {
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
