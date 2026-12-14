use crate::edge_geometry::{
    compute_edge_drawer_placement, compute_edge_drawer_resize_from_percent,
    compute_edge_drawer_resize_from_px, normalize_cursor_for_monitors, physical_to_logical_rect,
    sanitize_scale_factor, select_monitor_index, EdgeResizePlacement, EdgeWindowPlacement,
    MonitorGeometryInput, RectPx, WindowGeometrySnapshot,
};
use hub_contracts::desktop::EdgeDirection;
use hub_contracts::notifications::{OsNotificationPermissionInfo, OsNotificationPermissionState};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize,
    Position, Size, WebviewWindow,
};

const MAX_REASONABLE_FRAME_INSET: u32 = 96;

#[cfg(target_os = "macos")]
const USE_LOGICAL_DESKTOP_COORDS: bool = true;
#[cfg(not(target_os = "macos"))]
const USE_LOGICAL_DESKTOP_COORDS: bool = false;

fn monitor_to_input(monitor: &Monitor, is_primary: bool) -> MonitorGeometryInput {
    let scale = sanitize_scale_factor(monitor.scale_factor());
    let raw_bounds = RectPx {
        x: monitor.position().x,
        y: monitor.position().y,
        width: monitor.size().width,
        height: monitor.size().height,
    };
    let raw_work = RectPx {
        x: monitor.work_area().position.x,
        y: monitor.work_area().position.y,
        width: monitor.work_area().size.width,
        height: monitor.work_area().size.height,
    };

    if USE_LOGICAL_DESKTOP_COORDS {
        MonitorGeometryInput {
            bounds: physical_to_logical_rect(raw_bounds, scale),
            work_area: physical_to_logical_rect(raw_work, scale),
            scale_factor: scale,
            is_primary,
        }
    } else {
        MonitorGeometryInput {
            bounds: raw_bounds,
            work_area: raw_work,
            scale_factor: scale,
            is_primary,
        }
    }
}

fn same_monitor(a: &Monitor, b: &Monitor) -> bool {
    a.position().x == b.position().x
        && a.position().y == b.position().y
        && a.size().width == b.size().width
        && a.size().height == b.size().height
}

/// Measure window decoration frame insets in the active coordinate unit (`(0, 0)` when frameless).
pub fn estimate_frame_insets(window: &WebviewWindow, frameless: bool) -> (u32, u32) {
    if frameless {
        return (0, 0);
    }
    let Ok(outer) = window.outer_size() else {
        return (0, 0);
    };
    let Ok(inner) = window.inner_size() else {
        return (0, 0);
    };
    let scale = if USE_LOGICAL_DESKTOP_COORDS {
        sanitize_scale_factor(window.scale_factor().unwrap_or(1.0))
    } else {
        1.0
    };
    let dx = ((outer.width.saturating_sub(inner.width) as f64) / scale).round() as u32;
    let dy = ((outer.height.saturating_sub(inner.height) as f64) / scale).round() as u32;
    (
        dx.min(MAX_REASONABLE_FRAME_INSET),
        dy.min(MAX_REASONABLE_FRAME_INSET),
    )
}

fn collect_monitor_geometries(
    app: &AppHandle,
    window: &WebviewWindow,
) -> Option<(Vec<MonitorGeometryInput>, Option<usize>, f64)> {
    let monitors = app.available_monitors().ok()?;
    if monitors.is_empty() {
        return None;
    }

    let primary = app.primary_monitor().ok().flatten();
    let current = window.current_monitor().ok().flatten();
    let primary_scale = primary
        .as_ref()
        .map(|m| sanitize_scale_factor(m.scale_factor()))
        .unwrap_or_else(|| sanitize_scale_factor(monitors[0].scale_factor()));

    let inputs: Vec<MonitorGeometryInput> = monitors
        .iter()
        .map(|m| {
            let is_primary = primary.as_ref().is_some_and(|p| same_monitor(m, p));
            monitor_to_input(m, is_primary)
        })
        .collect();

    let current_idx = current
        .as_ref()
        .and_then(|c| monitors.iter().position(|m| same_monitor(m, c)));

    Some((inputs, current_idx, primary_scale))
}

