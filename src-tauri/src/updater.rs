use crate::desktop;
use crate::state::AppContext;
use core_bus::EventBus;
use hub_contracts::desktop::{
    AppUpdateProgress, AppUpdateReleaseInfo, AppUpdateState, AppUpdateStatus,
    DEFAULT_RELEASES_PAGE_URL, DEFAULT_UPDATER_ENDPOINT,
};
use serde::Deserialize;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex as AsyncMutex;
use tracing::{info, warn};
use url::Url;

pub const APP_UPDATE_STATE_EVENT: &str = "app-update-state-changed";
pub const APP_UPDATE_PROGRESS_EVENT: &str = "app-update-progress";
pub const APP_UPDATE_OPEN_MODAL_EVENT: &str = "open-app-update-modal";

/// Normalize an app version string (trims whitespace and strips an optional leading `v`/`V`).
pub(crate) fn normalize_app_version(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

/// Cold-start delay before the first silent update check so startup stays well within ≤ 1.2s.
pub const INITIAL_CHECK_DELAY_SECS: u64 = 15;
/// Throttle interval between background update checks (4 hours).
pub const BACKGROUND_CHECK_INTERVAL_MS: i64 = 4 * 60 * 60 * 1000;
/// Lightweight wake interval to re-evaluate whether a background check is due while visible.
pub const BACKGROUND_POLL_TICK_SECS: u64 = 15 * 60;

const PROGRESS_EMIT_MIN_INTERVAL_MS: u128 = 120;
const PROGRESS_EMIT_MIN_BYTES: u64 = 64 * 1024;
const CHECK_ONLY_TIMEOUT_SECS: u64 = 15;
pub const DEFAULT_GITHUB_RELEASES_API_URL: &str =
    "https://api.github.com/repos/One-h/pulse-hub/releases/latest";
const GITHUB_API_ACCEPT_HEADER: &str = "application/vnd.github+json";
const GITHUB_API_VERSION_HEADER: &str = "X-GitHub-Api-Version";
const GITHUB_API_VERSION_VALUE: &str = "2022-11-28";

#[derive(Debug, Deserialize)]
struct StaticLatestManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubLatestRelease {
    #[serde(default)]
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

enum StaticManifestOutcome {
    Release(Option<AppUpdateReleaseInfo>),
    NotFound,
}

struct PendingInstallHandle {
    update: Update,
    #[cfg(target_os = "windows")]
    verified_bytes: Option<Vec<u8>>,
}

pub struct AppUpdaterManager {
    state: StdMutex<AppUpdateState>,
    pending: AsyncMutex<Option<PendingInstallHandle>>,
    operation_lock: AsyncMutex<()>,
    pubkey: StdMutex<Option<String>>,
    endpoint: String,
    github_api_url: String,
}

impl AppUpdaterManager {
    pub fn new(current_version: impl Into<String>, config_pubkey: Option<&str>) -> Self {
        let pubkey = resolve_effective_pubkey(option_env!("TAURI_UPDATER_PUBKEY"), config_pubkey);
        let endpoint = DEFAULT_UPDATER_ENDPOINT.to_string();
        let github_api_url = derive_github_releases_api_url(&endpoint);
        let initial_state = AppUpdateState {
            current_version: normalize_app_version(&current_version.into()),
            status: AppUpdateStatus::Idle,
            available_release: None,
            progress: None,
            last_checked_at: None,
            error: None,
            updater_configured: pubkey.is_some(),
            endpoint: endpoint.clone(),
        };
        Self {
            state: StdMutex::new(initial_state),
            pending: AsyncMutex::new(None),
            operation_lock: AsyncMutex::new(()),
            pubkey: StdMutex::new(pubkey),
            endpoint,
            github_api_url,
        }
    }

    /// Apply embedded Tauri config `plugins.updater.pubkey` once `AppHandle` is ready.
    pub fn apply_config_pubkey(&self, config_pubkey: Option<&str>) {
        let resolved = resolve_effective_pubkey(option_env!("TAURI_UPDATER_PUBKEY"), config_pubkey);
        let configured = resolved.is_some();
        if let Ok(mut guard) = self.pubkey.lock() {
            *guard = resolved;
        }
        let _ = self.update_state(|s| {
            s.updater_configured = configured;
        });
    }

    pub fn snapshot(&self) -> AppUpdateState {
        self.state
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_else(|_| AppUpdateState {
                current_version: env!("CARGO_PKG_VERSION").to_string(),
                status: AppUpdateStatus::Idle,
                available_release: None,
                progress: None,
                last_checked_at: None,
                error: None,
                updater_configured: self.pubkey().is_some(),
                endpoint: self.endpoint.clone(),
            })
    }

    pub fn pubkey(&self) -> Option<String> {
        self.pubkey.lock().ok().and_then(|g| g.clone())
    }

    fn update_state<F>(&self, mutate: F) -> AppUpdateState
    where
        F: FnOnce(&mut AppUpdateState),
    {
        if let Ok(mut guard) = self.state.lock() {
            mutate(&mut guard);
            guard.clone()
        } else {
            self.snapshot()
        }
    }
}

/// Resolve the effective signing public key from compile-time `TAURI_UPDATER_PUBKEY`
/// or `tauri.conf.json` (`plugins.updater.pubkey`), returning `None` when empty or invalid.
pub fn resolve_effective_pubkey(
    env_pubkey: Option<&str>,
    config_pubkey: Option<&str>,
) -> Option<String> {
    for candidate in [env_pubkey, config_pubkey].into_iter().flatten() {
        let trimmed = candidate.trim();
        if is_valid_updater_pubkey(trimmed) {
            return Some(trimmed.to_string());
        }
    }
    None
}

/// Validate a Tauri minisign public key string (either base64-encoded minisign pubkey block
/// or direct two-line minisign pubkey text) without panicking.
pub fn is_valid_updater_pubkey(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.len() < 40 {
        return false;
    }
    let upper = trimmed.to_ascii_uppercase();
    if upper.contains("REPLACE_WITH")
        || upper.contains("YOUR_PUBKEY")
        || upper.contains("PLACEHOLDER")
    {
        return false;
    }
    if trimmed.contains("untrusted comment:") {
        return has_valid_minisign_lines(trimmed);
    }
    match decode_base64_ascii(trimmed) {
        Some(decoded_bytes) => match std::str::from_utf8(&decoded_bytes) {
            Ok(text) => has_valid_minisign_lines(text),
            Err(_) => false,
        },
        None => false,
    }
}

fn has_valid_minisign_lines(text: &str) -> bool {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.len() < 2 {
        return false;
    }
    if !lines[0]
        .to_ascii_lowercase()
        .starts_with("untrusted comment:")
    {
        return false;
    }
    let key_line = lines[1];
    key_line.len() >= 40 && decode_base64_ascii(key_line).is_some_and(|b| b.len() >= 40)
}

fn decode_base64_ascii(input: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let (chunks, remainder) = clean.as_chunks::<4>();
    if chunks.is_empty() || !remainder.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(chunks.len() * 3);
    for chunk in chunks {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (idx, &byte) in chunk.iter().enumerate() {
            if byte == b'=' {
                if idx < 2 {
                    return None;
                }
                pad += 1;
                vals[idx] = 0;
            } else {
                if pad > 0 {
                    return None;
                }
                vals[idx] = match byte {
                    b'A'..=b'Z' => byte - b'A',
                    b'a'..=b'z' => byte - b'a' + 26,
                    b'0'..=b'9' => byte - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return None,
                };
            }
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad == 0 {
            out.push((vals[2] << 6) | vals[3]);
        }
    }
    Some(out)
}

/// Compare semantic versions after normalizing optional leading `v`.
pub fn is_remote_version_newer(current: &str, remote: &str) -> bool {
    let cur = normalize_app_version(current);
    let rem = normalize_app_version(remote);
    match (semver::Version::parse(&cur), semver::Version::parse(&rem)) {
        (Ok(c), Ok(r)) => r > c,
        _ => false,
    }
}

/// Returns `true` when `version` parses as a SemVer pre-release (e.g. `0.2.0-rc.1`).
pub fn is_semver_prerelease(version: &str) -> bool {
    let normalized = normalize_app_version(version);
    semver::Version::parse(&normalized).is_ok_and(|ver| !ver.pre.is_empty())
}

pub fn build_release_page_url(version: &str) -> String {
    let normalized = normalize_app_version(version);
    if normalized.is_empty() {
        DEFAULT_RELEASES_PAGE_URL.to_string()
    } else {
        format!("https://github.com/One-h/pulse-hub/releases/tag/v{normalized}")
    }
}

fn is_valid_github_slug_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Derive the GitHub Releases API latest endpoint from a standard GitHub Releases
/// download URL (`https://github.com/<owner>/<repo>/releases/...`), falling back
/// to the official Pulse Hub Releases API URL otherwise.
pub fn derive_github_releases_api_url(endpoint: &str) -> String {
    if let Ok(parsed) = Url::parse(endpoint) {
        let host = parsed.host_str().unwrap_or_default();
        if parsed.scheme() == "https"
            && (host.eq_ignore_ascii_case("github.com")
                || host.eq_ignore_ascii_case("www.github.com"))
        {
            let segments: Vec<&str> = parsed
                .path_segments()
                .map(|s| s.filter(|seg| !seg.is_empty()).collect())
                .unwrap_or_default();
            if segments.len() >= 3
                && segments[2].eq_ignore_ascii_case("releases")
                && is_valid_github_slug_segment(segments[0])
                && is_valid_github_slug_segment(segments[1])
            {
                return format!(
                    "https://api.github.com/repos/{}/{}/releases/latest",
                    segments[0], segments[1]
                );
            }
        }
    }
    DEFAULT_GITHUB_RELEASES_API_URL.to_string()
}

/// Validate that a release page URL from GitHub API is a safe `https://github.com/...` URL.
pub fn is_safe_github_release_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return false;
    }
    let Ok(parsed) = Url::parse(trimmed) else {
        return false;
    };
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    parsed.host_str().is_some_and(|host| {
        host.eq_ignore_ascii_case("github.com") || host.eq_ignore_ascii_case("www.github.com")
    })
}

/// Return a validated safe `https://` GitHub release page URL, falling back to the
/// canonical tag URL when the API response omits or supplies an unsafe `html_url`.
pub fn sanitize_github_release_url(raw: Option<&str>, version: &str) -> String {
    if let Some(candidate) = raw {
        let trimmed = candidate.trim();
        if is_safe_github_release_url(trimmed) {
            return trimmed.to_string();
        }
    }
    build_release_page_url(version)
}

/// Determine whether a Tauri native updater check error indicates a missing manifest
/// (e.g. HTTP 404 when a release did not publish `latest.json`) and should fall back
/// to read-only GitHub Releases API detection without bypassing signature verification.
pub(crate) fn should_fallback_after_tauri_updater_error(err: &tauri_plugin_updater::Error) -> bool {
    match err {
        tauri_plugin_updater::Error::ReleaseNotFound => true,
        tauri_plugin_updater::Error::Reqwest(req_err) => {
            req_err.status() == Some(reqwest::StatusCode::NOT_FOUND)
        }
        _ => false,
    }
}

/// Pure predicate deciding whether a throttled background update check should fire.
pub fn should_run_background_check(
    check_enabled: bool,
    window_hidden: bool,
    status: AppUpdateStatus,
    last_checked_at: Option<i64>,
    now_ms: i64,
    interval_ms: i64,
) -> bool {
    if !check_enabled || window_hidden {
        return false;
    }
    if matches!(
        status,
        AppUpdateStatus::Checking | AppUpdateStatus::Downloading | AppUpdateStatus::ReadyToRestart
    ) {
        return false;
    }
    match last_checked_at {
        None => true,
        Some(prev) => now_ms.saturating_sub(prev) >= interval_ms,
    }
}

/// Compute download progress percentage safely in [0.0, 100.0].
pub fn compute_download_percent(downloaded_bytes: u64, total_bytes: Option<u64>) -> Option<f64> {
    total_bytes.filter(|&total| total > 0).map(|total| {
        let ratio = (downloaded_bytes as f64 / total as f64) * 100.0;
        (ratio.clamp(0.0, 100.0) * 10.0).round() / 10.0
    })
}

/// Read optional `plugins.updater.pubkey` from the embedded Tauri configuration without panicking.
pub fn read_config_pubkey(app: &AppHandle) -> Option<String> {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(ToString::to_string)
}

fn build_check_only_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(CHECK_ONLY_TIMEOUT_SECS))
        .user_agent(format!("pulse-hub/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| format!("failed to build update HTTP client: {err}"))
}

async fn fetch_static_latest_manifest(
    client: &reqwest::Client,
    endpoint: &str,
    current_version: &str,
) -> Result<StaticManifestOutcome, String> {
    let resp = client
        .get(endpoint)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|err| format!("failed to reach update endpoint: {err}"))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(StaticManifestOutcome::NotFound);
    }

    if !resp.status().is_success() {
        return Err(format!("update endpoint returned HTTP {}", resp.status()));
    }

    let manifest: StaticLatestManifest = resp
        .json()
        .await
        .map_err(|err| format!("failed to parse latest.json manifest: {err}"))?;

    let normalized_remote = normalize_app_version(&manifest.version);
    if !is_remote_version_newer(current_version, &normalized_remote) {
        return Ok(StaticManifestOutcome::Release(None));
    }

    Ok(StaticManifestOutcome::Release(Some(AppUpdateReleaseInfo {
        release_url: build_release_page_url(&normalized_remote),
        version: normalized_remote,
        notes: manifest.notes.unwrap_or_default(),
        pub_date: manifest.pub_date,
        can_in_app_install: false,
    })))
}

