use crate::updater::{
    check_github_latest_release, check_latest_manifest_with_fallback,
    derive_github_releases_api_url, is_safe_github_release_url, is_semver_prerelease,
    sanitize_github_release_url, should_fallback_after_tauri_updater_error, AppUpdaterManager,
    DEFAULT_GITHUB_RELEASES_API_URL,
};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::get,
    Json, Router,
};
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

#[derive(Default)]
struct MockGitHubRecorder {
    hits: AtomicUsize,
    last_user_agent: Mutex<Option<String>>,
    last_accept: Mutex<Option<String>>,
}

#[test]
fn derives_github_releases_api_url_from_endpoint_or_defaults_safely() {
    assert_eq!(
        derive_github_releases_api_url(
            "https://github.com/One-h/pulse-hub/releases/latest/download/latest.json"
        ),
        "https://api.github.com/repos/One-h/pulse-hub/releases/latest"
    );
    assert_eq!(
        derive_github_releases_api_url(
            "https://www.github.com/acme-org/pulse_fork.app/releases/download/v1.0.0/latest.json"
        ),
        "https://api.github.com/repos/acme-org/pulse_fork.app/releases/latest"
    );
    // Non-GitHub, plain HTTP, or malformed paths fall back to official repository API URL
    assert_eq!(
        derive_github_releases_api_url("http://github.com/One-h/pulse-hub/releases/latest.json"),
        DEFAULT_GITHUB_RELEASES_API_URL
    );
    assert_eq!(
        derive_github_releases_api_url("http://127.0.0.1:8080/latest.json"),
        DEFAULT_GITHUB_RELEASES_API_URL
    );
    assert_eq!(
        derive_github_releases_api_url("not-a-valid-url"),
        DEFAULT_GITHUB_RELEASES_API_URL
    );
}

#[test]
fn validates_and_sanitizes_github_release_html_urls() {
    assert!(is_safe_github_release_url(
        "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4"
    ));
    assert!(is_safe_github_release_url(
        "https://www.github.com/One-h/pulse-hub/releases/latest"
    ));

    // Unsafe schemes, credentials, control characters, or non-GitHub hosts are rejected
    for unsafe_url in [
        "",
        "   ",
        "http://github.com/One-h/pulse-hub/releases/tag/v0.1.4",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https://evil.example/One-h/pulse-hub/releases/tag/v0.1.4",
        "https://user:pass@github.com/One-h/pulse-hub/releases/tag/v0.1.4",
        "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4\r\nInjected: 1",
    ] {
        assert!(
            !is_safe_github_release_url(unsafe_url),
            "expected unsafe URL to be rejected: {unsafe_url:?}"
        );
        assert_eq!(
            sanitize_github_release_url(Some(unsafe_url), "0.1.4"),
            "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4"
        );
    }

    assert_eq!(
        sanitize_github_release_url(
            Some("https://github.com/One-h/pulse-hub/releases/tag/v0.1.4"),
            "0.1.4"
        ),
        "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4"
    );
    assert_eq!(
        sanitize_github_release_url(None, "v0.1.4"),
        "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4"
    );
}

#[test]
fn detects_semver_prerelease_tags_and_only_falls_back_on_missing_manifest_errors() {
    assert!(!is_semver_prerelease("0.1.4"));
    assert!(!is_semver_prerelease("v0.1.4"));
    assert!(is_semver_prerelease("0.1.4-rc.1"));
    assert!(is_semver_prerelease("v0.2.0-preview.42"));

    // Only missing-manifest error triggers read-only fallback; signature/network errors never fall back
    assert!(should_fallback_after_tauri_updater_error(
        &tauri_plugin_updater::Error::ReleaseNotFound
    ));
    assert!(!should_fallback_after_tauri_updater_error(
        &tauri_plugin_updater::Error::EmptyEndpoints
    ));
    assert!(!should_fallback_after_tauri_updater_error(
        &tauri_plugin_updater::Error::Network("connection reset".into())
    ));
    assert!(!should_fallback_after_tauri_updater_error(
        &tauri_plugin_updater::Error::SignatureUtf8("bad sig".into())
    ));
}

#[test]
fn keyless_updater_manager_starts_in_read_only_mode() {
    let mgr = AppUpdaterManager::new("v0.1.3", None);
    let snap = mgr.snapshot();
    assert_eq!(snap.current_version, "0.1.3");
    assert!(!snap.updater_configured);
    assert!(mgr.pubkey().is_none());
}