/// Resolve the edge-docked window placement on the monitor currently containing the cursor
/// (falling back to the window's current monitor or the primary monitor).
pub fn compute_target_edge_placement(
    app: &AppHandle,
    window: &WebviewWindow,
    edge: EdgeDirection,
    size_percent: u8,
    frameless: bool,
) -> Option<EdgeWindowPlacement> {
    let (inputs, current_idx, primary_scale) = collect_monitor_geometries(app, window)?;

    let cursor = app.cursor_position().ok().map(|pos| {
        normalize_cursor_for_monitors(pos.x, pos.y, primary_scale, USE_LOGICAL_DESKTOP_COORDS)
    });

    let target_idx = select_monitor_index(&inputs, cursor, current_idx)?;
    let target = inputs[target_idx];
    let frame_insets = estimate_frame_insets(window, frameless);

    Some(compute_edge_drawer_placement(
        target.work_area,
        target.scale_factor,
        edge,
        size_percent,
        frame_insets,
        USE_LOGICAL_DESKTOP_COORDS,
    ))
}

/// Recompute edge-docked placement during an active resize on the window's current monitor
/// (never using cursor position, so dragging across monitor boundaries never teleports).
pub fn compute_target_edge_resize_placement(
    app: &AppHandle,
    window: &WebviewWindow,
    edge: EdgeDirection,
    size_px: Option<f64>,
    size_percent: Option<u8>,
    frameless: bool,
) -> Option<EdgeResizePlacement> {
    let (inputs, current_idx, _) = collect_monitor_geometries(app, window)?;
    let target_idx = select_monitor_index(&inputs, None, current_idx)?;
    let target = inputs[target_idx];
    let frame_insets = estimate_frame_insets(window, frameless);

    if let Some(px) = size_px {
        Some(compute_edge_drawer_resize_from_px(
            target.work_area,
            target.scale_factor,
            edge,
            px,
            frame_insets,
            USE_LOGICAL_DESKTOP_COORDS,
        ))
    } else {
        size_percent.map(|pct| {
            compute_edge_drawer_resize_from_percent(
                target.work_area,
                target.scale_factor,
                edge,
                pct,
                frame_insets,
                USE_LOGICAL_DESKTOP_COORDS,
            )
        })
    }
}

/// Snapshot current regular window position & inner size before entering edge drawer mode.
pub fn capture_window_snapshot(window: &WebviewWindow) -> Option<WindowGeometrySnapshot> {
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    if size.width == 0 || size.height == 0 {
        return None;
    }
    if USE_LOGICAL_DESKTOP_COORDS {
        let scale = sanitize_scale_factor(window.scale_factor().unwrap_or(1.0));
        let logical_pos = pos.to_logical::<f64>(scale);
        let logical_size = size.to_logical::<f64>(scale);
        Some(WindowGeometrySnapshot {
            x: logical_pos.x.round() as i32,
            y: logical_pos.y.round() as i32,
            width: logical_size.width.round().max(1.0) as u32,
            height: logical_size.height.round().max(1.0) as u32,
            is_logical: true,
        })
    } else {
        Some(WindowGeometrySnapshot {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            is_logical: false,
        })
    }
}

fn set_window_rect(
    window: &WebviewWindow,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    is_logical: bool,
) {
    if is_logical {
        let pos = Position::Logical(LogicalPosition::new(f64::from(x), f64::from(y)));
        let size = Size::Logical(LogicalSize::new(f64::from(width), f64::from(height)));
        let _ = window.set_position(pos);
        let _ = window.set_size(size);
        let _ = window.set_position(pos);
    } else {
        // Position first so cross-monitor DPI shifts settle before applying target physical size
        let pos = Position::Physical(PhysicalPosition::new(x, y));
        let size = Size::Physical(PhysicalSize::new(width, height));
        let _ = window.set_position(pos);
        let _ = window.set_size(size);
        let _ = window.set_position(pos);
    }
}