async fn fetch_github_latest_release(
    client: &reqwest::Client,
    api_url: &str,
    current_version: &str,
) -> Result<Option<AppUpdateReleaseInfo>, String> {
    let resp = client
        .get(api_url)
        .header(reqwest::header::ACCEPT, GITHUB_API_ACCEPT_HEADER)
        .header(GITHUB_API_VERSION_HEADER, GITHUB_API_VERSION_VALUE)
        .send()
        .await
        .map_err(|err| format!("failed to reach GitHub Releases API: {err}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub Releases API returned HTTP {}",
            resp.status()
        ));
    }

    let release: GitHubLatestRelease = resp
        .json()
        .await
        .map_err(|err| format!("failed to parse GitHub Releases API response: {err}"))?;

    if release.draft || release.prerelease {
        return Ok(None);
    }

    let normalized_remote = normalize_app_version(&release.tag_name);
    if is_semver_prerelease(&normalized_remote)
        || !is_remote_version_newer(current_version, &normalized_remote)
    {
        return Ok(None);
    }

    let pub_date = release
        .published_at
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    Ok(Some(AppUpdateReleaseInfo {
        release_url: sanitize_github_release_url(release.html_url.as_deref(), &normalized_remote),
        version: normalized_remote,
        notes: release.body.unwrap_or_default(),
        pub_date,
        can_in_app_install: false,
    }))
}

