use hub_contracts::desktop::{
    normalize_app_version, AppUpdateProgress, AppUpdateReleaseInfo, AppUpdateState,
    AppUpdateStatus, DesktopSettings, ResolvedLocale, DEFAULT_RELEASES_PAGE_URL,
    DEFAULT_UPDATER_ENDPOINT,
};
use serde_json::json;

#[test]
fn desktop_settings_updater_fields_default_and_remain_backward_compatible() {
    let legacy: DesktopSettings = serde_json::from_value(json!({
        "alwaysOnTop": true,
        "activeCanvasId": "default"
    }))
    .expect("legacy settings without updater fields must deserialize");
    assert!(legacy.check_updates_on_startup);
    assert_eq!(legacy.skipped_update_version, None);

    let alias_disabled = serde_json::from_value::<DesktopSettings>(json!({
        "checkUpdatesEnabled": false,
        "skippedUpdateVersion": " v0.2.3 "
    }))
    .expect("alias checkUpdatesEnabled must deserialize")
    .normalized_with(|| ResolvedLocale::EnUs)
    .expect("normalize alias settings");
    assert!(!alias_disabled.check_updates_on_startup);
    assert_eq!(
        alias_disabled.skipped_update_version.as_deref(),
        Some("0.2.3")
    );

    let blank_skip = DesktopSettings {
        skipped_update_version: Some("   ".into()),
        ..DesktopSettings::default()
    }
    .normalized_with(|| ResolvedLocale::EnUs)
    .expect("normalize blank skipped version");
    assert_eq!(blank_skip.skipped_update_version, None);

    let bad_ctrl = DesktopSettings {
        skipped_update_version: Some("0.2.0\nrm -rf".into()),
        ..DesktopSettings::default()
    };
    assert!(bad_ctrl.normalized_with(|| ResolvedLocale::EnUs).is_err());
}

#[test]
fn app_update_state_roundtrips_camel_case_and_snake_case_status() {
    assert_eq!(normalize_app_version(" v1.4.2 "), "1.4.2");
    assert_eq!(normalize_app_version("V2.0.0-beta.1"), "2.0.0-beta.1");

    let state = AppUpdateState {
        current_version: "0.1.1".into(),
        status: AppUpdateStatus::ReadyToRestart,
        available_release: Some(AppUpdateReleaseInfo {
            version: "0.2.0".into(),
            notes: "## What's New\n- In-app updater".into(),
            pub_date: Some("2026-12-07T08:00:00Z".into()),
            release_url: DEFAULT_RELEASES_PAGE_URL.into(),
            can_in_app_install: true,
        }),
        progress: Some(AppUpdateProgress {
            downloaded_bytes: 1024,
            total_bytes: Some(2048),
            percent: Some(50.0),
        }),
        last_checked_at: Some(1_765_000_000_000),
        error: None,
        updater_configured: true,
        endpoint: DEFAULT_UPDATER_ENDPOINT.into(),
    };

    let val = serde_json::to_value(&state).expect("serialize AppUpdateState");
    assert_eq!(val["currentVersion"], "0.1.1");
    assert_eq!(val["status"], "ready_to_restart");
    assert_eq!(val["availableRelease"]["canInAppInstall"], true);
    assert_eq!(val["progress"]["downloadedBytes"], 1024);
    assert_eq!(val["updaterConfigured"], true);

    let decoded: AppUpdateState = serde_json::from_value(val).expect("deserialize AppUpdateState");
    assert_eq!(decoded, state);
}
