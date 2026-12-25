use super::window_state::load_or_default_settings;
use crate::edge_geometry::{
    normalize_cursor_for_monitors, physical_to_logical_rect, sanitize_scale_factor,
    select_monitor_index, MonitorGeometryInput, RectPx,
};
use crate::state::AppContext;
use agent_workspace::{sanitize_clipboard_text_preview, QuickCaptureService};
use core_bus::EventBus;
use hub_contracts::desktop::{
    QUICK_CAPTURE_WINDOW_HEIGHT, QUICK_CAPTURE_WINDOW_LABEL, QUICK_CAPTURE_WINDOW_WIDTH,
};
use hub_contracts::ipc::{QuickCaptureAttachmentPreview, QuickCaptureClipboardSnapshot};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Instant;
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, PhysicalPosition, Position, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};
use tracing::warn;
use uuid::Uuid;

pub const QUICK_CAPTURE_BLUR_GRACE_MS: u128 = 250;
pub const QUICK_CAPTURE_OPENED_EVENT: &str = "quick-capture-opened";
pub const QUICK_CAPTURE_CLIPBOARD_EVENT: &str = "quick-capture-clipboard";
pub const QUICK_CAPTURE_WINDOW_URL: &str = "index.html?window=quick-capture";

#[cfg(target_os = "macos")]
const USE_LOGICAL_DESKTOP_COORDS: bool = true;
#[cfg(not(target_os = "macos"))]
const USE_LOGICAL_DESKTOP_COORDS: bool = false;

/// Pure decision helper determining whether Quick Capture blur should auto-hide the window.
pub fn should_auto_hide_quick_capture_on_blur(
    focused: bool,
    screenshot_in_progress: bool,
    elapsed_since_summon_ms: u128,
) -> bool {
    !focused && !screenshot_in_progress && elapsed_since_summon_ms >= QUICK_CAPTURE_BLUR_GRACE_MS
}

/// Pure helper computing upper-center floating placement inside a monitor work area.
pub fn compute_quick_capture_position(
    work_area: RectPx,
    scale_factor: f64,
    win_width_logical: u32,
    win_height_logical: u32,
    use_logical_coords: bool,
) -> (i32, i32) {
    let scale = if use_logical_coords {
        1.0
    } else {
        sanitize_scale_factor(scale_factor)
    };
    let win_w = (f64::from(win_width_logical) * scale).round() as i32;
    let win_h = (f64::from(win_height_logical) * scale).round() as i32;
    let x = work_area.x + (work_area.width as i32 - win_w) / 2;
    let upper_margin = ((work_area.height as f64) * 0.22).round() as i32;
    let max_y = (work_area.y + work_area.height as i32 - win_h).max(work_area.y);
    let y = (work_area.y + upper_margin).clamp(work_area.y, max_y);
    (x, y)
}

struct TempFileGuard {
    path: PathBuf,
}