/// Check `latest.json` in check-only degraded mode (single-endpoint static manifest fetch).
/// Uses `reqwest` with system/environment proxy support and never downloads binaries.
#[cfg(test)]
pub async fn check_latest_manifest_only(
    endpoint: &str,
    current_version: &str,
) -> Result<Option<AppUpdateReleaseInfo>, String> {
    let client = build_check_only_http_client()?;
    match fetch_static_latest_manifest(&client, endpoint, current_version).await? {
        StaticManifestOutcome::Release(release) => Ok(release),
        StaticManifestOutcome::NotFound => Err(format!(
            "update endpoint returned HTTP {}",
            reqwest::StatusCode::NOT_FOUND
        )),
    }
}

/// Check the latest stable release directly from GitHub Releases API in read-only mode.
/// Always sets `can_in_app_install = false` and filters out draft/pre-release entries.
#[cfg(test)]
pub async fn check_github_latest_release(
    api_url: &str,
    current_version: &str,
) -> Result<Option<AppUpdateReleaseInfo>, String> {
    let client = build_check_only_http_client()?;
    fetch_github_latest_release(&client, api_url, current_version).await
}

/// Check `latest.json` read-only and automatically fall back to GitHub Releases API
/// when `latest.json` returns HTTP 404 (e.g. unsigned releases without updater artifacts).
/// Never downloads binaries and always returns `can_in_app_install = false`.
pub async fn check_latest_manifest_with_fallback(
    endpoint: &str,
    github_api_url: &str,
    current_version: &str,
) -> Result<Option<AppUpdateReleaseInfo>, String> {
    let client = build_check_only_http_client()?;
    match fetch_static_latest_manifest(&client, endpoint, current_version).await? {
        StaticManifestOutcome::Release(release) => Ok(release),
        StaticManifestOutcome::NotFound => {
            info!(
                endpoint = %endpoint,
                fallback_api = %github_api_url,
                "latest.json returned HTTP 404; falling back to GitHub Releases API"
            );
            fetch_github_latest_release(&client, github_api_url, current_version).await
        }
    }
}

