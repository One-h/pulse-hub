use super::quick_capture::{
    compute_quick_capture_position, should_auto_hide_quick_capture_on_blur,
    QUICK_CAPTURE_BLUR_GRACE_MS,
};
use crate::edge_geometry::RectPx;
use hub_contracts::desktop::{
    DEFAULT_QUICK_CAPTURE_HOTKEY, QUICK_CAPTURE_WINDOW_HEIGHT, QUICK_CAPTURE_WINDOW_WIDTH,
};
use std::str::FromStr;
use tauri_plugin_global_shortcut::Shortcut;

#[test]
fn default_quick_capture_hotkey_parses_cross_platform() {
    let shortcut = Shortcut::from_str(DEFAULT_QUICK_CAPTURE_HOTKEY)
        .expect("default quick capture hotkey must parse");
    assert!(!shortcut.to_string().is_empty());
}

#[test]
fn quick_capture_position_centers_horizontally_in_upper_band() {
    let work_area = RectPx {
        x: 0,
        y: 25,
        width: 1440,
        height: 875,
    };
    let (x, y) = compute_quick_capture_position(
        work_area,
        2.0,
        QUICK_CAPTURE_WINDOW_WIDTH,
        QUICK_CAPTURE_WINDOW_HEIGHT,
        true,
    );
    assert_eq!(x, (1440 - QUICK_CAPTURE_WINDOW_WIDTH as i32) / 2);
    assert_eq!(y, 25 + ((875.0_f64 * 0.22).round() as i32));

    // Physical coordinate mode multiplies window dimensions by scale factor.
    let phys_area = RectPx {
        x: 1920,
        y: 0,
        width: 2880,
        height: 1750,
    };
    let (px, py) = compute_quick_capture_position(
        phys_area,
        1.5,
        QUICK_CAPTURE_WINDOW_WIDTH,
        QUICK_CAPTURE_WINDOW_HEIGHT,
        false,
    );
    let scaled_w = (f64::from(QUICK_CAPTURE_WINDOW_WIDTH) * 1.5).round() as i32;
    assert_eq!(px, 1920 + (2880 - scaled_w) / 2);
    assert_eq!(py, (1750.0_f64 * 0.22).round() as i32);
}

#[test]
fn quick_capture_blur_guard_respects_grace_window_and_screenshot_state() {
    // Focused window never hides.
    assert!(!should_auto_hide_quick_capture_on_blur(true, false, 10_000));
    // Active region screenshot suppresses blur auto-hide.
    assert!(!should_auto_hide_quick_capture_on_blur(false, true, 10_000));
    // Immediately after summon (inside grace window) suppresses spurious focus flicker.
    assert!(!should_auto_hide_quick_capture_on_blur(
        false,
        false,
        QUICK_CAPTURE_BLUR_GRACE_MS.saturating_sub(1)
    ));
    // Normal blur outside grace window hides cleanly.
    assert!(should_auto_hide_quick_capture_on_blur(
        false,
        false,
        QUICK_CAPTURE_BLUR_GRACE_MS
    ));
}

#[test]
fn quick_capture_module_has_no_background_clipboard_polling() {
    let source = include_str!("quick_capture.rs");
    for forbidden in [
        "tokio::time::interval",
        "std::thread::sleep",
        "setInterval",
        "clipboard_watcher",
        "NSPasteboard",
        "AddClipboardFormatListener",
    ] {
        assert!(
            !source.contains(forbidden),
            "quick_capture.rs must not contain background clipboard polling token: {forbidden}"
        );
    }
}
