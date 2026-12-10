use crate::acp::{normalize_acp_permission_mode, AcpPermissionMode};
use crate::error::WidgetPkgError;
use crate::layout::default_canvas_id;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Default cross-platform global hotkey for showing/hiding Pulse Hub.
pub const DEFAULT_GLOBAL_HOTKEY: &str = "CommandOrControl+Shift+P";

/// Minimum allowed drawer percentage of the monitor work area (20%–60%).
pub const EDGE_SIZE_PERCENT_MIN: u8 = 20;
/// Maximum allowed drawer percentage of the monitor work area (20%–60%).
pub const EDGE_SIZE_PERCENT_MAX: u8 = 60;
/// Default width percentage for left/right edge drawers.
pub const DEFAULT_HORIZONTAL_EDGE_SIZE_PERCENT: u8 = 30;
/// Default height percentage for top/bottom edge drawers.
pub const DEFAULT_VERTICAL_EDGE_SIZE_PERCENT: u8 = 35;
/// Default maximum concurrent live `html-sandbox` iframe instances managed by the global pool.
pub const DEFAULT_MAX_ACTIVE_HTML_SANDBOXES: u32 = 4;
/// Default maximum concurrent running ACP session cards allowed when spawning via MCP.
pub const DEFAULT_MAX_CONCURRENT_ACP_SESSIONS: u32 = 4;
/// Default minimum tool calls in a single turn before the sidecar canvas observer activates.
pub const DEFAULT_CANVAS_OBSERVER_MIN_TOOL_CALLS: u32 = 3;
/// Default minimum active turn duration (seconds) with substantive output before observer activates.
pub const DEFAULT_CANVAS_OBSERVER_MIN_DURATION_SEC: u32 = 15;
/// Default minimum interval (seconds) between observer incremental updates during a turn.
pub const DEFAULT_CANVAS_OBSERVER_THROTTLE_SEC: u32 = 15;
/// Default maximum observer incremental updates per main ACP turn.
pub const DEFAULT_CANVAS_OBSERVER_MAX_UPDATES_PER_TURN: u32 = 8;

pub const CANVAS_OBSERVER_MIN_TOOL_CALLS_MIN: u32 = 1;
pub const CANVAS_OBSERVER_MIN_TOOL_CALLS_MAX: u32 = 50;
pub const CANVAS_OBSERVER_MIN_DURATION_SEC_MIN: u32 = 1;
pub const CANVAS_OBSERVER_MIN_DURATION_SEC_MAX: u32 = 600;
pub const CANVAS_OBSERVER_THROTTLE_SEC_MIN: u32 = 1;
pub const CANVAS_OBSERVER_THROTTLE_SEC_MAX: u32 = 300;
pub const CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MIN: u32 = 1;
pub const CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MAX: u32 = 50;
/// Official GitHub Releases static Tauri v2 updater endpoint.
pub const DEFAULT_UPDATER_ENDPOINT: &str =
    "https://github.com/One-h/pulse-hub/releases/latest/download/latest.json";