fn emit_state(app: &AppHandle, state: &AppUpdateState) {
    let _ = app.emit(APP_UPDATE_STATE_EVENT, state);
}

fn emit_progress(app: &AppHandle, progress: &AppUpdateProgress) {
    let _ = app.emit(APP_UPDATE_PROGRESS_EVENT, progress);
}

fn format_update_date(update: &Update) -> Option<String> {
    update.date.map(|dt| {
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
            dt.year(),
            u8::from(dt.month()),
            dt.day(),
            dt.hour(),
            dt.minute(),
            dt.second()
        )
    })
}

/// Check for updates against GitHub Releases `latest.json`.
/// Never downloads or installs automatically.
pub async fn check_for_updates(app: &AppHandle, silent: bool) -> Result<AppUpdateState, String> {
    let ctx = app.state::<AppContext>();
    let updater = ctx.updater.clone();
    let _op_guard = updater.operation_lock.lock().await;

    let current_snapshot = updater.snapshot();
    if matches!(
        current_snapshot.status,
        AppUpdateStatus::Downloading | AppUpdateStatus::ReadyToRestart
    ) {
        return Ok(current_snapshot);
    }

    if !silent {
        let checking_state = updater.update_state(|s| {
            s.status = AppUpdateStatus::Checking;
            s.error = None;
        });
        emit_state(app, &checking_state);
    }

    let now_ms = EventBus::now_ms();

    if let Some(pubkey) = updater.pubkey() {
        let endpoint_url = Url::parse(&updater.endpoint)
            .map_err(|err| format!("invalid updater endpoint URL: {err}"))?;
        let build_res = app
            .updater_builder()
            .endpoints(vec![endpoint_url])
            .and_then(|builder| builder.pubkey(pubkey).build());

        match build_res {
            Ok(client) => match client.check().await {
                Ok(Some(update)) => {
                    let normalized_ver = normalize_app_version(&update.version);
                    let release = AppUpdateReleaseInfo {
                        release_url: build_release_page_url(&normalized_ver),
                        version: normalized_ver,
                        notes: update.body.clone().unwrap_or_default(),
                        pub_date: format_update_date(&update),
                        can_in_app_install: true,
                    };
                    {
                        let mut pending = updater.pending.lock().await;
                        *pending = Some(PendingInstallHandle {
                            update,
                            #[cfg(target_os = "windows")]
                            verified_bytes: None,
                        });
                    }
                    let next = updater.update_state(|s| {
                        s.status = AppUpdateStatus::Available;
                        s.available_release = Some(release);
                        s.progress = None;
                        s.last_checked_at = Some(now_ms);
                        s.error = None;
                    });
                    info!(version = %next.available_release.as_ref().map(|r| r.version.as_str()).unwrap_or(""), "new Pulse Hub update available");
                    emit_state(app, &next);
                    return Ok(next);
                }
                Ok(None) => {
                    {
                        let mut pending = updater.pending.lock().await;
                        *pending = None;
                    }
                    let next = updater.update_state(|s| {
                        s.status = AppUpdateStatus::UpToDate;
                        s.available_release = None;
                        s.progress = None;
                        s.last_checked_at = Some(now_ms);
                        s.error = None;
                    });
                    emit_state(app, &next);
                    return Ok(next);
                }
                Err(err) => {
                    let err_msg = err.to_string();
                    if should_fallback_after_tauri_updater_error(&err) {
                        {
                            let mut pending = updater.pending.lock().await;
                            *pending = None;
                        }
                        warn!(
                            error = %err_msg,
                            silent,
                            "signed updater manifest unavailable; falling back to read-only release check"
                        );
                    } else {
                        warn!(error = %err_msg, silent, "in-app updater check failed");
                        if silent {
                            let next = updater.update_state(|s| {
                                s.last_checked_at = Some(now_ms);
                            });
                            return Ok(next);
                        }
                        let next = updater.update_state(|s| {
                            s.status = AppUpdateStatus::Error;
                            s.last_checked_at = Some(now_ms);
                            s.error = Some(err_msg);
                        });
                        emit_state(app, &next);
                        return Ok(next);
                    }
                }
            },
            Err(err) => {
                {
                    let mut pending = updater.pending.lock().await;
                    *pending = None;
                }
                warn!(error = %err, "updater builder failed; falling back to check-only manifest fetch");
            }
        }
    }

    // Graceful degradation: check latest.json read-only and fall back to GitHub Releases API
    // on HTTP 404. Never enables in-app install without verified Tauri signature metadata.
    {
        let mut pending = updater.pending.lock().await;
        *pending = None;
    }
    match check_latest_manifest_with_fallback(
        &updater.endpoint,
        &updater.github_api_url,
        &current_snapshot.current_version,
    )
    .await
    {
        Ok(Some(release)) => {
            let next = updater.update_state(|s| {
                s.status = AppUpdateStatus::Available;
                s.available_release = Some(release);
                s.progress = None;
                s.last_checked_at = Some(now_ms);
                s.error = None;
            });
            emit_state(app, &next);
            Ok(next)
        }
        Ok(None) => {
            let next = updater.update_state(|s| {
                s.status = AppUpdateStatus::UpToDate;
                s.available_release = None;
                s.progress = None;
                s.last_checked_at = Some(now_ms);
                s.error = None;
            });
            emit_state(app, &next);
            Ok(next)
        }
        Err(err_msg) => {
            warn!(error = %err_msg, silent, "check-only update fetch failed");
            if silent {
                let next = updater.update_state(|s| {
                    s.last_checked_at = Some(now_ms);
                });
                return Ok(next);
            }
            let next = updater.update_state(|s| {
                s.status = AppUpdateStatus::Error;
                s.last_checked_at = Some(now_ms);
                s.error = Some(err_msg);
            });
            emit_state(app, &next);
            Ok(next)
        }
    }
}