pub fn apply_edge_window_placement(
    window: &WebviewWindow,
    placement: EdgeWindowPlacement,
    #[allow(unused_variables)] keep_locked: bool,
) {
    #[cfg(target_os = "macos")]
    {
        let win_clone = window.clone();
        let dispatch_res = window.app_handle().run_on_main_thread(move || {
            if let (Ok(ptr), Ok(cur_pos)) = (win_clone.ns_window(), win_clone.outer_position()) {
                if !ptr.is_null() {
                    // SAFETY: executed on macOS AppKit main thread with live NSWindow pointer from Tauri
                    let ns_window = unsafe { &*(ptr.cast::<objc2_app_kit::NSWindow>()) };
                    let scale = sanitize_scale_factor(win_clone.scale_factor().unwrap_or(1.0));
                    let cur_top_left = cur_pos.to_logical::<f64>(scale);
                    let cur_frame = ns_window.frame();
                    let main_screen_h =
                        (cur_top_left.y + cur_frame.origin.y + cur_frame.size.height).round();
                    let mut next_frame = cur_frame;
                    next_frame.origin.x = f64::from(placement.x);
                    next_frame.size.width = f64::from(placement.outer_width);
                    next_frame.size.height = f64::from(placement.outer_height);
                    next_frame.origin.y =
                        main_screen_h - f64::from(placement.y) - f64::from(placement.outer_height);
                    ns_window.setFrame_display(next_frame, true);
                    return;
                }
            }
            set_window_rect(
                &win_clone,
                placement.x,
                placement.y,
                placement.inner_width,
                placement.inner_height,
                placement.is_logical,
            );
        });
        if dispatch_res.is_ok() {
            return;
        }
    }

    #[cfg(target_os = "linux")]
    if keep_locked {
        let _ = window.set_resizable(true);
        set_window_rect(
            window,
            placement.x,
            placement.y,
            placement.inner_width,
            placement.inner_height,
            placement.is_logical,
        );
        let _ = window.set_resizable(false);
        return;
    }

    set_window_rect(
        window,
        placement.x,
        placement.y,
        placement.inner_width,
        placement.inner_height,
        placement.is_logical,
    );
}

#[cfg(not(target_os = "macos"))]
pub fn window_drifted_from_placement(
    window: &WebviewWindow,
    expected: EdgeWindowPlacement,
) -> bool {
    const DRIFT_TOLERANCE_PX: i32 = 2;
    let Some(actual) = capture_window_snapshot(window) else {
        return false;
    };
    (actual.x - expected.x).abs() > DRIFT_TOLERANCE_PX
        || (actual.y - expected.y).abs() > DRIFT_TOLERANCE_PX
        || (actual.width as i32 - expected.inner_width as i32).abs() > DRIFT_TOLERANCE_PX
        || (actual.height as i32 - expected.inner_height as i32).abs() > DRIFT_TOLERANCE_PX
}

pub fn restore_window_snapshot(window: &WebviewWindow, snapshot: WindowGeometrySnapshot) {
    set_window_rect(
        window,
        snapshot.x,
        snapshot.y,
        snapshot.width,
        snapshot.height,
        snapshot.is_logical,
    );
}

/// Lock or unlock native window borders, maximize action, and native macOS dragging.
pub fn set_edge_window_locked(window: &WebviewWindow, locked: bool) {
    let _ = window.set_resizable(!locked);
    let _ = window.set_maximizable(!locked);

    #[cfg(target_os = "macos")]
    {
        let win_clone = window.clone();
        let _ = window.app_handle().run_on_main_thread(move || {
            if let Ok(ptr) = win_clone.ns_window() {
                if !ptr.is_null() {
                    // SAFETY: executed on macOS AppKit main thread with live NSWindow pointer from Tauri
                    let ns_window = unsafe { &*(ptr.cast::<objc2_app_kit::NSWindow>()) };
                    ns_window.setMovable(!locked);
                    ns_window.setMovableByWindowBackground(false);
                }
            }
        });
    }
}

/// Configure workspace/Space behavior so edge drawers follow across virtual desktops
/// and macOS fullscreen Spaces without jumping back to Desktop 1.
pub fn configure_edge_workspace_behavior(window: &WebviewWindow, edge_active: bool) {
    let _ = window.set_visible_on_all_workspaces(edge_active);

    #[cfg(target_os = "macos")]
    {
        let win_clone = window.clone();
        let _ = window.app_handle().run_on_main_thread(move || {
            if let Ok(ptr) = win_clone.ns_window() {
                if !ptr.is_null() {
                    // SAFETY: executed on macOS AppKit main thread with live NSWindow pointer from Tauri
                    let ns_window = unsafe { &*(ptr.cast::<objc2_app_kit::NSWindow>()) };
                    let mut behavior = ns_window.collectionBehavior();
                    if edge_active {
                        behavior
                            .remove(objc2_app_kit::NSWindowCollectionBehavior::FullScreenPrimary);
                        behavior
                            .remove(objc2_app_kit::NSWindowCollectionBehavior::MoveToActiveSpace);
                        behavior.insert(
                            objc2_app_kit::NSWindowCollectionBehavior::CanJoinAllSpaces
                                | objc2_app_kit::NSWindowCollectionBehavior::FullScreenAuxiliary,
                        );
                    } else {
                        behavior
                            .remove(objc2_app_kit::NSWindowCollectionBehavior::FullScreenAuxiliary);
                        behavior
                            .remove(objc2_app_kit::NSWindowCollectionBehavior::CanJoinAllSpaces);
                    }
                    ns_window.setCollectionBehavior(behavior);
                }
            }
        });
    }
}

