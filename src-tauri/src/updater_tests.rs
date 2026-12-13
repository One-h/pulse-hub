use crate::updater::{
    build_release_page_url, check_latest_manifest_only, compute_download_percent,
    is_remote_version_newer, is_valid_updater_pubkey, resolve_effective_pubkey,
    should_run_background_check, BACKGROUND_CHECK_INTERVAL_MS,
};
use axum::{routing::get, Json, Router};
use hub_contracts::desktop::{AppUpdateStatus, DEFAULT_UPDATER_ENDPOINT};
use serde_json::json;
use std::path::Path;

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn sample_minisign_pubkey_base64() -> String {
    // 42-byte minisign public key payload (2-byte algorithm "RW" + 8-byte key ID + 32-byte key)
    let mut key_bytes = [0u8; 42];
    key_bytes[0] = b'R';
    key_bytes[1] = b'W';
    let key_line = encode_base64(&key_bytes);
    let block = format!("untrusted comment: minisign public key: AABBCCDD11223344\n{key_line}\n");
    encode_base64(block.as_bytes())
}

#[test]
fn validates_and_resolves_updater_pubkey_with_graceful_fallback() {
    assert!(!is_valid_updater_pubkey(""));
    assert!(!is_valid_updater_pubkey("   "));
    assert!(!is_valid_updater_pubkey("not-valid-base64!!!"));
    assert!(!is_valid_updater_pubkey(
        "REPLACE_WITH_YOUR_PUBKEY_VALUE_LONG_ENOUGH_TO_TEST"
    ));

    let valid = sample_minisign_pubkey_base64();
    assert!(is_valid_updater_pubkey(&valid));

    // Env takes precedence over config when valid
    assert_eq!(
        resolve_effective_pubkey(Some(&valid), Some("")),
        Some(valid.clone())
    );
    // Falls back to config when env is empty
    assert_eq!(
        resolve_effective_pubkey(Some(""), Some(&valid)),
        Some(valid.clone())
    );
    // Both empty/invalid degrades cleanly to None (check-only mode)
    assert_eq!(resolve_effective_pubkey(None, Some("")), None);
    assert_eq!(resolve_effective_pubkey(Some("invalid"), Some("")), None);
}

#[test]
fn compares_semantic_versions_and_builds_release_urls() {
    assert!(is_remote_version_newer("0.1.1", "0.1.2"));
    assert!(is_remote_version_newer("0.1.1", "v0.2.0"));
    assert!(is_remote_version_newer("v0.1.1", "1.0.0"));
    assert!(!is_remote_version_newer("0.1.1", "0.1.1"));
    assert!(!is_remote_version_newer("0.2.0", "0.1.9"));
    assert!(!is_remote_version_newer("0.1.1", "not-a-semver"));

    assert_eq!(
        build_release_page_url("0.2.0"),
        "https://github.com/One-h/pulse-hub/releases/tag/v0.2.0"
    );
    assert_eq!(
        build_release_page_url("v0.2.0"),
        "https://github.com/One-h/pulse-hub/releases/tag/v0.2.0"
    );
}

#[test]
fn background_check_throttle_pauses_when_hidden_disabled_or_busy() {
    let now = 10_000_000_000i64;
    let interval = BACKGROUND_CHECK_INTERVAL_MS;

    // Initial check allowed when enabled and visible
    assert!(should_run_background_check(
        true,
        false,
        AppUpdateStatus::Idle,
        None,
        now,
        interval
    ));
    // Disabled setting blocks background checks
    assert!(!should_run_background_check(
        false,
        false,
        AppUpdateStatus::Idle,
        None,
        now,
        interval
    ));
    // Hidden/minimized to tray pauses polling
    assert!(!should_run_background_check(
        true,
        true,
        AppUpdateStatus::Idle,
        None,
        now,
        interval
    ));
    // Busy/ready states do not re-trigger background checks
    for busy in [
        AppUpdateStatus::Checking,
        AppUpdateStatus::Downloading,
        AppUpdateStatus::ReadyToRestart,
    ] {
        assert!(!should_run_background_check(
            true, false, busy, None, now, interval
        ));
    }
    // Within 4-hour throttle window -> skip
    assert!(!should_run_background_check(
        true,
        false,
        AppUpdateStatus::UpToDate,
        Some(now - interval + 1_000),
        now,
        interval
    ));
    // After 4-hour throttle window -> allow
    assert!(should_run_background_check(
        true,
        false,
        AppUpdateStatus::UpToDate,
        Some(now - interval),
        now,
        interval
    ));
}