/// Explicitly triggered by user click: download package with streaming progress,
/// verify Ed25519 signature, and stage/install without auto-restarting.
pub async fn download_and_install_update(app: &AppHandle) -> Result<AppUpdateState, String> {
    let ctx = app.state::<AppContext>();
    let updater = ctx.updater.clone();
    let _op_guard = updater.operation_lock.lock().await;

    let current = updater.snapshot();
    if current.status == AppUpdateStatus::ReadyToRestart {
        return Ok(current);
    }

    let Some(pubkey) = updater.pubkey() else {
        return Err("In-app update installation is not configured for this build. Please download the latest release from GitHub.".to_string());
    };

    if current
        .available_release
        .as_ref()
        .is_some_and(|release| !release.can_in_app_install)
    {
        return Err(
            "In-app update installation is unavailable for this release because signed updater artifacts were not found. Please download the latest release from GitHub."
                .to_string(),
        );
    }

    // Ensure we have a live `Update` handle.
    let pending_handle = {
        let mut guard = updater.pending.lock().await;
        guard.take()
    };

    let update = match pending_handle {
        Some(handle) => handle.update,
        None => {
            let endpoint_url = Url::parse(&updater.endpoint)
                .map_err(|err| format!("invalid updater endpoint URL: {err}"))?;
            let client = app
                .updater_builder()
                .endpoints(vec![endpoint_url])
                .and_then(|b| b.pubkey(pubkey).build())
                .map_err(|err| err.to_string())?;
            client
                .check()
                .await
                .map_err(|err| err.to_string())?
                .ok_or_else(|| "No newer update is currently available.".to_string())?
        }
    };

    let initial_progress = AppUpdateProgress {
        downloaded_bytes: 0,
        total_bytes: None,
        percent: Some(0.0),
    };
    let downloading_state = updater.update_state(|s| {
        s.status = AppUpdateStatus::Downloading;
        s.progress = Some(initial_progress.clone());
        s.error = None;
    });
    emit_state(app, &downloading_state);
    emit_progress(app, &initial_progress);

    let progress_app = app.clone();
    let progress_updater = updater.clone();
    let downloaded_acc = Arc::new(StdMutex::new((0u64, 0u64, Instant::now())));
    let downloaded_acc_chunk = downloaded_acc.clone();
    let downloaded_acc_done = downloaded_acc.clone();
    let finish_app = app.clone();
    let finish_updater = updater.clone();

    let download_result = update
        .download(
            move |chunk_len, content_len| {
                let Ok(mut guard) = downloaded_acc_chunk.lock() else {
                    return;
                };
                guard.0 = guard.0.saturating_add(chunk_len as u64);
                let downloaded = guard.0;
                let delta_bytes = downloaded.saturating_sub(guard.1);
                let elapsed_ms = guard.2.elapsed().as_millis();
                let is_complete = content_len.is_some_and(|total| total > 0 && downloaded >= total);
                if elapsed_ms >= PROGRESS_EMIT_MIN_INTERVAL_MS
                    || delta_bytes >= PROGRESS_EMIT_MIN_BYTES
                    || is_complete
                {
                    guard.1 = downloaded;
                    guard.2 = Instant::now();
                    let progress = AppUpdateProgress {
                        downloaded_bytes: downloaded,
                        total_bytes: content_len,
                        percent: compute_download_percent(downloaded, content_len),
                    };
                    let _ = progress_updater.update_state(|s| {
                        s.progress = Some(progress.clone());
                    });
                    emit_progress(&progress_app, &progress);
                }
            },
            move || {
                let total = downloaded_acc_done.lock().map(|g| g.0).unwrap_or(0);
                let final_progress = AppUpdateProgress {
                    downloaded_bytes: total,
                    total_bytes: Some(total),
                    percent: Some(100.0),
                };
                let _ = finish_updater.update_state(|s| {
                    s.progress = Some(final_progress.clone());
                });
                emit_progress(&finish_app, &final_progress);
            },
        )
        .await;

    let verified_bytes = match download_result {
        Ok(bytes) => bytes,
        Err(err) => {
            let err_msg = err.to_string();
            warn!(error = %err_msg, "update download or signature verification failed");
            {
                let mut guard = updater.pending.lock().await;
                *guard = Some(PendingInstallHandle {
                    update,
                    #[cfg(target_os = "windows")]
                    verified_bytes: None,
                });
            }
            let failed = updater.update_state(|s| {
                s.status = AppUpdateStatus::Error;
                s.error = Some(err_msg.clone());
            });
            emit_state(app, &failed);
            return Err(err_msg);
        }
    };

    #[cfg(target_os = "windows")]
    {
        // On Windows, `Update::install` spawns the NSIS installer and immediately exits the app.
        // Cache the already-verified bytes here so the user can review active ACP sessions and
        // explicitly confirm restart before installation exits the running app.
        let mut guard = updater.pending.lock().await;
        *guard = Some(PendingInstallHandle {
            update,
            verified_bytes: Some(verified_bytes),
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        let install_res = tokio::task::spawn_blocking(move || update.install(&verified_bytes))
            .await
            .map_err(|err| format!("update install task panicked: {err}"))
            .and_then(|res| res.map_err(|err| err.to_string()));

        if let Err(err_msg) = install_res {
            warn!(error = %err_msg, "update bundle install failed");
            let failed = updater.update_state(|s| {
                s.status = AppUpdateStatus::Error;
                s.error = Some(err_msg.clone());
            });
            emit_state(app, &failed);
            return Err(err_msg);
        }
    }

    let ready = updater.update_state(|s| {
        s.status = AppUpdateStatus::ReadyToRestart;
        s.error = None;
    });
    emit_state(app, &ready);
    info!("Pulse Hub update verified and ready to apply on restart");
    Ok(ready)
}

/// Gracefully shut down active ACP sessions and restart the application to apply the staged update.
pub async fn restart_to_apply_update(app: &AppHandle) -> Result<(), String> {
    let ctx = app.state::<AppContext>();
    ctx.quitting
        .store(true, std::sync::atomic::Ordering::SeqCst);
    ctx.bus.set_window_hidden(true);

    let acp_pool = ctx.services.acp_pool.clone();
    let _ = tokio::time::timeout(Duration::from_millis(800), acp_pool.shutdown_all()).await;

    #[cfg(target_os = "windows")]
    {
        let pending = {
            let mut guard = ctx.updater.pending.lock().await;
            guard.take()
        };
        if let Some(PendingInstallHandle {
            update,
            verified_bytes: Some(bytes),
        }) = pending
        {
            update.install(&bytes).map_err(|err| err.to_string())?;
            return Ok(());
        }
    }

    app.restart();
}

/// Persist a skipped update version in `DesktopSettings` so the top banner stays quiet for that release.
pub fn skip_update_version(
    app: &AppHandle,
    version: Option<String>,
) -> Result<hub_contracts::desktop::DesktopSettings, String> {
    let ctx = app.state::<AppContext>();
    let mut settings = desktop::load_or_default_settings(&ctx);
    settings.skipped_update_version = version
        .map(|v| normalize_app_version(&v))
        .filter(|v| !v.is_empty());
    desktop::persist_and_apply_settings(app, settings)
}

/// Spawn the low-power background update checker:
/// - Waits 15s after cold start to protect ≤ 1.2s startup budget
/// - Throttles checks to once every 4 hours
/// - Pauses completely while window is hidden or minimized to tray
/// - Never downloads or installs automatically
pub fn spawn_background_updater(app: AppHandle) {
    let ctx = app.state::<AppContext>();
    let bus = ctx.bus.clone();
    if let Err(err) = bus.spawn_source(async move {
        tokio::time::sleep(Duration::from_secs(INITIAL_CHECK_DELAY_SECS)).await;
        maybe_run_throttled_check(&app).await;

        let mut ticker = tokio::time::interval(Duration::from_secs(BACKGROUND_POLL_TICK_SECS));
        // Consume the immediate first tick so we wait a full tick interval after initial check.
        ticker.tick().await;
        loop {
            ticker.tick().await;
            maybe_run_throttled_check(&app).await;
        }
    }) {
        warn!(error = %err, "failed to spawn background updater task");
    }
}

/// Trigger a throttled check when the main window regains focus after being hidden for >= 4 hours.
pub fn maybe_trigger_focus_check(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = desktop::load_or_default_settings(&ctx);
    let snap = ctx.updater.snapshot();
    if !should_run_background_check(
        settings.check_updates_on_startup,
        ctx.bus.is_window_hidden(),
        snap.status,
        snap.last_checked_at,
        EventBus::now_ms(),
        BACKGROUND_CHECK_INTERVAL_MS,
    ) {
        return;
    }
    let handle = app.clone();
    let _ = ctx.bus.spawn_source(async move {
        let _ = check_for_updates(&handle, true).await;
    });
}

async fn maybe_run_throttled_check(app: &AppHandle) {
    let ctx = app.state::<AppContext>();
    let settings = desktop::load_or_default_settings(&ctx);
    let snap = ctx.updater.snapshot();
    if should_run_background_check(
        settings.check_updates_on_startup,
        ctx.bus.is_window_hidden(),
        snap.status,
        snap.last_checked_at,
        EventBus::now_ms(),
        BACKGROUND_CHECK_INTERVAL_MS,
    ) {
        let _ = check_for_updates(app, true).await;
    }
}