/// Official GitHub Releases web page fallback URL for manual download.
pub const DEFAULT_RELEASES_PAGE_URL: &str = "https://github.com/One-h/pulse-hub/releases/latest";

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AppUpdateStatus {
    #[default]
    Idle,
    Checking,
    Available,
    Downloading,
    ReadyToRestart,
    UpToDate,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateReleaseInfo {
    pub version: String,
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pub_date: Option<String>,
    pub release_url: String,
    pub can_in_app_install: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgress {
    pub downloaded_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateState {
    pub current_version: String,
    pub status: AppUpdateStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub available_release: Option<AppUpdateReleaseInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<AppUpdateProgress>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_checked_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub updater_configured: bool,
    pub endpoint: String,
}

/// Normalize an app version string (trims whitespace and strips an optional leading `v`/`V`).
pub fn normalize_app_version(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

fn default_global_hotkey() -> String {
    DEFAULT_GLOBAL_HOTKEY.to_string()
}

fn default_max_active_html_sandboxes() -> u32 {
    DEFAULT_MAX_ACTIVE_HTML_SANDBOXES
}

fn default_max_concurrent_acp_sessions() -> u32 {
    DEFAULT_MAX_CONCURRENT_ACP_SESSIONS
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum EdgeDirection {
    Left,
    Right,
    Top,
    Bottom,
}

impl EdgeDirection {
    pub const ALL: [Self; 4] = [Self::Left, Self::Right, Self::Top, Self::Bottom];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }

    pub fn label(self, locale: ResolvedLocale) -> &'static str {
        match (locale, self) {
            (ResolvedLocale::ZhCn, Self::Left) => "左边缘",
            (ResolvedLocale::ZhCn, Self::Right) => "右边缘",
            (ResolvedLocale::ZhCn, Self::Top) => "上边缘",
            (ResolvedLocale::ZhCn, Self::Bottom) => "下边缘",
            (ResolvedLocale::EnUs, Self::Left) => "Left Edge",
            (ResolvedLocale::EnUs, Self::Right) => "Right Edge",
            (ResolvedLocale::EnUs, Self::Top) => "Top Edge",
            (ResolvedLocale::EnUs, Self::Bottom) => "Bottom Edge",
        }
    }

    pub fn label_zh(self) -> &'static str {
        self.label(ResolvedLocale::ZhCn)
    }

    pub fn default_hotkey(self) -> &'static str {
        match self {
            Self::Left => "CommandOrControl+Alt+ArrowLeft",
            Self::Right => "CommandOrControl+Alt+ArrowRight",
            Self::Top => "CommandOrControl+Alt+ArrowUp",
            Self::Bottom => "CommandOrControl+Alt+ArrowDown",
        }
    }

    pub fn default_size_percent(self) -> u8 {
        match self {
            Self::Left | Self::Right => DEFAULT_HORIZONTAL_EDGE_SIZE_PERCENT,
            Self::Top | Self::Bottom => DEFAULT_VERTICAL_EDGE_SIZE_PERCENT,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct EdgeSummonSlot {
    pub enabled: bool,
    pub hotkey: String,
    #[serde(default = "default_canvas_id")]
    pub canvas_id: String,
    pub size_percent: u8,
    #[serde(default = "crate::default_true")]
    pub auto_hide_on_blur: bool,
    #[serde(default = "crate::default_true")]
    pub auto_adapt_layout: bool,
}

impl Default for EdgeSummonSlot {
    fn default() -> Self {
        Self {
            enabled: false,
            hotkey: String::new(),
            canvas_id: default_canvas_id(),
            size_percent: DEFAULT_HORIZONTAL_EDGE_SIZE_PERCENT,
            auto_hide_on_blur: true,
            auto_adapt_layout: true,
        }
    }
}

impl EdgeSummonSlot {
    pub fn default_for(dir: EdgeDirection) -> Self {
        Self {
            enabled: false,
            hotkey: dir.default_hotkey().to_string(),
            canvas_id: default_canvas_id(),
            size_percent: dir.default_size_percent(),
            auto_hide_on_blur: true,
            auto_adapt_layout: true,
        }
    }

    pub fn normalized_for(mut self, dir: EdgeDirection) -> Result<Self, WidgetPkgError> {
        if self.canvas_id.trim().is_empty() {
            self.canvas_id = default_canvas_id();
        } else {
            self.canvas_id = self.canvas_id.trim().to_string();
        }

        if self.size_percent == 0 {
            self.size_percent = dir.default_size_percent();
        } else {
            self.size_percent = self
                .size_percent
                .clamp(EDGE_SIZE_PERCENT_MIN, EDGE_SIZE_PERCENT_MAX);
        }

        if self.enabled {
            self.hotkey = normalize_hotkey_spec(&self.hotkey)?;
        } else if self.hotkey.trim().is_empty() {
            self.hotkey = String::new();
        } else {
            self.hotkey = normalize_hotkey_spec(&self.hotkey)?;
        }

        Ok(self)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct EdgeSummonConfig {
    pub left: EdgeSummonSlot,
    pub right: EdgeSummonSlot,
    pub top: EdgeSummonSlot,
    pub bottom: EdgeSummonSlot,
}

impl Default for EdgeSummonConfig {
    fn default() -> Self {
        Self {
            left: EdgeSummonSlot::default_for(EdgeDirection::Left),
            right: EdgeSummonSlot::default_for(EdgeDirection::Right),
            top: EdgeSummonSlot::default_for(EdgeDirection::Top),
            bottom: EdgeSummonSlot::default_for(EdgeDirection::Bottom),
        }
    }
}

impl EdgeSummonConfig {
    pub fn slot(&self, dir: EdgeDirection) -> &EdgeSummonSlot {
        match dir {
            EdgeDirection::Left => &self.left,
            EdgeDirection::Right => &self.right,
            EdgeDirection::Top => &self.top,
            EdgeDirection::Bottom => &self.bottom,
        }
    }

    pub fn slot_mut(&mut self, dir: EdgeDirection) -> &mut EdgeSummonSlot {
        match dir {
            EdgeDirection::Left => &mut self.left,
            EdgeDirection::Right => &mut self.right,
            EdgeDirection::Top => &mut self.top,
            EdgeDirection::Bottom => &mut self.bottom,
        }
    }

    pub fn normalized(self) -> Result<Self, WidgetPkgError> {
        Ok(Self {
            left: self.left.normalized_for(EdgeDirection::Left)?,
            right: self.right.normalized_for(EdgeDirection::Right)?,
            top: self.top.normalized_for(EdgeDirection::Top)?,
            bottom: self.bottom.normalized_for(EdgeDirection::Bottom)?,
        })
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
pub enum LocalePreference {
    #[serde(rename = "system")]
    #[default]
    System,
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
pub enum ResolvedLocale {
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

impl ResolvedLocale {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ZhCn => "zh-CN",
            Self::EnUs => "en-US",
        }
    }

    pub fn is_zh(self) -> bool {
        matches!(self, Self::ZhCn)
    }
}

pub fn parse_locale_hint(raw: &str) -> ResolvedLocale {
    let normalized = raw.trim().replace('_', "-").to_ascii_lowercase();
    if normalized.starts_with("zh") {
        ResolvedLocale::ZhCn
    } else {
        ResolvedLocale::EnUs
    }
}

fn is_neutral_posix_locale(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower == "c"
        || lower == "posix"
        || lower.starts_with("c.")
        || lower.starts_with("posix.")
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_apple_languages_output(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(trimmed);
    for segment in inner.split([',', '\n']) {
        let token = segment.trim().trim_matches('"').trim_matches('\'').trim();
        if !is_neutral_posix_locale(token) {
            return Some(token);
        }
    }
    None
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_apple_locale_output(raw: &str) -> Option<&str> {
    let token = raw.trim().trim_matches('"').trim_matches('\'').trim();
    (!is_neutral_posix_locale(token)).then_some(token)
}

#[cfg(target_os = "macos")]
fn detect_macos_system_locale() -> Option<ResolvedLocale> {
    fn read_global_default(key: &str) -> Option<String> {
        let output = std::process::Command::new("/usr/bin/defaults")
            .args(["read", "-g", key])
            .output()
            .or_else(|_| {
                std::process::Command::new("defaults")
                    .args(["read", "-g", key])
                    .output()
            })
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8(output.stdout).ok()
    }

    if let Some(raw) = read_global_default("AppleLanguages") {
        if let Some(primary) = parse_macos_apple_languages_output(&raw) {
            return Some(parse_locale_hint(primary));
        }
    }
    if let Some(raw) = read_global_default("AppleLocale") {
        if let Some(locale) = parse_macos_apple_locale_output(&raw) {
            return Some(parse_locale_hint(locale));
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn detect_macos_system_locale() -> Option<ResolvedLocale> {
    None
}

fn detect_system_locale_with_sources<E, F>(mut env_var: E, os_fallback: F) -> ResolvedLocale
where
    E: FnMut(&str) -> Option<String>,
    F: FnOnce() -> Option<ResolvedLocale>,
{
    for key in ["PULSE_HUB_LOCALE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Some(val) = env_var(key) {
            let trimmed = val.trim();
            if !is_neutral_posix_locale(trimmed) {
                return parse_locale_hint(trimmed);
            }
        }
    }
    os_fallback().unwrap_or(ResolvedLocale::EnUs)
}

pub fn detect_system_locale() -> ResolvedLocale {
    detect_system_locale_with_sources(|key| std::env::var(key).ok(), detect_macos_system_locale)
}

impl LocalePreference {
    pub fn resolve(self) -> ResolvedLocale {
        match self {
            Self::System => detect_system_locale(),
            Self::ZhCn => ResolvedLocale::ZhCn,
            Self::EnUs => ResolvedLocale::EnUs,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DefaultAcpPermissionMode {
    #[default]
    Ask,
    AutoAllow,
    Plan,
}

impl DefaultAcpPermissionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AutoAllow => "auto_allow",
            Self::Plan => "plan",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        normalize_acp_permission_mode(raw).map(Self::from_acp_permission_mode)
    }

    pub fn to_acp_permission_mode(self) -> AcpPermissionMode {
        match self {
            Self::Ask => AcpPermissionMode::Ask,
            Self::AutoAllow => AcpPermissionMode::AutoSession,
            Self::Plan => AcpPermissionMode::ReadOnly,
        }
    }

    pub fn from_acp_permission_mode(mode: AcpPermissionMode) -> Self {
        match mode {
            AcpPermissionMode::Ask => Self::Ask,
            AcpPermissionMode::AutoSession => Self::AutoAllow,
            AcpPermissionMode::ReadOnly => Self::Plan,
        }
    }
}

impl<'de> Deserialize<'de> for DefaultAcpPermissionMode {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).ok_or_else(|| {
            serde::de::Error::custom(format!(
                "unsupported defaultAcpPermissionMode '{raw}'; expected 'ask', 'auto_allow', or 'plan'"
            ))
        })
    }
}

fn deserialize_default_acp_permission_mode<'de, D>(
    deserializer: D,
) -> Result<DefaultAcpPermissionMode, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    match opt {
        None => Ok(DefaultAcpPermissionMode::Ask),
        Some(raw) if raw.trim().is_empty() => Ok(DefaultAcpPermissionMode::Ask),
        Some(raw) => DefaultAcpPermissionMode::parse(&raw).ok_or_else(|| {
            serde::de::Error::custom(format!(
                "unsupported defaultAcpPermissionMode '{raw}'; expected 'ask', 'auto_allow', or 'plan'"
            ))
        }),
    }
}

fn default_canvas_observer_min_tool_calls() -> u32 {
    DEFAULT_CANVAS_OBSERVER_MIN_TOOL_CALLS
}

fn default_canvas_observer_min_duration_sec() -> u32 {
    DEFAULT_CANVAS_OBSERVER_MIN_DURATION_SEC
}

fn default_canvas_observer_throttle_sec() -> u32 {
    DEFAULT_CANVAS_OBSERVER_THROTTLE_SEC
}

fn default_canvas_observer_max_updates_per_turn() -> u32 {
    DEFAULT_CANVAS_OBSERVER_MAX_UPDATES_PER_TURN
}

fn normalize_optional_observer_field(
    raw: Option<String>,
    field_name: &str,
    max_len: usize,
) -> Result<Option<String>, WidgetPkgError> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if crate::config::contains_control_chars(trimmed) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "canvasObserver.{field_name} contains forbidden control characters"
        )));
    }
    if trimmed.chars().count() > max_len {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "canvasObserver.{field_name} exceeds {max_len} characters"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

fn normalize_optional_observer_engine(
    raw: Option<String>,
) -> Result<Option<String>, WidgetPkgError> {
    let Some(cleaned) = normalize_optional_observer_field(raw, "engine", 64)? else {
        return Ok(None);
    };
    let normalized = match cleaned.to_ascii_lowercase().as_str() {
        "agy" | "antigravity" => "agy".to_string(),
        "claude" | "claude-code" | "claude_code" | "claude-agent-acp" => "claude".to_string(),
        "codex" | "codex-cli" | "codex-acp" => "codex".to_string(),
        "opencode" | "open-code" | "opencode-cli" => "opencode".to_string(),
        "dsh" | "deepseek-harness" | "dsh-cli" => "dsh".to_string(),
        other => {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "unsupported canvasObserver.engine '{other}'; expected agy, claude, codex, opencode, or dsh"
            )));
        }
    };
    Ok(Some(normalized))
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CanvasObserverSettings {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_level: Option<String>,
    #[serde(default = "default_canvas_observer_min_tool_calls")]
    pub min_tool_calls: u32,
    #[serde(default = "default_canvas_observer_min_duration_sec")]
    pub min_duration_sec: u32,
    #[serde(default = "default_canvas_observer_throttle_sec")]
    pub throttle_sec: u32,
    #[serde(default = "default_canvas_observer_max_updates_per_turn")]
    pub max_updates_per_turn: u32,
}

impl Default for CanvasObserverSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            engine: None,
            model: None,
            thought_level: None,
            min_tool_calls: DEFAULT_CANVAS_OBSERVER_MIN_TOOL_CALLS,
            min_duration_sec: DEFAULT_CANVAS_OBSERVER_MIN_DURATION_SEC,
            throttle_sec: DEFAULT_CANVAS_OBSERVER_THROTTLE_SEC,
            max_updates_per_turn: DEFAULT_CANVAS_OBSERVER_MAX_UPDATES_PER_TURN,
        }
    }
}

impl CanvasObserverSettings {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        self.engine = normalize_optional_observer_engine(self.engine)?;
        self.model = normalize_optional_observer_field(self.model, "model", 200)?;
        self.thought_level =
            normalize_optional_observer_field(self.thought_level, "thoughtLevel", 64)?;
        self.min_tool_calls = self.min_tool_calls.clamp(
            CANVAS_OBSERVER_MIN_TOOL_CALLS_MIN,
            CANVAS_OBSERVER_MIN_TOOL_CALLS_MAX,
        );
        self.min_duration_sec = self.min_duration_sec.clamp(
            CANVAS_OBSERVER_MIN_DURATION_SEC_MIN,
            CANVAS_OBSERVER_MIN_DURATION_SEC_MAX,
        );
        self.throttle_sec = self.throttle_sec.clamp(
            CANVAS_OBSERVER_THROTTLE_SEC_MIN,
            CANVAS_OBSERVER_THROTTLE_SEC_MAX,
        );
        self.max_updates_per_turn = self.max_updates_per_turn.clamp(
            CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MIN,
            CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MAX,
        );
        Ok(self)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopSettings {
    pub always_on_top: bool,
    pub frameless_glass: bool,
    pub global_hotkey_enabled: bool,
    #[serde(default = "default_global_hotkey")]
    pub global_hotkey: String,
    #[serde(default = "crate::default_true")]
    pub close_to_tray: bool,
    #[serde(default = "crate::default_true")]
    pub auto_resume_acp_sessions_on_restart: bool,
    #[serde(default = "default_canvas_id")]
    pub active_canvas_id: String,
    #[serde(default)]
    pub edge_summon: EdgeSummonConfig,
    #[serde(default = "default_max_active_html_sandboxes")]
    pub max_active_html_sandboxes: u32,
    #[serde(default = "default_max_concurrent_acp_sessions")]
    pub max_concurrent_acp_sessions: u32,
    #[serde(default)]
    pub locale: LocalePreference,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_cwd: Option<String>,
    #[serde(default, deserialize_with = "deserialize_default_acp_permission_mode")]
    pub default_acp_permission_mode: DefaultAcpPermissionMode,
    #[serde(default)]
    pub auto_deliver_canvas_artifacts: bool,
    #[serde(default)]
    pub canvas_observer: CanvasObserverSettings,
    #[serde(default = "crate::default_true", alias = "checkUpdatesEnabled")]
    pub check_updates_on_startup: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped_update_version: Option<String>,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            always_on_top: false,
            frameless_glass: false,
            global_hotkey_enabled: true,
            global_hotkey: default_global_hotkey(),
            close_to_tray: true,
            auto_resume_acp_sessions_on_restart: true,
            active_canvas_id: default_canvas_id(),
            edge_summon: EdgeSummonConfig::default(),
            max_active_html_sandboxes: default_max_active_html_sandboxes(),
            max_concurrent_acp_sessions: default_max_concurrent_acp_sessions(),
            locale: LocalePreference::System,
            default_cwd: None,
            default_acp_permission_mode: DefaultAcpPermissionMode::Ask,
            auto_deliver_canvas_artifacts: false,
            canvas_observer: CanvasObserverSettings::default(),
            check_updates_on_startup: true,
            skipped_update_version: None,
        }
    }
}