#[tokio::test]
async fn latest_json_404_falls_back_to_github_releases_api_with_required_headers() {
    let recorder = Arc::new(MockGitHubRecorder::default());
    let app = Router::new()
        .route(
            "/missing-latest.json",
            get(|| async { StatusCode::NOT_FOUND }),
        )
        .route(
            "/github/latest-newer",
            get(
                |State(rec): State<Arc<MockGitHubRecorder>>, headers: HeaderMap| async move {
                    rec.hits.fetch_add(1, Ordering::SeqCst);
                    if let Ok(mut ua) = rec.last_user_agent.lock() {
                        *ua = headers
                            .get(axum::http::header::USER_AGENT)
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                    }
                    if let Ok(mut accept) = rec.last_accept.lock() {
                        *accept = headers
                            .get(axum::http::header::ACCEPT)
                            .and_then(|v| v.to_str().ok())
                            .map(ToString::to_string);
                    }
                    Json(json!({
                        "tag_name": "v0.1.4",
                        "body": "## What's Changed\n- Fix updater 404 fallback",
                        "published_at": "2026-12-08T10:30:00Z",
                        "html_url": "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4",
                        "draft": false,
                        "prerelease": false
                    }))
                },
            ),
        )
        .route(
            "/github/latest-same",
            get(|| async {
                Json(json!({
                    "tag_name": "v0.1.3",
                    "body": "Current release",
                    "published_at": "2026-12-07T10:30:00Z",
                    "html_url": "https://github.com/One-h/pulse-hub/releases/tag/v0.1.3",
                    "draft": false,
                    "prerelease": false
                }))
            }),
        )
        .route(
            "/github/latest-older",
            get(|| async {
                Json(json!({
                    "tag_name": "v0.1.2",
                    "body": "Older release",
                    "published_at": "2026-12-06T10:30:00Z",
                    "html_url": "https://github.com/One-h/pulse-hub/releases/tag/v0.1.2",
                    "draft": false,
                    "prerelease": false
                }))
            }),
        )
        .with_state(recorder.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind local mock server");
    let addr = listener.local_addr().expect("local addr");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let missing_manifest_url = format!("http://{addr}/missing-latest.json");
    let newer_api_url = format!("http://{addr}/github/latest-newer");
    let release =
        check_latest_manifest_with_fallback(&missing_manifest_url, &newer_api_url, "0.1.3")
            .await
            .expect("404 fallback should succeed")
            .expect("newer stable release should be reported");

    assert_eq!(release.version, "0.1.4");
    assert!(!release.can_in_app_install);
    assert_eq!(
        release.release_url,
        "https://github.com/One-h/pulse-hub/releases/tag/v0.1.4"
    );
    assert_eq!(release.pub_date.as_deref(), Some("2026-12-08T10:30:00Z"));
    assert!(release.notes.contains("Fix updater 404 fallback"));

    assert_eq!(recorder.hits.load(Ordering::SeqCst), 1);
    let ua = recorder
        .last_user_agent
        .lock()
        .expect("ua lock")
        .clone()
        .unwrap_or_default();
    assert!(
        ua.starts_with("pulse-hub/"),
        "expected pulse-hub User-Agent header, got: {ua}"
    );
    let accept = recorder
        .last_accept
        .lock()
        .expect("accept lock")
        .clone()
        .unwrap_or_default();
    assert_eq!(accept, "application/vnd.github+json");

    // Same version returns UpToDate (Ok(None)) instead of 404 error
    let same_api_url = format!("http://{addr}/github/latest-same");
    let same = check_latest_manifest_with_fallback(&missing_manifest_url, &same_api_url, "0.1.3")
        .await
        .expect("same version should return Ok(None)");
    assert!(same.is_none());

    // Lower remote version also returns UpToDate (Ok(None))
    let older_api_url = format!("http://{addr}/github/latest-older");
    let older = check_latest_manifest_with_fallback(&missing_manifest_url, &older_api_url, "0.1.3")
        .await
        .expect("older version should return Ok(None)");
    assert!(older.is_none());

    server.abort();
}

#[tokio::test]
async fn valid_latest_json_takes_priority_without_calling_github_api() {
    let recorder = Arc::new(MockGitHubRecorder::default());
    let app = Router::new()
        .route(
            "/latest.json",
            get(|| async {
                Json(json!({
                    "version": "0.1.5",
                    "notes": "From signed release manifest",
                    "pub_date": "2026-12-09T00:00:00Z",
                    "platforms": {}
                }))
            }),
        )
        .route(
            "/github/latest",
            get(|State(rec): State<Arc<MockGitHubRecorder>>| async move {
                rec.hits.fetch_add(1, Ordering::SeqCst);
                StatusCode::INTERNAL_SERVER_ERROR
            }),
        )
        .with_state(recorder.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind local mock server");
    let addr = listener.local_addr().expect("local addr");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let manifest_url = format!("http://{addr}/latest.json");
    let api_url = format!("http://{addr}/github/latest");
    let release = check_latest_manifest_with_fallback(&manifest_url, &api_url, "0.1.3")
        .await
        .expect("valid latest.json should succeed")
        .expect("expected release");

    assert_eq!(release.version, "0.1.5");
    assert!(!release.can_in_app_install);
    assert_eq!(recorder.hits.load(Ordering::SeqCst), 0);

    server.abort();
}

#[tokio::test]
async fn filters_draft_prerelease_and_unsafe_html_urls_and_handles_http_and_network_errors() {
    let app = Router::new()
        .route("/missing.json", get(|| async { StatusCode::NOT_FOUND }))
        .route(
            "/server-error.json",
            get(|| async { StatusCode::INTERNAL_SERVER_ERROR }),
        )
        .route(
            "/github/draft",
            get(|| async {
                Json(json!({
                    "tag_name": "v0.2.0",
                    "body": "Draft notes",
                    "published_at": "2026-12-08T10:30:00Z",
                    "html_url": "https://github.com/One-h/pulse-hub/releases/tag/v0.2.0",
                    "draft": true,
                    "prerelease": false
                }))
            }),
        )
        .route(
            "/github/prerelease-flag",
            get(|| async {
                Json(json!({
                    "tag_name": "v0.2.0",
                    "body": "Beta notes",
                    "published_at": "2026-12-08T10:30:00Z",
                    "html_url": "https://github.com/One-h/pulse-hub/releases/tag/v0.2.0",
                    "draft": false,
                    "prerelease": true
                }))
            }),
        )
        .route(
            "/github/prerelease-semver",
            get(|| async {
                Json(json!({
                    "tag_name": "v0.2.0-preview.7",
                    "body": "Preview notes",
                    "published_at": "2026-12-08T10:30:00Z",
                    "html_url": "https://github.com/One-h/pulse-hub/releases/tag/v0.2.0-preview.7",
                    "draft": false,
                    "prerelease": false
                }))
            }),
        )
        .route(
            "/github/unsafe-url",
            get(|| async {
                Json(json!({
                    "tag_name": "v0.1.6",
                    "body": "Valid release with untrusted html_url",
                    "published_at": "2026-12-08T10:30:00Z",
                    "html_url": "javascript:alert(1)",
                    "draft": false,
                    "prerelease": false
                }))
            }),
        )
        .route(
            "/github/rate-limited",
            get(|| async { StatusCode::FORBIDDEN }),
        )
        .route("/github/invalid-json", get(|| async { "not-json{{" }));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind local mock server");
    let addr = listener.local_addr().expect("local addr");
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // Draft, prerelease flag, and SemVer prerelease tags are all filtered to Ok(None)
    for path in [
        "/github/draft",
        "/github/prerelease-flag",
        "/github/prerelease-semver",
    ] {
        let res = check_github_latest_release(&format!("http://{addr}{path}"), "0.1.3")
            .await
            .expect("filtered release should not error");
        assert!(res.is_none(), "expected {path} to be filtered out");
    }

    // Unsafe html_url falls back to canonical https://github.com/One-h/pulse-hub/releases/tag/v0.1.6
    let sanitized =
        check_github_latest_release(&format!("http://{addr}/github/unsafe-url"), "0.1.3")
            .await
            .expect("unsafe url response should sanitize")
            .expect("expected available release");
    assert_eq!(sanitized.version, "0.1.6");
    assert!(!sanitized.can_in_app_install);
    assert_eq!(
        sanitized.release_url,
        "https://github.com/One-h/pulse-hub/releases/tag/v0.1.6"
    );

    // Non-404 errors on latest.json surface cleanly without masking outages
    let err_500 = check_latest_manifest_with_fallback(
        &format!("http://{addr}/server-error.json"),
        &format!("http://{addr}/github/unsafe-url"),
        "0.1.3",
    )
    .await
    .expect_err("500 on latest.json should return error");
    assert!(err_500.contains("500"));

    // GitHub API 403 rate limit surfaces cleanly as error
    let err_403 = check_latest_manifest_with_fallback(
        &format!("http://{addr}/missing.json"),
        &format!("http://{addr}/github/rate-limited"),
        "0.1.3",
    )
    .await
    .expect_err("403 on GitHub API should return error");
    assert!(err_403.contains("403"));

    // Malformed GitHub API payload surfaces clean parse error
    let err_parse = check_latest_manifest_with_fallback(
        &format!("http://{addr}/missing.json"),
        &format!("http://{addr}/github/invalid-json"),
        "0.1.3",
    )
    .await
    .expect_err("invalid JSON from GitHub API should return parse error");
    assert!(err_parse.contains("failed to parse GitHub Releases API response"));

    server.abort();

    // Unreachable local endpoint returns an explicit error (direct connection refusal or proxy 502)
    let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ephemeral port");
    let closed_addr = closed_listener.local_addr().expect("closed addr");
    drop(closed_listener);
    let net_err = check_latest_manifest_with_fallback(
        &format!("http://{closed_addr}/latest.json"),
        &format!("http://{closed_addr}/github/latest"),
        "0.1.3",
    )
    .await
    .expect_err("unreachable server should return network or gateway error");
    assert!(
        net_err.contains("failed to reach update endpoint")
            || net_err.contains("update endpoint returned HTTP"),
        "unexpected error message for unreachable endpoint: {net_err}"
    );
}
