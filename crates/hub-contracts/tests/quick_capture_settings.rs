use hub_contracts::desktop::{DesktopSettings, ResolvedLocale, DEFAULT_QUICK_CAPTURE_HOTKEY};
use hub_contracts::ipc::QuickCaptureMode;
use serde_json::json;

#[test]
fn desktop_settings_defaults_and_legacy_json_compat_for_quick_capture() {
    let defaults = DesktopSettings::default();
    assert!(defaults.quick_capture_hotkey_enabled);
    assert_eq!(defaults.quick_capture_hotkey, DEFAULT_QUICK_CAPTURE_HOTKEY);
    assert_eq!(defaults.quick_capture_hotkey, "Alt+Shift+P");
    assert_eq!(defaults.quick_capture_canvas_id, None);
    assert_eq!(defaults.quick_capture_engine, None);
    assert_eq!(defaults.quick_capture_cwd, None);

    // Legacy JSON lacking all Quick Capture fields must deserialize with safe defaults.
    let legacy = json!({
        "alwaysOnTop": true,
        "framelessGlass": false,
        "globalHotkey": "CommandOrControl+Shift+P",
        "closeToTray": true,
        "activeCanvasId": "default"
    });
    let parsed: DesktopSettings = serde_json::from_value(legacy).expect("deserialize legacy");
    assert!(parsed.quick_capture_hotkey_enabled);
    assert_eq!(parsed.quick_capture_hotkey, DEFAULT_QUICK_CAPTURE_HOTKEY);
    assert_eq!(parsed.quick_capture_canvas_id, None);
    assert_eq!(parsed.quick_capture_engine, None);
    assert_eq!(parsed.quick_capture_cwd, None);
}

#[test]
fn desktop_settings_normalizes_and_validates_quick_capture_fields() {
    let mut settings = DesktopSettings {
        quick_capture_hotkey: "  Alt+Shift+Space  ".to_string(),
        quick_capture_canvas_id: Some("  focus  ".to_string()),
        quick_capture_engine: Some("   ".to_string()),
        quick_capture_cwd: Some("  /tmp/project  ".to_string()),
        ..DesktopSettings::default()
    };

    let normalized = settings
        .clone()
        .normalized_with(|| ResolvedLocale::ZhCn)
        .expect("normalize");
    assert_eq!(normalized.quick_capture_hotkey, "Alt+Shift+Space");
    assert_eq!(normalized.quick_capture_canvas_id.as_deref(), Some("focus"));
    assert_eq!(normalized.quick_capture_engine, None);
    assert_eq!(
        normalized.quick_capture_cwd.as_deref(),
        Some("/tmp/project")
    );

    // Control characters in quickCaptureCwd are rejected explicitly.
    let bad_cwd = DesktopSettings {
        quick_capture_cwd: Some("bad\npath".to_string()),
        ..DesktopSettings::default()
    };
    assert!(bad_cwd
        .normalized_with(|| ResolvedLocale::EnUs)
        .expect_err("control chars rejected")
        .to_string()
        .contains("control characters"));

    // Enabled empty hotkey is rejected explicitly.
    settings.quick_capture_hotkey_enabled = true;
    settings.quick_capture_hotkey = "   ".to_string();
    let err_empty = settings
        .clone()
        .normalized_with(|| ResolvedLocale::ZhCn)
        .expect_err("empty hotkey")
        .to_string();
    assert!(
        err_empty.contains("quickCaptureHotkey") && err_empty.contains("empty"),
        "unexpected empty hotkey error: {err_empty}"
    );

    // Conflict with global hotkey is rejected in localized zh-CN and en-US text.
    let conflict_global = DesktopSettings {
        global_hotkey_enabled: true,
        global_hotkey: "Alt+Shift+P".to_string(),
        quick_capture_hotkey_enabled: true,
        quick_capture_hotkey: "alt+shift+p".to_string(),
        ..DesktopSettings::default()
    };
    let err_zh = conflict_global
        .clone()
        .normalized_with(|| ResolvedLocale::ZhCn)
        .expect_err("conflict zh")
        .to_string();
    assert!(
        err_zh.contains("极速捕获"),
        "unexpected zh conflict: {err_zh}"
    );
    let err = conflict_global
        .normalized_with(|| ResolvedLocale::EnUs)
        .expect_err("conflict with global")
        .to_string()
        .to_lowercase();
    assert!(
        err.contains("quick capture") && err.contains("conflict"),
        "unexpected conflict error: {err}"
    );

    // Conflict with an enabled edge slot is rejected.
    let mut conflict_edge = DesktopSettings {
        quick_capture_hotkey_enabled: true,
        quick_capture_hotkey: "CommandOrControl+Alt+ArrowLeft".to_string(),
        ..DesktopSettings::default()
    };
    conflict_edge.edge_summon.left.enabled = true;
    conflict_edge.edge_summon.left.hotkey = "CommandOrControl+Alt+ArrowLeft".to_string();
    assert!(conflict_edge
        .normalized_with(|| ResolvedLocale::ZhCn)
        .is_err());

    // Disabled Quick Capture hotkey ignores duplicates and empties.
    let disabled_dup = DesktopSettings {
        global_hotkey_enabled: true,
        global_hotkey: "Alt+Shift+P".to_string(),
        quick_capture_hotkey_enabled: false,
        quick_capture_hotkey: "Alt+Shift+P".to_string(),
        ..DesktopSettings::default()
    };
    assert!(disabled_dup
        .normalized_with(|| ResolvedLocale::EnUs)
        .is_ok());
}

#[test]
fn quick_capture_mode_uses_stable_snake_case_wire_format() {
    assert_eq!(
        serde_json::to_string(&QuickCaptureMode::DispatchAcp).expect("ser"),
        "\"dispatch_acp\""
    );
    assert_eq!(
        serde_json::to_string(&QuickCaptureMode::CanvasNote).expect("ser"),
        "\"canvas_note\""
    );
}