impl TempFileGuard {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn new(path: PathBuf) -> Self {
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn position_quick_capture_window(app: &AppHandle, window: &WebviewWindow) {
    let Ok(monitors) = app.available_monitors() else {
        let _ = window.center();
        return;
    };
    if monitors.is_empty() {
        let _ = window.center();
        return;
    }
    let primary = app.primary_monitor().ok().flatten();
    let primary_scale = primary
        .as_ref()
        .map(|m| sanitize_scale_factor(m.scale_factor()))
        .unwrap_or_else(|| sanitize_scale_factor(monitors[0].scale_factor()));
    let inputs: Vec<MonitorGeometryInput> = monitors
        .iter()
        .map(|m| {
            let scale = sanitize_scale_factor(m.scale_factor());
            let bounds = RectPx {
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
            };
            let work_area = RectPx {
                x: m.work_area().position.x,
                y: m.work_area().position.y,
                width: m.work_area().size.width,
                height: m.work_area().size.height,
            };
            let is_primary = primary.as_ref().is_some_and(|p| {
                p.position().x == m.position().x
                    && p.position().y == m.position().y
                    && p.size().width == m.size().width
                    && p.size().height == m.size().height
            });
            if USE_LOGICAL_DESKTOP_COORDS {
                MonitorGeometryInput {
                    bounds: physical_to_logical_rect(bounds, scale),
                    work_area: physical_to_logical_rect(work_area, scale),
                    scale_factor: scale,
                    is_primary,
                }
            } else {
                MonitorGeometryInput {
                    bounds,
                    work_area,
                    scale_factor: scale,
                    is_primary,
                }
            }
        })
        .collect();
    let cursor = app.cursor_position().ok().map(|pos| {
        normalize_cursor_for_monitors(pos.x, pos.y, primary_scale, USE_LOGICAL_DESKTOP_COORDS)
    });
    let Some(idx) = select_monitor_index(&inputs, cursor, None) else {
        let _ = window.center();
        return;
    };
    let target = inputs[idx];
    let (x, y) = compute_quick_capture_position(
        target.work_area,
        target.scale_factor,
        QUICK_CAPTURE_WINDOW_WIDTH,
        QUICK_CAPTURE_WINDOW_HEIGHT,
        USE_LOGICAL_DESKTOP_COORDS,
    );
    let pos = if USE_LOGICAL_DESKTOP_COORDS {
        Position::Logical(LogicalPosition::new(f64::from(x), f64::from(y)))
    } else {
        Position::Physical(PhysicalPosition::new(x, y))
    };
    let _ = window.set_position(pos);
}

fn ensure_quick_capture_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        return Ok(existing);
    }
    let window = WebviewWindowBuilder::new(
        app,
        QUICK_CAPTURE_WINDOW_LABEL,
        WebviewUrl::App(QUICK_CAPTURE_WINDOW_URL.into()),
    )
    .title("Pulse Hub Quick Capture")
    .inner_size(
        f64::from(QUICK_CAPTURE_WINDOW_WIDTH),
        f64::from(QUICK_CAPTURE_WINDOW_HEIGHT),
    )
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .shadow(true)
    .build()
    .map_err(|e| format!("failed to build quick-capture window: {e}"))?;
    let _ = window.set_visible_on_all_workspaces(true);
    Ok(window)
}

/// Strictly one-shot clipboard read invoked ONLY when the user explicitly triggers
/// Quick Capture (hotkey, tray action, or explicit refresh button).
/// There is intentionally NO background polling, timer, or clipboard listener anywhere.
pub fn read_clipboard_once(quick_capture: &QuickCaptureService) -> QuickCaptureClipboardSnapshot {
    let text = read_clipboard_text_once().and_then(|raw| sanitize_clipboard_text_preview(&raw));
    let image = read_clipboard_png_once().and_then(|bytes| {
        if bytes.is_empty() {
            return None;
        }
        quick_capture
            .save_clipboard_image(&bytes, "clipboard.png", "image/png")
            .ok()
    });
    QuickCaptureClipboardSnapshot {
        text,
        image,
        captured_at: EventBus::now_ms(),
    }
}

pub fn take_pending_clipboard_snapshot(ctx: &AppContext) -> Option<QuickCaptureClipboardSnapshot> {
    ctx.quick_capture_state
        .lock()
        .ok()
        .and_then(|mut guard| guard.pending_clipboard.take())
}

pub fn trigger_quick_capture(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = load_or_default_settings(&ctx);
    let _ = settings;

    let main_hidden = ctx.bus.is_window_hidden()
        || app
            .get_webview_window("main")
            .is_some_and(|w| !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false));

    let Ok(window) = ensure_quick_capture_window(app) else {
        warn!("quick-capture window could not be created");
        return;
    };

    if let Ok(mut guard) = ctx.quick_capture_state.lock() {
        guard.last_summon_at = Some(Instant::now());
        guard.screenshot_in_progress = false;
        guard.should_yield_app_focus = main_hidden;
        guard.pending_clipboard = None;
    }

    position_quick_capture_window(app, &window);
    let _ = window.show();
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    let _ = app.emit_to(QUICK_CAPTURE_WINDOW_LABEL, QUICK_CAPTURE_OPENED_EVENT, true);

    // Read clipboard asynchronously once AFTER showing the window so summon latency stays < 300ms.
    let qc_service = ctx.services.quick_capture.clone();
    let qc_state = ctx.quick_capture_state.clone();
    let app_handle = app.clone();
    let _ = ctx.bus.spawn_source(async move {
        let res = tokio::task::spawn_blocking(move || read_clipboard_once(&qc_service)).await;
        if let Ok(snapshot) = res {
            if let Ok(mut guard) = qc_state.lock() {
                guard.pending_clipboard = Some(snapshot.clone());
            }
            let _ = app_handle.emit_to(
                QUICK_CAPTURE_WINDOW_LABEL,
                QUICK_CAPTURE_CLIPBOARD_EVENT,
                &snapshot,
            );
        }
    });
}