fn current_platform_name() -> String {
    std::env::consts::OS.to_string()
}

#[cfg(not(target_os = "macos"))]
fn map_tauri_permission_state(
    state: tauri::plugin::PermissionState,
) -> OsNotificationPermissionState {
    match state {
        tauri::plugin::PermissionState::Granted => OsNotificationPermissionState::Granted,
        tauri::plugin::PermissionState::Denied => OsNotificationPermissionState::Denied,
        tauri::plugin::PermissionState::Prompt
        | tauri::plugin::PermissionState::PromptWithRationale => {
            OsNotificationPermissionState::Prompt
        }
    }
}

#[cfg(target_os = "macos")]
fn is_macos_app_bundle() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let path_str = exe.to_string_lossy();
    path_str.contains(".app/Contents/MacOS/")
}

#[cfg(target_os = "macos")]
async fn macos_bundle_check_notification_permission() -> Option<OsNotificationPermissionState> {
    use block2::RcBlock;
    use objc2_user_notifications::{
        UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter,
    };
    use std::ptr::NonNull;
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;
    use tokio::sync::oneshot;

    if !is_macos_app_bundle() {
        return None;
    }

    let (tx, rx) = oneshot::channel::<OsNotificationPermissionState>();
    {
        let tx_slot = Arc::new(StdMutex::new(Some(tx)));
        let block = RcBlock::new(move |settings_ptr: NonNull<UNNotificationSettings>| {
            // SAFETY: macOS UserNotifications passes a valid non-null UNNotificationSettings pointer
            // for the duration of the completion handler invocation.
            let status = unsafe { settings_ptr.as_ref().authorizationStatus() };
            let mapped = match status {
                UNAuthorizationStatus::Authorized
                | UNAuthorizationStatus::Provisional
                | UNAuthorizationStatus::Ephemeral => OsNotificationPermissionState::Granted,
                UNAuthorizationStatus::Denied => OsNotificationPermissionState::Denied,
                UNAuthorizationStatus::NotDetermined => OsNotificationPermissionState::Prompt,
                _ => OsNotificationPermissionState::Unknown,
            };
            if let Ok(mut guard) = tx_slot.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(mapped);
                }
            }
        });

        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.getNotificationSettingsWithCompletionHandler(&block);
    }

    tokio::time::timeout(Duration::from_secs(3), rx)
        .await
        .ok()
        .and_then(Result::ok)
}

#[cfg(target_os = "macos")]
async fn macos_bundle_request_notification_permission() -> Option<OsNotificationPermissionState> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::NSError;
    use objc2_user_notifications::{UNAuthorizationOptions, UNUserNotificationCenter};
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;
    use tokio::sync::oneshot;

    if !is_macos_app_bundle() {
        return None;
    }

    let (tx, rx) = oneshot::channel::<bool>();
    {
        let tx_slot = Arc::new(StdMutex::new(Some(tx)));
        let block = RcBlock::new(move |granted: Bool, _err: *mut NSError| {
            if let Ok(mut guard) = tx_slot.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(granted.as_bool());
                }
            }
        });

        let center = UNUserNotificationCenter::currentNotificationCenter();
        let options = UNAuthorizationOptions::Alert
            | UNAuthorizationOptions::Sound
            | UNAuthorizationOptions::Badge;
        center.requestAuthorizationWithOptions_completionHandler(options, &block);
    }

    match tokio::time::timeout(Duration::from_secs(30), rx).await {
        Ok(Ok(true)) => Some(OsNotificationPermissionState::Granted),
        Ok(Ok(false)) => macos_bundle_check_notification_permission()
            .await
            .or(Some(OsNotificationPermissionState::Denied)),
        _ => macos_bundle_check_notification_permission().await,
    }
}