#[test]
fn computes_download_progress_percentages_safely() {
    assert_eq!(compute_download_percent(0, Some(1000)), Some(0.0));
    assert_eq!(compute_download_percent(500, Some(1000)), Some(50.0));
    assert_eq!(compute_download_percent(1200, Some(1000)), Some(100.0));
    assert_eq!(compute_download_percent(500, None), None);
    assert_eq!(compute_download_percent(500, Some(0)), None);
}

#[tokio::test]
async fn check_only_mode_parses_latest_json_and_degrades_gracefully() {
    let app = Router::new()
        .route(
            "/latest-newer.json",
            get(|| async {
                Json(json!({
                    "version": "0.2.0",
                    "notes": "### Highlights\n- In-app updater",
                    "pub_date": "2026-12-07T08:00:00Z",
                    "platforms": {}
                }))
            }),
        )
        .route(
            "/latest-same.json",
            get(|| async {
                Json(json!({
                    "version": "0.1.1",
                    "notes": "Same version",
                    "pub_date": "2026-12-07T08:00:00Z",
                    "platforms": {}
                }))
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind local mock updater server");
    let addr = listener.local_addr().expect("local addr");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let newer_url = format!("http://{addr}/latest-newer.json");
    let release = check_latest_manifest_only(&newer_url, "0.1.1")
        .await
        .expect("check newer")
        .expect("expected available release");
    assert_eq!(release.version, "0.2.0");
    assert!(!release.can_in_app_install);
    assert_eq!(
        release.release_url,
        "https://github.com/One-h/pulse-hub/releases/tag/v0.2.0"
    );
    assert!(release.notes.contains("In-app updater"));

    let same_url = format!("http://{addr}/latest-same.json");
    let up_to_date = check_latest_manifest_only(&same_url, "0.1.1")
        .await
        .expect("check same");
    assert!(up_to_date.is_none());

    let missing_url = format!("http://{addr}/missing.json");
    let err = check_latest_manifest_only(&missing_url, "0.1.1")
        .await
        .expect_err("404 should return error");
    assert!(err.contains("404"));

    server.abort();
}

#[test]
fn tauri_updater_config_preserves_csp_and_keeps_local_builds_keyless() {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let conf_raw =
        std::fs::read_to_string(manifest_dir.join("tauri.conf.json")).expect("read tauri.conf");
    let conf: serde_json::Value = serde_json::from_str(&conf_raw).expect("parse tauri.conf.json");

    // Local/PR builds must NOT force createUpdaterArtifacts=true in base tauri.conf.json
    assert!(
        conf.pointer("/bundle/createUpdaterArtifacts").is_none(),
        "bundle.createUpdaterArtifacts should only be enabled via release.yml --config when signing key exists"
    );

    // Endpoint must point strictly to official GitHub Releases latest.json
    let endpoints = conf
        .pointer("/plugins/updater/endpoints")
        .and_then(serde_json::Value::as_array)
        .expect("plugins.updater.endpoints array");
    assert_eq!(endpoints.len(), 1);
    assert_eq!(endpoints[0].as_str(), Some(DEFAULT_UPDATER_ENDPOINT));

    // WebView CSP must NOT be relaxed to allow GitHub or remote origins
    let csp = conf
        .pointer("/app/security/csp")
        .and_then(serde_json::Value::as_str)
        .expect("app.security.csp");
    assert!(!csp.contains("github.com"));
    assert!(!csp.contains("https://"));

    // Capabilities must stay minimal (process:allow-restart only, no process:allow-exit or updater:default)
    let cap_raw = std::fs::read_to_string(manifest_dir.join("capabilities/default.json"))
        .expect("read capabilities/default.json");
    let cap: serde_json::Value =
        serde_json::from_str(&cap_raw).expect("parse capabilities/default.json");
    let perms: Vec<&str> = cap
        .get("permissions")
        .and_then(serde_json::Value::as_array)
        .expect("permissions")
        .iter()
        .filter_map(serde_json::Value::as_str)
        .collect();
    assert!(perms.contains(&"process:allow-restart"));
    assert!(!perms.contains(&"process:allow-exit"));
    assert!(!perms.contains(&"updater:default"));
}