/// Normalize and validate a cross-platform global hotkey string (e.g. `CommandOrControl+Shift+P`, `Alt+Space`).
pub fn normalize_hotkey_spec(raw: &str) -> Result<String, WidgetPkgError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(
            "globalHotkey cannot be empty".into(),
        ));
    }

    let mut modifiers = Vec::new();
    let mut key: Option<String> = None;

    for part in trimmed.split('+') {
        let token = part.trim();
        if token.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid empty token in shortcut '{raw}'"
            )));
        }
        let lower = token.to_ascii_lowercase();
        let canonical_mod = match lower.as_str() {
            "cmdorctrl" | "commandorcontrol" | "cmdorcontrol" | "commandorctrl" => {
                Some("CommandOrControl")
            }
            "cmd" | "command" | "super" | "meta" | "win" => Some("Super"),
            "ctrl" | "control" => Some("Control"),
            "alt" | "option" | "opt" => Some("Alt"),
            "shift" => Some("Shift"),
            _ => None,
        };

        if let Some(m) = canonical_mod {
            if !modifiers.contains(&m) {
                modifiers.push(m);
            }
        } else {
            if key.is_some() {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "shortcut '{raw}' must specify exactly one non-modifier key"
                )));
            }
            let normalized_key = match lower.as_str() {
                "space" | " " => "Space".to_string(),
                "esc" | "escape" => "Escape".to_string(),
                "enter" | "return" => "Enter".to_string(),
                "tab" => "Tab".to_string(),
                "backspace" => "Backspace".to_string(),
                "delete" | "del" => "Delete".to_string(),
                "insert" | "ins" => "Insert".to_string(),
                "home" => "Home".to_string(),
                "end" => "End".to_string(),
                "pageup" => "PageUp".to_string(),
                "pagedown" => "PageDown".to_string(),
                "up" | "arrowup" => "ArrowUp".to_string(),
                "down" | "arrowdown" => "ArrowDown".to_string(),
                "left" | "arrowleft" => "ArrowLeft".to_string(),
                "right" | "arrowright" => "ArrowRight".to_string(),
                "backquote" | "`" => "Backquote".to_string(),
                "minus" | "-" => "Minus".to_string(),
                "equal" | "=" => "Equal".to_string(),
                "bracketleft" | "[" => "BracketLeft".to_string(),
                "bracketright" | "]" => "BracketRight".to_string(),
                "backslash" | "\\" => "Backslash".to_string(),
                "semicolon" | ";" => "Semicolon".to_string(),
                "quote" | "'" => "Quote".to_string(),
                "comma" | "," => "Comma".to_string(),
                "period" | "." => "Period".to_string(),
                "slash" | "/" => "Slash".to_string(),
                "numpadadd" | "numadd" | "numpadplus" | "numplus" => "NumpadAdd".to_string(),
                "numpadsubtract" | "numsubtract" => "NumpadSubtract".to_string(),
                "numpadmultiply" | "nummultiply" => "NumpadMultiply".to_string(),
                "numpaddivide" | "numdivide" => "NumpadDivide".to_string(),
                "numpaddecimal" | "numdecimal" => "NumpadDecimal".to_string(),
                "numpadenter" | "numenter" => "NumpadEnter".to_string(),
                "numpadequal" | "numequal" => "NumpadEqual".to_string(),
                _ if (lower.starts_with("numpad") && lower.len() == 7
                    || lower.starts_with("num") && lower.len() == 4)
                    && lower.as_bytes().last().is_some_and(u8::is_ascii_digit) =>
                {
                    let digit = lower.chars().last().unwrap_or('0');
                    format!("Numpad{digit}")
                }
                _ if token.len() == 1 && token.chars().all(|c| c.is_ascii_alphanumeric()) => {
                    token.to_ascii_uppercase()
                }
                _ if lower.starts_with('f')
                    && lower[1..]
                        .parse::<u8>()
                        .is_ok_and(|n| (1..=24).contains(&n)) =>
                {
                    token.to_ascii_uppercase()
                }
                _ => token.to_string(),
            };
            key = Some(normalized_key);
        }
    }

    let main_key = key.ok_or_else(|| {
        WidgetPkgError::InvalidManifest(format!("shortcut '{raw}' is missing a main key"))
    })?;

    let is_fn_key = main_key.starts_with('F')
        && main_key[1..]
            .parse::<u8>()
            .is_ok_and(|n| (1..=24).contains(&n));
    if modifiers.is_empty() && !is_fn_key {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "global shortcut '{raw}' must include at least one modifier key (e.g. Alt+Space or CommandOrControl+Shift+P)"
        )));
    }

    let mut parts: Vec<String> = modifiers.into_iter().map(ToString::to_string).collect();
    parts.push(main_key);
    Ok(parts.join("+"))
}