fn yield_app_focus_if_main_hidden(app: &AppHandle, should_yield: bool) {
    #[cfg(target_os = "macos")]
    {
        if !should_yield {
            return;
        }
        let ctx = app.state::<AppContext>();
        if !ctx.bus.is_window_hidden() {
            return;
        }
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            // SAFETY: called on macOS AppKit main thread inside Tauri event loop.
            let mtm = unsafe { objc2::MainThreadMarker::new_unchecked() };
            let ns_app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            ns_app.hide(None);
            let _ = app_clone;
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, should_yield);
}

pub fn hide_quick_capture_window(app: &AppHandle, restore_focus: bool) {
    let ctx = app.state::<AppContext>();
    let should_yield = ctx
        .quick_capture_state
        .lock()
        .ok()
        .map(|mut guard| {
            guard.screenshot_in_progress = false;
            guard.pending_clipboard = None;
            let yield_flag = guard.should_yield_app_focus;
            guard.should_yield_app_focus = false;
            yield_flag
        })
        .unwrap_or(false);

    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        let _ = window.hide();
    }
    if restore_focus {
        yield_app_focus_if_main_hidden(app, should_yield);
    }
}

pub fn close_quick_capture_window_for_quit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        let _ = window.destroy();
    }
}

pub fn handle_quick_capture_focus_change(app: &AppHandle, focused: bool) {
    let ctx = app.state::<AppContext>();
    if ctx.quitting.load(Ordering::SeqCst) {
        return;
    }
    let (screenshot_in_progress, elapsed_ms) = match ctx.quick_capture_state.lock() {
        Ok(guard) => (
            guard.screenshot_in_progress,
            guard
                .last_summon_at
                .map(|t| t.elapsed().as_millis())
                .unwrap_or(u128::MAX),
        ),
        Err(_) => return,
    };
    if should_auto_hide_quick_capture_on_blur(focused, screenshot_in_progress, elapsed_ms) {
        hide_quick_capture_window(app, false);
    }
}

/// Capture an interactive region screenshot on demand, save it into `acp-attachments/quick-capture/`,
/// and restore the Quick Capture window afterwards.
pub async fn capture_region_screenshot(
    app: &AppHandle,
    quick_capture: &QuickCaptureService,
) -> Result<Option<QuickCaptureAttachmentPreview>, String> {
    let ctx = app.state::<AppContext>();
    if let Ok(mut guard) = ctx.quick_capture_state.lock() {
        guard.screenshot_in_progress = true;
    }
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        let _ = window.hide();
    }

    let capture_res = tokio::task::spawn_blocking(run_native_region_screenshot)
        .await
        .map_err(|e| format!("screenshot task failed: {e}"))?;

    if let Ok(mut guard) = ctx.quick_capture_state.lock() {
        guard.screenshot_in_progress = false;
        guard.last_summon_at = Some(Instant::now());
    }
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
    }

    let Some(temp_guard) = capture_res? else {
        return Ok(None);
    };
    let saved = quick_capture
        .save_screenshot_file(temp_guard.path())
        .map_err(|e| e.to_string())?;
    Ok(Some(saved))
}

#[cfg(target_os = "macos")]
fn read_clipboard_text_once() -> Option<String> {
    use std::process::{Command, Stdio};
    let out = Command::new("/usr/bin/pbpaste")
        .env("LC_CTYPE", "UTF-8")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

#[cfg(target_os = "macos")]
fn read_clipboard_png_once() -> Option<Vec<u8>> {
    use std::process::{Command, Stdio};
    let temp_path =
        std::env::temp_dir().join(format!("pulse-hub-qc-clip-{}.png", Uuid::new_v4().simple()));
    let guard = TempFileGuard::new(temp_path);
    let script = r#"on run argv
  set outPath to item 1 of argv
  try
    set imgData to the clipboard as «class PNGf»
    set f to open for access POSIX file outPath with write permission
    set eof f to 0
    write imgData to f
    close access f
    return "ok"
  on error
    try
      close access POSIX file outPath
    end try
    return "none"
  end try
end run"#;
    let out = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .arg(guard.path())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let status_text = String::from_utf8_lossy(&out.stdout);
    if status_text.trim() != "ok" {
        return None;
    }
    std::fs::read(guard.path()).ok().filter(|b| !b.is_empty())
}

#[cfg(target_os = "windows")]
fn read_clipboard_text_once() -> Option<String> {
    use std::ffi::c_void;
    const CF_UNICODETEXT: u32 = 13;

    #[link(name = "user32")]
    extern "system" {
        fn IsClipboardFormatAvailable(format: u32) -> i32;
        fn OpenClipboard(hwnd_new_owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
    }

    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // SAFETY: paired with a successful OpenClipboard call.
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    // SAFETY: Win32 clipboard API calls with null owner HWND for read-only one-shot snapshot.
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return None;
        }
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return None;
        }
        let _guard = ClipboardGuard;
        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            return None;
        }
        let ptr = GlobalLock(handle) as *const u16;
        if ptr.is_null() {
            return None;
        }
        let mut len = 0usize;
        while *ptr.add(len) != 0 && len < 65_536 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        let _ = GlobalUnlock(handle);
        Some(text)
    }
}