/// Cross-platform OS notification permission check.
pub async fn check_os_notification_permission(app: &AppHandle) -> OsNotificationPermissionInfo {
    let platform = current_platform_name();
    let plugin_available = app
        .try_state::<tauri_plugin_notification::Notification<tauri::Wry>>()
        .is_some();

    if !plugin_available {
        return OsNotificationPermissionInfo {
            state: OsNotificationPermissionState::Unknown,
            plugin_available: false,
            platform,
            detail: Some("notification_plugin_unavailable".into()),
        };
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(bundle_state) = macos_bundle_check_notification_permission().await {
            return OsNotificationPermissionInfo {
                state: bundle_state,
                plugin_available: true,
                platform,
                detail: None,
            };
        }
        OsNotificationPermissionInfo {
            state: OsNotificationPermissionState::Unknown,
            plugin_available: true,
            platform,
            detail: Some("macos_unbundled_dev".into()),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_notification::NotificationExt;
        match app.notification().permission_state() {
            Ok(state) => OsNotificationPermissionInfo {
                state: map_tauri_permission_state(state),
                plugin_available: true,
                platform,
                detail: None,
            },
            Err(err) => OsNotificationPermissionInfo {
                state: OsNotificationPermissionState::Unknown,
                plugin_available: true,
                platform,
                detail: Some(err.to_string()),
            },
        }
    }
}

/// Cross-platform OS notification permission request.
pub async fn request_os_notification_permission(app: &AppHandle) -> OsNotificationPermissionInfo {
    let platform = current_platform_name();
    let plugin_available = app
        .try_state::<tauri_plugin_notification::Notification<tauri::Wry>>()
        .is_some();

    if !plugin_available {
        return OsNotificationPermissionInfo {
            state: OsNotificationPermissionState::Unknown,
            plugin_available: false,
            platform,
            detail: Some("notification_plugin_unavailable".into()),
        };
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(bundle_state) = macos_bundle_request_notification_permission().await {
            return OsNotificationPermissionInfo {
                state: bundle_state,
                plugin_available: true,
                platform,
                detail: None,
            };
        }
        OsNotificationPermissionInfo {
            state: OsNotificationPermissionState::Unknown,
            plugin_available: true,
            platform,
            detail: Some("macos_unbundled_dev".into()),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_notification::NotificationExt;
        match app.notification().request_permission() {
            Ok(state) => OsNotificationPermissionInfo {
                state: map_tauri_permission_state(state),
                plugin_available: true,
                platform,
                detail: None,
            },
            Err(err) => OsNotificationPermissionInfo {
                state: OsNotificationPermissionState::Unknown,
                plugin_available: true,
                platform,
                detail: Some(err.to_string()),
            },
        }
    }
}

const MAX_EXTERNAL_URL_BYTES: usize = 8192;

/// Validate and normalize an external URL against the strict scheme whitelist
/// (`http`, `https`, `mailto`), rejecting empty values, control characters, and unsafe schemes.
pub fn validate_external_url(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("External URL must not contain control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("External URL must not be empty".to_string());
    }
    if trimmed.len() > MAX_EXTERNAL_URL_BYTES {
        return Err("External URL exceeds maximum allowed length".to_string());
    }

    let parsed = url::Url::parse(trimmed).map_err(|e| format!("Invalid external URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {
            let prefix = format!("{}://", parsed.scheme());
            let rest = trimmed
                .get(..prefix.len())
                .filter(|head| head.eq_ignore_ascii_case(&prefix))
                .map(|_| &trimmed[prefix.len()..]);
            if rest.is_none_or(|r| r.starts_with('/') || r.starts_with('\\')) {
                return Err("External HTTP(S) URL must use explicit :// authority".to_string());
            }
            if parsed.host_str().is_none_or(str::is_empty) {
                return Err("External HTTP(S) URL must include a valid host".to_string());
            }
        }
        "mailto" => {
            if parsed.path().trim().is_empty() {
                return Err("External mailto URL must include a recipient".to_string());
            }
        }
        scheme => {
            return Err(format!("Disallowed external URL scheme: {scheme}"));
        }
    }

    let normalized = parsed.to_string();
    if normalized.chars().any(char::is_control) {
        return Err("Normalized external URL contains control characters".to_string());
    }
    Ok(normalized)
}

#[cfg(target_os = "windows")]
fn open_external_url_windows(url: &str) -> Result<(), String> {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    const SW_SHOWNORMAL: i32 = 1;
    let operation: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();

    // SAFETY: `operation` and `target` are valid NUL-terminated UTF-16 buffers that outlive
    // the ShellExecuteW call, and null pointers are valid for optional parameters.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };

    if result <= 32 {
        return Err(format!(
            "Failed to open external URL via ShellExecuteW (code {result})"
        ));
    }
    Ok(())
}

/// Open a validated external URL (`http`, `https`, or `mailto`) in the system default handler
/// without invoking any command shell.
pub fn open_external_url(raw: &str) -> Result<(), String> {
    let validated = validate_external_url(raw)?;

    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};
        let status = Command::new("open")
            .arg("--")
            .arg(&validated)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Failed to launch system browser: {e}"))?;
        if !status.success() {
            return Err(format!(
                "System browser launcher exited with status {status}"
            ));
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        open_external_url_windows(&validated)
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::process::{Command, Stdio};
        let mut child = Command::new("xdg-open")
            .arg(&validated)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to launch system browser via xdg-open: {e}"))?;
        let _ = std::thread::Builder::new()
            .name("pulse-hub-xdg-open-reap".into())
            .spawn(move || {
                let _ = child.wait();
            });
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
    {
        let _ = validated;
        Err("Opening external URLs is not supported on this platform".to_string())
    }
}

/// Reveal a local file in the OS file manager without invoking a command shell.
pub fn reveal_file_in_file_manager(path: &std::path::Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("Target file does not exist".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};
        let status = Command::new("open")
            .arg("-R")
            .arg("--")
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Failed to reveal file in Finder: {e}"))?;
        if !status.success() {
            return Err(format!("Finder reveal exited with status {status}"));
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        use std::process::{Command, Stdio};
        let mut cmd = Command::new("explorer");
        cmd.arg(format!("/select,{}", path.display()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to reveal file in Explorer: {e}"))?;
        let _ = std::thread::Builder::new()
            .name("pulse-hub-explorer-reap".into())
            .spawn(move || {
                let _ = child.wait();
            });
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::process::{Command, Stdio};
        let parent = path
            .parent()
            .ok_or_else(|| "Exported media file has no parent directory".to_string())?;
        let mut child = Command::new("xdg-open")
            .arg(parent)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to open export folder via xdg-open: {e}"))?;
        let _ = std::thread::Builder::new()
            .name("pulse-hub-xdg-open-export-reap".into())
            .spawn(move || {
                let _ = child.wait();
            });
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
    {
        let _ = path;
        Err("Revealing exported files is not supported on this platform".to_string())
    }
}

fn build_file_dialog(
    app: &AppHandle,
    title: Option<&str>,
    default_path: Option<&str>,
    fallback_dir: Option<&std::path::Path>,
) -> Result<tauri_plugin_dialog::FileDialogBuilder<tauri::Wry>, String> {
    use tauri_plugin_dialog::DialogExt;
    if app
        .try_state::<tauri_plugin_dialog::Dialog<tauri::Wry>>()
        .is_none()
    {
        return Err("system file picker is unavailable".to_string());
    }
    let mut builder = app.dialog().file();
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        builder = builder.set_title(t);
    }
    if let Some(raw_dir) = default_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = std::path::PathBuf::from(core_bus::expand_tilde_path(raw_dir));
        if p.is_dir() {
            builder = builder.set_directory(p);
        }
    } else if let Some(fallback) = fallback_dir {
        if fallback.is_dir() {
            builder = builder.set_directory(fallback);
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        builder = builder.set_parent(&window);
    }
    Ok(builder)
}

pub async fn pick_folder_dialog(
    app: &AppHandle,
    title: Option<&str>,
    default_path: Option<&str>,
    fallback_dir: Option<&std::path::Path>,
) -> Result<Option<String>, String> {
    let builder = build_file_dialog(app, title, default_path, fallback_dir)
        .map_err(|_| "system folder picker is unavailable".to_string())?;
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

pub async fn pick_files_dialog(
    app: &AppHandle,
    title: Option<&str>,
    default_path: Option<&str>,
) -> Result<Vec<std::path::PathBuf>, String> {
    let builder = build_file_dialog(app, title, default_path, None)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_files(move |selected| {
        let resolved = selected
            .unwrap_or_default()
            .into_iter()
            .filter_map(|fp| fp.into_path().ok())
            .collect();
        let _ = tx.send(resolved);
    });
    rx.await
        .map_err(|_| "file picker closed unexpectedly".to_string())
}