impl DesktopSettings {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        if self.active_canvas_id.trim().is_empty() {
            self.active_canvas_id = default_canvas_id();
        } else {
            self.active_canvas_id = self.active_canvas_id.trim().to_string();
        }

        if self.global_hotkey_enabled || !self.global_hotkey.trim().is_empty() {
            self.global_hotkey = normalize_hotkey_spec(&self.global_hotkey)?;
        } else {
            self.global_hotkey = default_global_hotkey();
        }
        self.edge_summon = self.edge_summon.normalized()?;

        let resolved_locale = self.locale.resolve();
        let mut used_hotkeys: Vec<(&str, &str)> = Vec::new();
        if self.global_hotkey_enabled {
            let main_label = if resolved_locale.is_zh() {
                "主全局快捷键"
            } else {
                "Primary global shortcut"
            };
            used_hotkeys.push((main_label, self.global_hotkey.as_str()));
        }
        for dir in EdgeDirection::ALL {
            let slot = self.edge_summon.slot(dir);
            if slot.enabled {
                if let Some((other_label, _)) = used_hotkeys
                    .iter()
                    .find(|(_, existing)| existing.eq_ignore_ascii_case(&slot.hotkey))
                {
                    let msg = if resolved_locale.is_zh() {
                        format!(
                            "快捷键冲突：{}与{}不能使用相同组合键（{}）",
                            dir.label(resolved_locale),
                            other_label,
                            slot.hotkey
                        )
                    } else {
                        format!(
                            "Shortcut conflict: {} and {} cannot use the same hotkey ({})",
                            dir.label(resolved_locale),
                            other_label,
                            slot.hotkey
                        )
                    };
                    return Err(WidgetPkgError::InvalidManifest(msg));
                }
                used_hotkeys.push((dir.label(resolved_locale), slot.hotkey.as_str()));
            }
        }