#[cfg(target_os = "windows")]
fn read_clipboard_png_once() -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CF_BITMAP: u32 = 2;
    const CF_DIB: u32 = 8;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    #[link(name = "user32")]
    extern "system" {
        fn IsClipboardFormatAvailable(format: u32) -> i32;
    }

    // Fast Win32 availability check avoids spawning PowerShell when no image is on the clipboard.
    // SAFETY: read-only Win32 clipboard format probe.
    let has_image = unsafe {
        IsClipboardFormatAvailable(CF_BITMAP) != 0 || IsClipboardFormatAvailable(CF_DIB) != 0
    };
    if !has_image {
        return None;
    }

    let temp_path =
        std::env::temp_dir().join(format!("pulse-hub-qc-clip-{}.png", Uuid::new_v4().simple()));
    let guard = TempFileGuard::new(temp_path);
    let ps_script = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \
$img = [System.Windows.Forms.Clipboard]::GetImage(); \
if ($null -ne $img) { $img.Save($env:PULSE_HUB_QC_OUT, [System.Drawing.Imaging.ImageFormat]::Png); $img.Dispose(); 'ok' } else { 'none' }";
    let out = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-Command",
            ps_script,
        ])
        .env("PULSE_HUB_QC_OUT", guard.path())
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    if String::from_utf8_lossy(&out.stdout).trim() != "ok" {
        return None;
    }
    std::fs::read(guard.path()).ok().filter(|b| !b.is_empty())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_clipboard_text_once() -> Option<String> {
    use std::process::{Command, Stdio};
    for (bin, args) in [
        ("wl-paste", &["--no-newline"][..]),
        ("xclip", &["-selection", "clipboard", "-o"][..]),
    ] {
        if let Ok(out) = Command::new(bin)
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            if out.status.success() {
                return String::from_utf8(out.stdout).ok();
            }
        }
    }
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_clipboard_png_once() -> Option<Vec<u8>> {
    use std::process::{Command, Stdio};
    for (bin, args) in [
        ("wl-paste", &["--type", "image/png"][..]),
        (
            "xclip",
            &["-selection", "clipboard", "-t", "image/png", "-o"][..],
        ),
    ] {
        if let Ok(out) = Command::new(bin)
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            if out.status.success() && !out.stdout.is_empty() {
                return Some(out.stdout);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn run_native_region_screenshot() -> Result<Option<TempFileGuard>, String> {
    use std::process::{Command, Stdio};
    let temp_path =
        std::env::temp_dir().join(format!("pulse-hub-qc-shot-{}.png", Uuid::new_v4().simple()));
    let guard = TempFileGuard::new(temp_path);
    let status = Command::new("/usr/sbin/screencapture")
        .args(["-i", "-x"])
        .arg(guard.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("failed to launch screencapture: {e}"))?;
    if !status.success() || !guard.path().is_file() {
        return Ok(None);
    }
    let len = std::fs::metadata(guard.path())
        .map(|m| m.len())
        .unwrap_or(0);
    if len == 0 {
        return Ok(None);
    }
    Ok(Some(guard))
}

#[cfg(not(target_os = "macos"))]
fn run_native_region_screenshot() -> Result<Option<TempFileGuard>, String> {
    let _ = Uuid::new_v4();
    Err("unsupported_region_screenshot".to_string())
}