        self.max_active_html_sandboxes = self.max_active_html_sandboxes.clamp(1, 12);
        self.max_concurrent_acp_sessions = self.max_concurrent_acp_sessions.clamp(1, 32);
        self.canvas_observer = self.canvas_observer.normalized()?;
        if let Some(raw_cwd) = self.default_cwd.take() {
            let trimmed = raw_cwd.trim();
            if crate::config::contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "defaultCwd contains forbidden control characters".into(),
                ));
            }
            if !trimmed.is_empty() {
                self.default_cwd = Some(trimmed.to_string());
            }
        }
        if let Some(raw_skipped) = self.skipped_update_version.take() {
            let trimmed = raw_skipped.trim();
            if crate::config::contains_control_chars(trimmed) {
                return Err(WidgetPkgError::InvalidManifest(
                    "skippedUpdateVersion contains forbidden control characters".into(),
                ));
            }
            let normalized_ver = normalize_app_version(trimmed);
            if !normalized_ver.is_empty() {
                self.skipped_update_version = Some(normalized_ver);
            }
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_and_validates_cross_platform_global_hotkeys() {
        assert_eq!(
            normalize_hotkey_spec("cmdorctrl + shift + p").expect("norm"),
            "CommandOrControl+Shift+P"
        );
        assert_eq!(
            normalize_hotkey_spec("Option+space").expect("norm alt+space"),
            "Alt+Space"
        );
        assert!(normalize_hotkey_spec("P").is_err());
        assert!(normalize_hotkey_spec("Alt+").is_err());
        assert!(normalize_hotkey_spec("").is_err());
        assert!(normalize_hotkey_spec("CommandOrControl+Shift").is_err());
        assert_eq!(normalize_hotkey_spec("F12").expect("fn key"), "F12");
        assert_eq!(
            normalize_hotkey_spec("control + alt + `").expect("norm ctrl+alt+backquote"),
            "Control+Alt+Backquote"
        );
        assert_eq!(
            normalize_hotkey_spec("CommandOrControl+Control+BracketLeft")
                .expect("norm cmd+ctrl+bracketleft"),
            "CommandOrControl+Control+BracketLeft"
        );
        assert_eq!(
            normalize_hotkey_spec("alt + num0").expect("norm alt+numpad0"),
            "Alt+Numpad0"
        );
        assert_eq!(
            normalize_hotkey_spec("alt + minus").expect("norm alt+minus"),
            "Alt+Minus"
        );
        assert_eq!(
            normalize_hotkey_spec("alt + ,").expect("norm alt+comma"),
            "Alt+Comma"
        );
    }

    #[test]
    fn normalizes_edge_summon_slots_and_detects_hotkey_conflicts() {
        let legacy: DesktopSettings = serde_json::from_value(json!({
            "alwaysOnTop": true,
            "activeCanvasId": "default"
        }))
        .expect("deserialize legacy desktop settings");
        assert!(!legacy.edge_summon.left.enabled);
        assert!(!legacy.edge_summon.right.enabled);
        assert!(!legacy.edge_summon.top.enabled);
        assert!(!legacy.edge_summon.bottom.enabled);
        assert_eq!(legacy.edge_summon.left.size_percent, 30);
        assert_eq!(legacy.edge_summon.right.size_percent, 30);
        assert_eq!(legacy.edge_summon.top.size_percent, 35);
        assert_eq!(legacy.edge_summon.bottom.size_percent, 35);

        let mut custom = DesktopSettings::default();
        custom.edge_summon.left.enabled = true;
        custom.edge_summon.left.hotkey = "option + left".into();
        custom.edge_summon.left.size_percent = 10;
        custom.edge_summon.top.enabled = true;
        custom.edge_summon.top.hotkey = "cmdorctrl + alt + up".into();
        custom.edge_summon.top.size_percent = 90;
        let normalized = custom.normalized().expect("valid edge settings");
        assert_eq!(normalized.edge_summon.left.hotkey, "Alt+ArrowLeft");
        assert_eq!(normalized.edge_summon.left.size_percent, 20);
        assert_eq!(
            normalized.edge_summon.top.hotkey,
            "CommandOrControl+Alt+ArrowUp"
        );
        assert_eq!(normalized.edge_summon.top.size_percent, 60);

        let mut main_conflict = DesktopSettings::default();
        main_conflict.edge_summon.right.enabled = true;
        main_conflict.edge_summon.right.hotkey = "cmdorctrl+shift+p".into();
        assert!(main_conflict.normalized().is_err());

        let mut edge_conflict = DesktopSettings::default();
        edge_conflict.edge_summon.left.enabled = true;
        edge_conflict.edge_summon.left.hotkey = "Alt+1".into();
        edge_conflict.edge_summon.bottom.enabled = true;
        edge_conflict.edge_summon.bottom.hotkey = "option+1".into();
        assert!(edge_conflict.normalized().is_err());

        let mut disabled_no_conflict = DesktopSettings::default();
        disabled_no_conflict.edge_summon.left.enabled = false;
        disabled_no_conflict.edge_summon.left.hotkey = DEFAULT_GLOBAL_HOTKEY.into();
        assert!(disabled_no_conflict.normalized().is_ok());
    }

    #[test]
    fn normalizes_locale_and_falls_back_for_legacy_settings() {
        let legacy: DesktopSettings = serde_json::from_value(json!({
            "alwaysOnTop": true,
            "activeCanvasId": "default"
        }))
        .expect("legacy desktop settings without locale should deserialize");
        assert_eq!(legacy.locale, LocalePreference::System);

        let zh: DesktopSettings =
            serde_json::from_value(json!({ "locale": "zh-CN" })).expect("zh-CN locale");
        assert_eq!(zh.locale, LocalePreference::ZhCn);
        assert_eq!(zh.locale.resolve(), ResolvedLocale::ZhCn);

        let en: DesktopSettings =
            serde_json::from_value(json!({ "locale": "en-US" })).expect("en-US locale");
        assert_eq!(en.locale, LocalePreference::EnUs);
        assert_eq!(en.locale.resolve(), ResolvedLocale::EnUs);

        assert_eq!(parse_locale_hint("zh"), ResolvedLocale::ZhCn);
        assert_eq!(parse_locale_hint("zh-Hans-CN"), ResolvedLocale::ZhCn);
        assert_eq!(parse_locale_hint("zh_TW.UTF-8"), ResolvedLocale::ZhCn);
        assert_eq!(parse_locale_hint("en-GB"), ResolvedLocale::EnUs);
        assert_eq!(parse_locale_hint("fr-FR"), ResolvedLocale::EnUs);

        let mut en_conflict = DesktopSettings {
            locale: LocalePreference::EnUs,
            ..DesktopSettings::default()
        };
        en_conflict.edge_summon.right.enabled = true;
        en_conflict.edge_summon.right.hotkey = DEFAULT_GLOBAL_HOTKEY.into();
        let err = en_conflict
            .normalized()
            .expect_err("expected hotkey conflict")
            .to_string();
        assert!(err.contains("Shortcut conflict"));
        assert!(!err.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
    }

    #[test]
    fn defaults_and_clamps_max_concurrent_acp_sessions() {
        let legacy: DesktopSettings = serde_json::from_value(json!({
            "activeCanvasId": "default"
        }))
        .expect("legacy desktop settings");
        assert_eq!(
            legacy.max_concurrent_acp_sessions,
            DEFAULT_MAX_CONCURRENT_ACP_SESSIONS
        );

        let low = DesktopSettings {
            max_concurrent_acp_sessions: 0,
            ..DesktopSettings::default()
        }
        .normalized()
        .expect("normalize low");
        assert_eq!(low.max_concurrent_acp_sessions, 1);

        let high = DesktopSettings {
            max_concurrent_acp_sessions: 99,
            ..DesktopSettings::default()
        }
        .normalized()
        .expect("normalize high");
        assert_eq!(high.max_concurrent_acp_sessions, 32);
    }

    #[test]
    fn defaults_and_normalizes_default_acp_permission_mode_with_legacy_compat() {
        let legacy: DesktopSettings = serde_json::from_value(json!({
            "activeCanvasId": "default"
        }))
        .expect("legacy settings without defaultAcpPermissionMode");
        assert_eq!(
            legacy.default_acp_permission_mode,
            DefaultAcpPermissionMode::Ask
        );
        assert_eq!(legacy.default_acp_permission_mode.as_str(), "ask");
        assert_eq!(
            legacy.default_acp_permission_mode.to_acp_permission_mode(),
            AcpPermissionMode::Ask
        );

        let null_val: DesktopSettings = serde_json::from_value(json!({
            "defaultAcpPermissionMode": null
        }))
        .expect("null defaultAcpPermissionMode falls back to ask");
        assert_eq!(
            null_val.default_acp_permission_mode,
            DefaultAcpPermissionMode::Ask
        );

        let auto_allow: DesktopSettings = serde_json::from_value(json!({
            "defaultAcpPermissionMode": "auto_allow"
        }))
        .expect("auto_allow");
        assert_eq!(
            auto_allow.default_acp_permission_mode,
            DefaultAcpPermissionMode::AutoAllow
        );
        assert_eq!(
            auto_allow.default_acp_permission_mode.as_str(),
            "auto_allow"
        );
        assert_eq!(
            auto_allow
                .default_acp_permission_mode
                .to_acp_permission_mode(),
            AcpPermissionMode::AutoSession
        );

        let plan: DesktopSettings = serde_json::from_value(json!({
            "defaultAcpPermissionMode": "plan"
        }))
        .expect("plan");
        assert_eq!(
            plan.default_acp_permission_mode,
            DefaultAcpPermissionMode::Plan
        );
        assert_eq!(plan.default_acp_permission_mode.as_str(), "plan");
        assert_eq!(
            plan.default_acp_permission_mode.to_acp_permission_mode(),
            AcpPermissionMode::ReadOnly
        );

        let legacy_alias_auto: DesktopSettings = serde_json::from_value(json!({
            "defaultAcpPermissionMode": "auto_session"
        }))
        .expect("legacy auto_session alias");
        assert_eq!(
            legacy_alias_auto.default_acp_permission_mode,
            DefaultAcpPermissionMode::AutoAllow
        );

        let legacy_alias_plan: DesktopSettings = serde_json::from_value(json!({
            "defaultAcpPermissionMode": "read_only"
        }))
        .expect("legacy read_only alias");
        assert_eq!(
            legacy_alias_plan.default_acp_permission_mode,
            DefaultAcpPermissionMode::Plan
        );

        assert!(serde_json::from_value::<DesktopSettings>(json!({
            "defaultAcpPermissionMode": "invalid_mode"
        }))
        .is_err());

        for mode in [
            DefaultAcpPermissionMode::Ask,
            DefaultAcpPermissionMode::AutoAllow,
            DefaultAcpPermissionMode::Plan,
        ] {
            let acp_mode = mode.to_acp_permission_mode();
            assert_eq!(
                DefaultAcpPermissionMode::from_acp_permission_mode(acp_mode),
                mode
            );
            assert_eq!(DefaultAcpPermissionMode::parse(mode.as_str()), Some(mode));
        }
    }

    #[test]
    fn defaults_and_roundtrips_auto_resume_acp_sessions_on_restart() {
        let legacy: DesktopSettings = serde_json::from_value(json!({
            "activeCanvasId": "default"
        }))
        .expect("legacy desktop settings without autoResumeAcpSessionsOnRestart");
        assert!(legacy.auto_resume_acp_sessions_on_restart);

        let disabled: DesktopSettings = serde_json::from_value(json!({
            "autoResumeAcpSessionsOnRestart": false
        }))
        .expect("deserialize autoResumeAcpSessionsOnRestart=false");
        assert!(!disabled.auto_resume_acp_sessions_on_restart);
        let normalized = disabled.normalized().expect("normalize disabled");
        assert!(!normalized.auto_resume_acp_sessions_on_restart);
        let serialized = serde_json::to_value(&normalized).expect("serialize");
        assert_eq!(serialized["autoResumeAcpSessionsOnRestart"], json!(false));
    }

    #[test]
    fn parses_macos_apple_languages_and_apple_locale_outputs() {
        assert_eq!(
            parse_macos_apple_languages_output("(\n    \"zh-Hans-CN\",\n    \"en-US\"\n)\n"),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            parse_macos_apple_languages_output("(\n    \"en-US\",\n    \"zh-Hans-CN\"\n)\n"),
            Some("en-US")
        );
        assert_eq!(
            parse_macos_apple_languages_output("(\"zh-Hant-TW\", \"en\")"),
            Some("zh-Hant-TW")
        );
        assert_eq!(
            parse_macos_apple_languages_output("(\n    en\n)"),
            Some("en")
        );
        assert_eq!(parse_macos_apple_languages_output("(\n)"), None);
        assert_eq!(parse_macos_apple_languages_output("   "), None);

        assert_eq!(parse_macos_apple_locale_output("zh_CN\n"), Some("zh_CN"));
        assert_eq!(
            parse_macos_apple_locale_output("\"en_US@rg=cnzzzz\"\n"),
            Some("en_US@rg=cnzzzz")
        );
        assert_eq!(parse_macos_apple_locale_output("C.UTF-8\n"), None);
        assert_eq!(parse_macos_apple_locale_output("POSIX\n"), None);
    }

    #[test]
    fn system_locale_prioritizes_env_vars_and_uses_os_fallback_when_unset() {
        // 1. PULSE_HUB_LOCALE overrides OS fallback and lower-priority env vars
        let resolved = detect_system_locale_with_sources(
            |k| match k {
                "PULSE_HUB_LOCALE" => Some("en-US".into()),
                "LANG" => Some("zh_CN.UTF-8".into()),
                _ => None,
            },
            || Some(ResolvedLocale::ZhCn),
        );
        assert_eq!(resolved, ResolvedLocale::EnUs);

        // 2. LANG=zh_CN.UTF-8 takes precedence over en-US OS fallback
        let resolved_lang = detect_system_locale_with_sources(
            |k| match k {
                "LANG" => Some("zh_CN.UTF-8".into()),
                _ => None,
            },
            || Some(ResolvedLocale::EnUs),
        );
        assert_eq!(resolved_lang, ResolvedLocale::ZhCn);

        // 3. Unset or C/POSIX env vars fall through to OS fallback (macOS GUI process case)
        let resolved_gui = detect_system_locale_with_sources(
            |k| match k {
                "LC_ALL" => Some("C".into()),
                "LANG" => Some("POSIX.UTF-8".into()),
                _ => None,
            },
            || Some(ResolvedLocale::ZhCn),
        );
        assert_eq!(resolved_gui, ResolvedLocale::ZhCn);

        // 4. Missing env vars + unavailable OS fallback safely degrade to en-US
        let resolved_default = detect_system_locale_with_sources(|_| None, || None);
        assert_eq!(resolved_default, ResolvedLocale::EnUs);
    }

    #[test]
    fn defaults_and_normalizes_canvas_observer_settings() {
        let legacy: DesktopSettings = serde_json::from_value(json!({
            "activeCanvasId": "default"
        }))
        .expect("legacy desktop settings without canvasObserver");
        assert!(!legacy.canvas_observer.enabled);
        assert_eq!(legacy.canvas_observer.engine, None);
        assert_eq!(legacy.canvas_observer.model, None);
        assert_eq!(legacy.canvas_observer.thought_level, None);
        assert_eq!(
            legacy.canvas_observer.min_tool_calls,
            DEFAULT_CANVAS_OBSERVER_MIN_TOOL_CALLS
        );
        assert_eq!(
            legacy.canvas_observer.min_duration_sec,
            DEFAULT_CANVAS_OBSERVER_MIN_DURATION_SEC
        );
        assert_eq!(
            legacy.canvas_observer.throttle_sec,
            DEFAULT_CANVAS_OBSERVER_THROTTLE_SEC
        );
        assert_eq!(
            legacy.canvas_observer.max_updates_per_turn,
            DEFAULT_CANVAS_OBSERVER_MAX_UPDATES_PER_TURN
        );

        let normalized = DesktopSettings {
            canvas_observer: CanvasObserverSettings {
                enabled: true,
                engine: Some(" Claude-Code ".into()),
                model: Some("  claude-haiku-4-5 ".into()),
                thought_level: Some(" low ".into()),
                min_tool_calls: 0,
                min_duration_sec: 9999,
                throttle_sec: 0,
                max_updates_per_turn: 999,
            },
            ..DesktopSettings::default()
        }
        .normalized()
        .expect("normalize valid canvasObserver");
        assert!(normalized.canvas_observer.enabled);
        assert_eq!(normalized.canvas_observer.engine.as_deref(), Some("claude"));
        assert_eq!(
            normalized.canvas_observer.model.as_deref(),
            Some("claude-haiku-4-5")
        );
        assert_eq!(
            normalized.canvas_observer.thought_level.as_deref(),
            Some("low")
        );
        assert_eq!(
            normalized.canvas_observer.min_tool_calls,
            CANVAS_OBSERVER_MIN_TOOL_CALLS_MIN
        );
        assert_eq!(
            normalized.canvas_observer.min_duration_sec,
            CANVAS_OBSERVER_MIN_DURATION_SEC_MAX
        );
        assert_eq!(
            normalized.canvas_observer.throttle_sec,
            CANVAS_OBSERVER_THROTTLE_SEC_MIN
        );
        assert_eq!(
            normalized.canvas_observer.max_updates_per_turn,
            CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MAX
        );

        let bad_engine = DesktopSettings {
            canvas_observer: CanvasObserverSettings {
                engine: Some("unknown-engine".into()),
                ..CanvasObserverSettings::default()
            },
            ..DesktopSettings::default()
        };
        assert!(bad_engine.normalized().is_err());

        let bad_ctrl = DesktopSettings {
            canvas_observer: CanvasObserverSettings {
                model: Some("haiku\nrm".into()),
                ..CanvasObserverSettings::default()
            },
            ..DesktopSettings::default()
        };
        assert!(bad_ctrl.normalized().is_err());
    }
}
