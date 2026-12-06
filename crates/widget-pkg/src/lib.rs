pub mod config;
pub mod hitl;

pub use config::{
    collect_source_config_keys, contains_control_chars, is_color_config_field, is_safe_css_color,
    is_secret_config_field, is_valid_config_key, is_valid_secret_key, missing_required_config_keys,
    parse_template_tokens, resolve_command_args, resolve_effective_config,
    resolve_source_interval_sec, resolve_source_url, validate_config_schema_definition,
    validate_config_values, validate_single_config_template, validate_source_interval_spec,
    validate_url_template_against_permissions, IntervalSpec, TemplateToken,
};
pub use hitl::*;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};
use std::net::IpAddr;
use thiserror::Error;
use url::Url;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub mod notifications;
pub use notifications::*;

/// Maximum allowed size of a serialized/imported Widget Package (2 MB per AGENTS.md).
pub const MAX_PACKAGE_BYTES: usize = 2 * 1024 * 1024;

/// Cloud metadata IP explicitly blocked by security guardrails.
pub const CLOUD_METADATA_HOST: &str = "169.254.169.254";

/// Default canvas workspace identifier.
pub const DEFAULT_CANVAS_ID: &str = "default";

pub fn default_canvas_id() -> String {
    DEFAULT_CANVAS_ID.to_string()
}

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

/// Default canvas origin X coordinate (clears left canvas margin).
pub const CANVAS_DEFAULT_ORIGIN_X: f64 = 60.0;
/// Default canvas origin Y coordinate (clears top floating HUD dock).
pub const CANVAS_DEFAULT_ORIGIN_Y: f64 = 80.0;
/// Recommended gap between adjacent card outer frames in logical px.
pub const CANVAS_RECOMMENDED_GAP: f64 = 24.0;
/// Canvas layout grid snap increment in logical px.
pub const CANVAS_GRID_SNAP: f64 = 20.0;
/// Outer height of `.widget-drag-bar` (includes 1px bottom border under border-box).
pub const CARD_HEADER_HEIGHT: f64 = 30.0;
/// Estimated single-row height of `.widget-actions-bar` when `manifest.actions` is non-empty.
pub const DEFAULT_ACTION_BAR_HEIGHT: f64 = 40.0;
/// Outer `.widget-frame` border total per axis (`1px` left + `1px` right / `1px` top + `1px` bottom).
pub const CARD_FRAME_BORDER_PX: f64 = 2.0;

/// Supported local AI agent engines for declarative `agent_monitor` sources.
pub const SUPPORTED_AGENT_MONITOR_ENGINES: &[&str] = &["claude", "codex", "agy", "opencode"];
/// Default stale TTL (seconds) for pushed agent task updates (`agent.tasks.push`).
pub const DEFAULT_AGENT_STALE_TTL_SEC: u64 = 300;
/// Minimum allowed polling interval (milliseconds) for `agent_monitor` sources.
pub const MIN_AGENT_MONITOR_INTERVAL_MS: u64 = 500;

#[derive(Debug, Error)]
pub enum WidgetPkgError {
    #[error("invalid manifest: {0}")]
    InvalidManifest(String),
    #[error("invalid HITL payload: {0}")]
    InvalidHitl(String),
    #[error("network permission violation: {0}")]
    NetworkPermissionDenied(String),
    #[error("command permission violation: {0}")]
    CommandPermissionDenied(String),
    #[error("raw shell commands are forbidden in local_command: {0}")]
    ShellCommandForbidden(String),
    #[error("blocked cloud metadata host: {0}")]
    BlockedCloudMetadata(String),
    #[error("package exceeds maximum allowed size of {MAX_PACKAGE_BYTES} bytes (got {0})")]
    PackageTooLarge(usize),
    #[error("unsafe code detected in {file}: {reason}")]
    UnsafeCode { file: String, reason: String },
    #[error("archive error: {0}")]
    Archive(String),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RendererKind {
    Schema,
    Svg,
    CanvasWorker,
    HtmlSandbox,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSize {
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DataSourceSpec {
    pub id: String,
    #[serde(rename = "type")]
    pub source_type: String,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_get")]
    pub method: String,
    #[serde(default)]
    pub interval_sec: IntervalSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_ms: Option<u64>,
    pub topic: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub metrics: Vec<String>,
    #[serde(default)]
    pub engines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale_ttl_sec: Option<u64>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub priority: Option<String>,
}

impl Default for DataSourceSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            source_type: String::new(),
            url: String::new(),
            method: default_get(),
            interval_sec: IntervalSpec::Seconds(0),
            interval_ms: None,
            topic: String::new(),
            headers: HashMap::new(),
            metrics: Vec::new(),
            engines: Vec::new(),
            stale_ttl_sec: None,
            command: None,
            args: Vec::new(),
            priority: None,
        }
    }
}

fn default_get() -> String {
    "GET".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionSpec {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub action_type: String,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_post")]
    pub method: String,
    #[serde(default = "default_true")]
    pub requires_confirm: bool,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
}

fn default_post() -> String {
    "POST".to_string()
}

fn default_true() -> bool {
    true
}

fn default_global_hotkey() -> String {
    DEFAULT_GLOBAL_HOTKEY.to_string()
}

fn default_max_active_html_sandboxes() -> u32 {
    DEFAULT_MAX_ACTIVE_HTML_SANDBOXES
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPermissions {
    #[serde(default)]
    pub network: Vec<String>,
    #[serde(default)]
    pub commands: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetManifest {
    pub schema_version: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub renderer: RendererKind,
    pub default_size: WidgetSize,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub sources: Vec<DataSourceSpec>,
    #[serde(default)]
    pub permissions: WidgetPermissions,
    #[serde(default)]
    pub config_schema: Value,
    #[serde(default)]
    pub actions: Vec<ActionSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notification_presets: Vec<NotificationPreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPackage {
    pub manifest: WidgetManifest,
    #[serde(default)]
    pub logic_js: Option<String>,
    #[serde(default)]
    pub view_js: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_html: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BusEvent {
    pub topic: String,
    pub payload: Value,
    pub ts: i64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasInfo {
    pub id: String,
    pub name: String,
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLayoutItem {
    #[serde(default = "default_canvas_id")]
    pub canvas_id: String,
    pub widget_id: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub z_index: i32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CardChromeMetrics {
    pub header_height: f64,
    pub action_bar_height: f64,
    pub border_px: f64,
}

impl CardChromeMetrics {
    /// Total outer chrome height added around inner `.widget-content` height `h`.
    pub fn total_height(&self) -> f64 {
        self.header_height + self.action_bar_height + self.border_px
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderedBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasGeometry {
    pub safe_origin_x: f64,
    pub safe_origin_y: f64,
    pub recommended_gap: f64,
    pub grid_snap: f64,
    pub header_height: f64,
    pub default_action_bar_height: f64,
    pub frame_border_px: f64,
}

impl Default for CanvasGeometry {
    fn default() -> Self {
        Self {
            safe_origin_x: CANVAS_DEFAULT_ORIGIN_X,
            safe_origin_y: CANVAS_DEFAULT_ORIGIN_Y,
            recommended_gap: CANVAS_RECOMMENDED_GAP,
            grid_snap: CANVAS_GRID_SNAP,
            header_height: CARD_HEADER_HEIGHT,
            default_action_bar_height: DEFAULT_ACTION_BAR_HEIGHT,
            frame_border_px: CARD_FRAME_BORDER_PX,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderedLayoutEntry {
    pub canvas_id: String,
    pub widget_id: String,
    pub visible: bool,
    pub z_index: i32,
    pub rendered_box: RenderedBox,
    pub chrome: CardChromeMetrics,
}

/// Derive card chrome height/border overhead from a widget's visible manifest actions.
pub fn compute_card_chrome(widget: Option<&WidgetPackage>) -> CardChromeMetrics {
    let has_actions = widget.is_some_and(|pkg| {
        pkg.manifest.actions.iter().any(|action| {
            !(pkg.manifest.renderer == RendererKind::HtmlSandbox
                && action.action_type == "bus_publish"
                && !action.requires_confirm)
        })
    });
    CardChromeMetrics {
        header_height: CARD_HEADER_HEIGHT,
        action_bar_height: if has_actions {
            DEFAULT_ACTION_BAR_HEIGHT
        } else {
            0.0
        },
        border_px: CARD_FRAME_BORDER_PX,
    }
}

/// Compute the real outer `.widget-frame` bounding box from content `w`/`h` and card chrome.
pub fn compute_rendered_box(
    layout: &CanvasLayoutItem,
    widget: Option<&WidgetPackage>,
) -> RenderedBox {
    let chrome = compute_card_chrome(widget);
    RenderedBox {
        x: layout.x,
        y: layout.y,
        width: f64::from(layout.w) + chrome.border_px,
        height: f64::from(layout.h) + chrome.total_height(),
    }
}

/// Build an additive outer-geometry summary entry for a canvas layout item.
pub fn compute_rendered_layout_entry(
    layout: &CanvasLayoutItem,
    widget: Option<&WidgetPackage>,
) -> RenderedLayoutEntry {
    let chrome = compute_card_chrome(widget);
    let rendered_box = RenderedBox {
        x: layout.x,
        y: layout.y,
        width: f64::from(layout.w) + chrome.border_px,
        height: f64::from(layout.h) + chrome.total_height(),
    };
    RenderedLayoutEntry {
        canvas_id: layout.canvas_id.clone(),
        widget_id: layout.widget_id.clone(),
        visible: layout.visible,
        z_index: layout.z_index,
        rendered_box,
        chrome,
    }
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

    pub fn label_zh(self) -> &'static str {
        match self {
            Self::Left => "左边缘",
            Self::Right => "右边缘",
            Self::Top => "上边缘",
            Self::Bottom => "下边缘",
        }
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
    #[serde(default = "default_true")]
    pub auto_hide_on_blur: bool,
    #[serde(default = "default_true")]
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopSettings {
    pub always_on_top: bool,
    pub frameless_glass: bool,
    pub global_hotkey_enabled: bool,
    #[serde(default = "default_global_hotkey")]
    pub global_hotkey: String,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_canvas_id")]
    pub active_canvas_id: String,
    #[serde(default)]
    pub edge_summon: EdgeSummonConfig,
    #[serde(default = "default_max_active_html_sandboxes")]
    pub max_active_html_sandboxes: u32,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            always_on_top: false,
            frameless_glass: false,
            global_hotkey_enabled: true,
            global_hotkey: default_global_hotkey(),
            close_to_tray: true,
            active_canvas_id: default_canvas_id(),
            edge_summon: EdgeSummonConfig::default(),
            max_active_html_sandboxes: default_max_active_html_sandboxes(),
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
                "up" | "arrowup" => "ArrowUp".to_string(),
                "down" | "arrowdown" => "ArrowDown".to_string(),
                "left" | "arrowleft" => "ArrowLeft".to_string(),
                "right" | "arrowright" => "ArrowRight".to_string(),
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

        let mut used_hotkeys: Vec<(&str, &str)> = Vec::new();
        if self.global_hotkey_enabled {
            used_hotkeys.push(("主全局快捷键", self.global_hotkey.as_str()));
        }
        for dir in EdgeDirection::ALL {
            let slot = self.edge_summon.slot(dir);
            if slot.enabled {
                if let Some((other_label, _)) = used_hotkeys
                    .iter()
                    .find(|(_, existing)| existing.eq_ignore_ascii_case(&slot.hotkey))
                {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "快捷键冲突：{}与{}不能使用相同组合键（{}）",
                        dir.label_zh(),
                        other_label,
                        slot.hotkey
                    )));
                }
                used_hotkeys.push((dir.label_zh(), slot.hotkey.as_str()));
            }
        }

        self.max_active_html_sandboxes = self.max_active_html_sandboxes.clamp(1, 12);
        Ok(self)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetStateRecord {
    pub widget_id: String,
    pub state: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetConfigRecord {
    pub widget_id: String,
    pub config: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SandboxVerifyRequest {
    pub request_id: String,
    pub package: WidgetPackage,
    pub sample_event: BusEvent,
    #[serde(default)]
    pub sample_state: Value,
    #[serde(default)]
    pub sample_config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WidgetVerifyResult {
    pub passed: bool,
    pub valid: bool,
    pub id: String,
    pub frame_duration_ms: f64,
    pub within_frame_budget: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(default)]
    pub static_passed: bool,
    #[serde(default)]
    pub sandbox_executed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logic_duration_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_next_frame: Option<bool>,
}

impl WidgetVerifyResult {
    /// Construct a failed verification result with exact static or runtime error details.
    pub fn failure(
        id: impl Into<String>,
        static_passed: bool,
        sandbox_executed: bool,
        frame_duration_ms: f64,
        error: impl Into<String>,
    ) -> Self {
        Self {
            passed: false,
            valid: false,
            id: id.into(),
            frame_duration_ms,
            within_frame_budget: frame_duration_ms <= 8.0,
            runtime_error: Some(error.into()),
            warning: None,
            static_passed,
            sandbox_executed,
            logic_duration_ms: None,
            needs_next_frame: None,
        }
    }
}

/// Extract normalized `host` or `host:port` authority string from a URL.
pub fn extract_host_authority(raw_url: &str) -> Result<String, WidgetPkgError> {
    let parsed = Url::parse(raw_url)
        .map_err(|e| WidgetPkgError::InvalidManifest(format!("invalid URL '{raw_url}': {e}")))?;

    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "unsupported URL scheme '{scheme}' in '{raw_url}'"
        )));
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| WidgetPkgError::InvalidManifest(format!("missing host in '{raw_url}'")))?;

    if is_cloud_metadata_host(host) {
        return Err(WidgetPkgError::BlockedCloudMetadata(host.to_string()));
    }

    Ok(match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

/// Returns true if the host is the cloud instance metadata IP (169.254.169.254).
pub fn is_cloud_metadata_host(host: &str) -> bool {
    let trimmed = host.trim().trim_matches(|c| c == '[' || c == ']');
    if trimmed == CLOUD_METADATA_HOST {
        return true;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return ip.to_string() == CLOUD_METADATA_HOST;
    }
    false
}

/// Validate a URL against a manifest's `permissions.network` whitelist.
/// Internal/LAN hosts (`localhost`, `127.0.0.1`, RFC1918, `::1`) are allowed when explicitly declared.
pub fn validate_url_against_permissions(
    raw_url: &str,
    permissions: &WidgetPermissions,
) -> Result<(), WidgetPkgError> {
    let authority = extract_host_authority(raw_url)?;
    let parsed = Url::parse(raw_url)
        .map_err(|e| WidgetPkgError::InvalidManifest(format!("invalid URL '{raw_url}': {e}")))?;
    let host_only = parsed.host_str().unwrap_or_default();

    let allowed = permissions
        .network
        .iter()
        .any(|entry| entry == &authority || entry == host_only);

    if !allowed {
        return Err(WidgetPkgError::NetworkPermissionDenied(format!(
            "host '{authority}' is not declared in permissions.network"
        )));
    }
    Ok(())
}

/// Returns true if `cmd` is a raw shell interpreter (forbidden to prevent `sh -c` injection).
pub fn is_forbidden_shell(cmd: &str) -> bool {
    let base = std::path::Path::new(cmd)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(cmd)
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "sh" | "bash"
            | "zsh"
            | "fish"
            | "dash"
            | "cmd"
            | "cmd.exe"
            | "powershell"
            | "powershell.exe"
            | "pwsh"
            | "pwsh.exe"
    )
}

/// Validate a static `local_command` against forbidden shells, shell metacharacters, and whitelist.
pub fn validate_local_command(
    cmd: &str,
    permissions: &WidgetPermissions,
) -> Result<(), WidgetPkgError> {
    if cmd.contains("{{") || cmd.contains("}}") {
        return Err(WidgetPkgError::CommandPermissionDenied(format!(
            "command '{cmd}' cannot contain template placeholders"
        )));
    }
    if cmd
        .chars()
        .any(|c| c.is_whitespace() || ";|&$`><".contains(c))
    {
        return Err(WidgetPkgError::CommandPermissionDenied(format!(
            "command '{cmd}' contains forbidden whitespace or shell metacharacters"
        )));
    }
    if is_forbidden_shell(cmd) {
        return Err(WidgetPkgError::ShellCommandForbidden(cmd.to_string()));
    }
    if !permissions.commands.iter().any(|allowed| allowed == cmd) {
        return Err(WidgetPkgError::CommandPermissionDenied(format!(
            "command '{cmd}' is not declared in permissions.commands"
        )));
    }
    Ok(())
}

/// Validate a target Event Bus topic for a `bus_publish` action, rejecting empty, malformed,
/// or reserved internal `hub.*` system topics.
pub fn validate_bus_publish_topic<'a>(
    raw: Option<&'a str>,
    action_id: &str,
) -> Result<&'a str, WidgetPkgError> {
    let topic = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            WidgetPkgError::InvalidManifest(format!(
                "bus_publish action '{action_id}' must specify a non-empty 'topic'"
            ))
        })?;
    if topic.starts_with("hub.") {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "bus_publish action '{action_id}' cannot target reserved system topic '{topic}'"
        )));
    }
    if topic.len() > 128
        || !topic
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "bus_publish action '{action_id}' has invalid topic '{topic}'"
        )));
    }
    Ok(topic)
}

/// Static scan for forbidden APIs in sandboxed `logic.js` / `view.js`.
pub fn scan_sandbox_code(file: &str, code: &str) -> Result<(), WidgetPkgError> {
    const FORBIDDEN_PATTERNS: &[(&str, &str)] = &[
        (
            "importScripts",
            "importScripts is forbidden in widget sandbox",
        ),
        (
            "XMLHttpRequest",
            "XMLHttpRequest is forbidden in widget sandbox",
        ),
        ("WebSocket", "WebSocket is forbidden in widget sandbox"),
        ("EventSource", "EventSource is forbidden in widget sandbox"),
        (
            "localStorage",
            "localStorage is forbidden in widget sandbox",
        ),
        (
            "sessionStorage",
            "sessionStorage is forbidden in widget sandbox",
        ),
        ("indexedDB", "indexedDB is forbidden in widget sandbox"),
        (
            "__TAURI__",
            "direct Tauri IPC access is forbidden in widget sandbox",
        ),
        ("eval(", "eval() is forbidden in widget sandbox"),
    ];

    for (needle, reason) in FORBIDDEN_PATTERNS {
        if code.contains(needle) {
            return Err(WidgetPkgError::UnsafeCode {
                file: file.to_string(),
                reason: (*reason).to_string(),
            });
        }
    }
    Ok(())
}

impl WidgetManifest {
    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        if self.schema_version != "1.0" {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "unsupported schemaVersion '{}'",
                self.schema_version
            )));
        }
        if self.id.trim().is_empty()
            || !self
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
        {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "invalid widget id '{}'",
                self.id
            )));
        }
        if self.name.trim().is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "name cannot be empty".into(),
            ));
        }
        if self.default_size.w == 0 || self.default_size.h == 0 {
            return Err(WidgetPkgError::InvalidManifest(
                "defaultSize width and height must be > 0".into(),
            ));
        }

        for entry in &self.permissions.network {
            if entry.contains('*') || entry.contains("{{") || entry.contains("}}") {
                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                    "wildcard or templated host '{entry}' is forbidden in permissions.network"
                )));
            }
            let host_part = entry.split(':').next().unwrap_or(entry);
            if is_cloud_metadata_host(host_part) {
                return Err(WidgetPkgError::BlockedCloudMetadata(entry.clone()));
            }
        }

        for entry in &self.permissions.commands {
            if entry.contains('*')
                || entry.contains("{{")
                || entry.contains("}}")
                || entry.trim().is_empty()
            {
                return Err(WidgetPkgError::CommandPermissionDenied(format!(
                    "invalid, wildcard, or templated command '{entry}' in permissions.commands"
                )));
            }
            if is_forbidden_shell(entry) {
                return Err(WidgetPkgError::ShellCommandForbidden(entry.clone()));
            }
        }

        validate_config_schema_definition(&self.config_schema)?;

        for src in &self.sources {
            if src.topic.trim().is_empty() {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "source '{}' topic cannot be empty",
                    src.id
                )));
            }
            match src.source_type.as_str() {
                "http_poll" => {
                    validate_source_interval_spec(&self.config_schema, &src.id, &src.interval_sec)?;
                    validate_url_template_against_permissions(&src.url, &self.permissions)?;
                    for tok in parse_template_tokens(&src.url)? {
                        if let TemplateToken::Config(key) = tok {
                            if is_secret_config_field(&self.config_schema, &key) {
                                return Err(WidgetPkgError::NetworkPermissionDenied(format!(
                                    "source '{}' URL cannot reference secret field '{key}'; inject secrets in headers instead",
                                    src.id
                                )));
                            }
                        }
                    }
                    for (hdr_key, hdr_val) in &src.headers {
                        if contains_control_chars(hdr_key) || contains_control_chars(hdr_val) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "source '{}' header '{hdr_key}' contains forbidden control characters",
                                src.id
                            )));
                        }
                        let _ = parse_template_tokens(hdr_val)?;
                    }
                }
                "system_metrics" => {
                    validate_source_interval_spec(&self.config_schema, &src.id, &src.interval_sec)?;
                    const ALLOWED_METRICS: &[&str] = &["cpu", "memory"];
                    if src.metrics.is_empty() {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "system_metrics source '{}' must specify at least one metric (cpu, memory)",
                            src.id
                        )));
                    }
                    for m in &src.metrics {
                        if !ALLOWED_METRICS.contains(&m.as_str()) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "unsupported system metric '{}' in source '{}'",
                                m, src.id
                            )));
                        }
                    }
                }
                "local_command" => {
                    validate_source_interval_spec(&self.config_schema, &src.id, &src.interval_sec)?;
                    let cmd = src
                        .command
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            WidgetPkgError::InvalidManifest(format!(
                                "local_command source '{}' must specify 'command'",
                                src.id
                            ))
                        })?;
                    validate_local_command(cmd, &self.permissions)?;
                    for arg in &src.args {
                        if contains_control_chars(arg) {
                            return Err(WidgetPkgError::CommandPermissionDenied(format!(
                                "local_command source '{}' arg contains control characters",
                                src.id
                            )));
                        }
                        for tok in parse_template_tokens(arg)? {
                            match tok {
                                TemplateToken::Config(key) => {
                                    if is_secret_config_field(&self.config_schema, &key) {
                                        return Err(WidgetPkgError::CommandPermissionDenied(
                                            format!(
                                                "local_command source '{}' args cannot reference secret field '{key}'",
                                                src.id
                                            ),
                                        ));
                                    }
                                }
                                TemplateToken::Secret(_) | TemplateToken::SecretFromConfig(_) => {
                                    return Err(WidgetPkgError::CommandPermissionDenied(
                                        format!(
                                            "local_command source '{}' args cannot reference {{{{secret:...}}}}",
                                            src.id
                                        ),
                                    ));
                                }
                                TemplateToken::Literal(_) => {}
                            }
                        }
                    }
                }
                "agent_monitor" => {
                    if let Some(ms) = src.interval_ms {
                        if ms < MIN_AGENT_MONITOR_INTERVAL_MS {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "agent_monitor source '{}' intervalMs must be >= {MIN_AGENT_MONITOR_INTERVAL_MS}",
                                src.id
                            )));
                        }
                        if matches!(src.interval_sec, IntervalSpec::Template(_)) {
                            validate_source_interval_spec(
                                &self.config_schema,
                                &src.id,
                                &src.interval_sec,
                            )?;
                        }
                    } else if matches!(src.interval_sec, IntervalSpec::Seconds(0)) {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "agent_monitor source '{}' must specify intervalSec >= 1 or intervalMs >= {MIN_AGENT_MONITOR_INTERVAL_MS}",
                            src.id
                        )));
                    } else {
                        validate_source_interval_spec(
                            &self.config_schema,
                            &src.id,
                            &src.interval_sec,
                        )?;
                    }
                    if let Some(ttl) = src.stale_ttl_sec {
                        if ttl == 0 {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "agent_monitor source '{}' staleTtlSec must be >= 1",
                                src.id
                            )));
                        }
                    }
                    let mut seen_engines = std::collections::HashSet::new();
                    for engine in &src.engines {
                        if !SUPPORTED_AGENT_MONITOR_ENGINES.contains(&engine.as_str()) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "unsupported agent_monitor engine '{}' in source '{}'",
                                engine, src.id
                            )));
                        }
                        if !seen_engines.insert(engine.as_str()) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "duplicate agent_monitor engine '{}' in source '{}'",
                                engine, src.id
                            )));
                        }
                    }
                    if src.command.as_deref().is_some_and(|c| !c.trim().is_empty())
                        || !src.url.trim().is_empty()
                    {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "agent_monitor source '{}' is read-only and must not specify 'url' or 'command'",
                            src.id
                        )));
                    }
                }
                other => {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "unsupported source type '{other}'"
                    )));
                }
            }
        }

        let mut seen_action_ids = std::collections::HashSet::new();
        for action in &self.actions {
            if action.id.trim().is_empty() || action.label.trim().is_empty() {
                return Err(WidgetPkgError::InvalidManifest(
                    "action id and label cannot be empty".into(),
                ));
            }
            if !seen_action_ids.insert(action.id.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate action id '{}'",
                    action.id
                )));
            }
            match action.action_type.as_str() {
                "http_webhook" => {
                    validate_url_template_against_permissions(&action.url, &self.permissions)?;
                    for (hdr_key, hdr_val) in &action.headers {
                        if contains_control_chars(hdr_key) || contains_control_chars(hdr_val) {
                            return Err(WidgetPkgError::InvalidManifest(format!(
                                "action '{}' header '{hdr_key}' contains forbidden control characters",
                                action.id
                            )));
                        }
                        let _ = parse_template_tokens(hdr_val)?;
                    }
                    let method = action.method.trim().to_ascii_uppercase();
                    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
                        return Err(WidgetPkgError::InvalidManifest(format!(
                            "unsupported HTTP method '{}' in action '{}'",
                            action.method, action.id
                        )));
                    }
                }
                "bus_publish" => {
                    validate_bus_publish_topic(action.topic.as_deref(), &action.id)?;
                }
                other => {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "unsupported action type '{other}' in action '{}'",
                        action.id
                    )));
                }
            }
        }

        let mut seen_preset_ids = std::collections::HashSet::new();
        for preset in &self.notification_presets {
            preset.validate()?;
            if !seen_preset_ids.insert(preset.id.as_str()) {
                return Err(WidgetPkgError::InvalidManifest(format!(
                    "duplicate notificationPreset id '{}'",
                    preset.id
                )));
            }
        }

        Ok(())
    }
}

impl WidgetPackage {
    /// Resolve the active HTML document for `html-sandbox` widgets (`view.html` preferred,
    /// falling back to `view_js` when supplied as an inline single-file HTML payload).
    pub fn effective_view_html(&self) -> Option<&str> {
        if let Some(html) = self.view_html.as_deref().filter(|s| !s.trim().is_empty()) {
            return Some(html);
        }
        if self.manifest.renderer == RendererKind::HtmlSandbox && !self.view_js.trim().is_empty() {
            return Some(self.view_js.as_str());
        }
        None
    }

    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        self.manifest.validate()?;

        let approx_size = serde_json::to_vec(&self.manifest)?.len()
            + self.logic_js.as_ref().map_or(0, String::len)
            + self.view_js.len()
            + self.view_html.as_ref().map_or(0, String::len);
        if approx_size > MAX_PACKAGE_BYTES {
            return Err(WidgetPkgError::PackageTooLarge(approx_size));
        }

        if let Some(logic) = &self.logic_js {
            scan_sandbox_code("logic.js", logic)?;
        }

        match self.manifest.renderer {
            RendererKind::HtmlSandbox => {
                let html = self.effective_view_html().ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(
                        "html-sandbox widget requires non-empty view.html (viewHtml) or viewJs"
                            .into(),
                    )
                })?;
                scan_sandbox_code("view.html", html)?;
                if self
                    .view_html
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty())
                    && !self.view_js.trim().is_empty()
                {
                    scan_sandbox_code("view.js", &self.view_js)?;
                }
            }
            RendererKind::Schema | RendererKind::Svg | RendererKind::CanvasWorker => {
                if self.view_js.trim().is_empty() {
                    return Err(WidgetPkgError::InvalidManifest(
                        "widget requires non-empty view.js".into(),
                    ));
                }
                scan_sandbox_code("view.js", &self.view_js)?;
            }
        }
        Ok(())
    }

    /// Export this widget package into a shareable `.pulsewidget` ZIP byte buffer.
    pub fn export_zip_bytes(&self) -> Result<Vec<u8>, WidgetPkgError> {
        self.validate()?;
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut buf);
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

            let manifest_json = serde_json::to_string_pretty(&self.manifest)?;
            zip.start_file("manifest.json", options)
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            zip.write_all(manifest_json.as_bytes())
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;

            if let Some(logic) = &self.logic_js {
                zip.start_file("logic.js", options)
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
                zip.write_all(logic.as_bytes())
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            }

            if let Some(html) = &self.view_html {
                zip.start_file("view.html", options)
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
                zip.write_all(html.as_bytes())
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            }

            if !self.view_js.is_empty() {
                zip.start_file("view.js", options)
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
                zip.write_all(self.view_js.as_bytes())
                    .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            }

            zip.finish()
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
        }

        let bytes = buf.into_inner();
        if bytes.len() > MAX_PACKAGE_BYTES {
            return Err(WidgetPkgError::PackageTooLarge(bytes.len()));
        }
        Ok(bytes)
    }

    /// Import and strictly validate a `.pulsewidget` ZIP byte buffer.
    pub fn import_zip_bytes(bytes: &[u8]) -> Result<Self, WidgetPkgError> {
        if bytes.len() > MAX_PACKAGE_BYTES {
            return Err(WidgetPkgError::PackageTooLarge(bytes.len()));
        }
        let cursor = Cursor::new(bytes);
        let mut archive =
            ZipArchive::new(cursor).map_err(|e| WidgetPkgError::Archive(e.to_string()))?;

        let mut manifest_str: Option<String> = None;
        let mut logic_js: Option<String> = None;
        let mut view_js: Option<String> = None;
        let mut view_html: Option<String> = None;
        let mut total_uncompressed: usize = 0;

        for idx in 0..archive.len() {
            let mut file = archive
                .by_index(idx)
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            let name = file.name().to_string();
            let mut content = String::new();
            file.read_to_string(&mut content)
                .map_err(|e| WidgetPkgError::Archive(e.to_string()))?;
            total_uncompressed = total_uncompressed.saturating_add(content.len());
            if total_uncompressed > MAX_PACKAGE_BYTES {
                return Err(WidgetPkgError::PackageTooLarge(total_uncompressed));
            }
            match name.as_str() {
                "manifest.json" => manifest_str = Some(content),
                "logic.js" => logic_js = Some(content),
                "view.js" => view_js = Some(content),
                "view.html" => view_html = Some(content),
                _ => {}
            }
        }

        let manifest_raw = manifest_str
            .ok_or_else(|| WidgetPkgError::InvalidManifest("missing manifest.json".into()))?;
        let manifest: WidgetManifest = serde_json::from_str(&manifest_raw)?;
        let view = match manifest.renderer {
            RendererKind::HtmlSandbox => {
                if view_html.is_none() && view_js.is_none() {
                    return Err(WidgetPkgError::InvalidManifest(
                        "missing view.html or view.js".into(),
                    ));
                }
                view_js.unwrap_or_default()
            }
            RendererKind::Schema | RendererKind::Svg | RendererKind::CanvasWorker => {
                view_js.ok_or_else(|| WidgetPkgError::InvalidManifest("missing view.js".into()))?
            }
        };

        let pkg = Self {
            manifest,
            logic_js,
            view_js: view,
            view_html,
        };
        pkg.validate()?;
        Ok(pkg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_manifest() -> WidgetManifest {
        WidgetManifest {
            schema_version: "1.0".into(),
            id: "com.pulsehub.sample".into(),
            name: "Sample".into(),
            version: "0.1.0".into(),
            author: "agent:test".into(),
            renderer: RendererKind::CanvasWorker,
            default_size: WidgetSize { w: 320, h: 180 },
            topics: vec!["system.pulse".into()],
            sources: vec![DataSourceSpec {
                id: "local-ollama".into(),
                source_type: "http_poll".into(),
                url: "http://127.0.0.1:11434/api/ps".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(10),
                topic: "system.pulse".into(),
                ..DataSourceSpec::default()
            }],
            permissions: WidgetPermissions {
                network: vec!["127.0.0.1:11434".into()],
                commands: vec![],
            },
            config_schema: json!({}),
            actions: vec![],
            notification_presets: vec![],
        }
    }

    #[test]
    fn allows_declared_localhost_and_lan_hosts() {
        let mut m = sample_manifest();
        m.sources.push(DataSourceSpec {
            id: "lan-ha".into(),
            source_type: "http_poll".into(),
            url: "http://192.168.1.50:8123/api/states".into(),
            method: "GET".into(),
            interval_sec: IntervalSpec::Seconds(15),
            topic: "home.states".into(),
            ..DataSourceSpec::default()
        });
        m.permissions.network.push("192.168.1.50:8123".into());
        assert!(m.validate().is_ok());
    }

    #[test]
    fn blocks_cloud_metadata_host() {
        let mut m = sample_manifest();
        m.sources[0].url = "http://169.254.169.254/latest/meta-data/".into();
        m.permissions.network = vec!["169.254.169.254".into()];
        let err = m.validate().unwrap_err();
        assert!(matches!(err, WidgetPkgError::BlockedCloudMetadata(_)));
    }

    #[test]
    fn rejects_wildcard_network_permissions() {
        let mut m = sample_manifest();
        m.permissions.network = vec!["*.example.com".into()];
        let err = m.validate().unwrap_err();
        assert!(matches!(err, WidgetPkgError::NetworkPermissionDenied(_)));
    }

    #[test]
    fn rejects_undeclared_source_host() {
        let mut m = sample_manifest();
        m.permissions.network = vec!["api.github.com".into()];
        let err = m.validate().unwrap_err();
        assert!(matches!(err, WidgetPkgError::NetworkPermissionDenied(_)));
    }

    #[test]
    fn detects_forbidden_sandbox_apis() {
        let pkg = WidgetPackage {
            manifest: sample_manifest(),
            logic_js: Some("export function onEvent() { return eval('1+1'); }".into()),
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        assert!(matches!(
            pkg.validate(),
            Err(WidgetPkgError::UnsafeCode { .. })
        ));
    }

    #[test]
    fn exports_and_reimports_pulsewidget_zip() {
        let pkg = WidgetPackage {
            manifest: sample_manifest(),
            logic_js: Some(
                "export function onEvent(e, s) { return { ...s, v: e.payload }; }".into(),
            ),
            view_js: "export function render(ctx, s) { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("zip export");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("zip import");
        assert_eq!(pkg, restored);
    }

    #[test]
    fn validates_local_command_whitelist_and_blocks_raw_shells() {
        let mut m = sample_manifest();
        m.sources.push(DataSourceSpec {
            id: "git-ver".into(),
            source_type: "local_command".into(),
            method: "GET".into(),
            interval_sec: IntervalSpec::Seconds(10),
            topic: "dev.git".into(),
            command: Some("git".into()),
            args: vec!["--version".into()],
            ..DataSourceSpec::default()
        });
        // Undeclared -> denied
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::CommandPermissionDenied(_))
        ));

        // Declared -> allowed
        m.permissions.commands.push("git".into());
        assert!(m.validate().is_ok());

        // Raw shell -> always forbidden even if declared
        m.sources.last_mut().expect("src").command = Some("sh".into());
        m.permissions.commands.push("sh".into());
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::ShellCommandForbidden(_))
        ));
    }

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
    }

    #[test]
    fn normalizes_edge_summon_slots_and_detects_hotkey_conflicts() {
        // Legacy payload without edgeSummon fills safe disabled defaults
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

        // Size percent clamping and hotkey normalization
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

        // Conflict with main global hotkey when both enabled -> error
        let mut main_conflict = DesktopSettings::default();
        main_conflict.edge_summon.right.enabled = true;
        main_conflict.edge_summon.right.hotkey = "cmdorctrl+shift+p".into();
        assert!(main_conflict.normalized().is_err());

        // Conflict between two enabled edges -> error
        let mut edge_conflict = DesktopSettings::default();
        edge_conflict.edge_summon.left.enabled = true;
        edge_conflict.edge_summon.left.hotkey = "Alt+1".into();
        edge_conflict.edge_summon.bottom.enabled = true;
        edge_conflict.edge_summon.bottom.hotkey = "option+1".into();
        assert!(edge_conflict.normalized().is_err());

        // Disabled edge does not trigger conflict even if matching main hotkey
        let mut disabled_no_conflict = DesktopSettings::default();
        disabled_no_conflict.edge_summon.left.enabled = false;
        disabled_no_conflict.edge_summon.left.hotkey = DEFAULT_GLOBAL_HOTKEY.into();
        assert!(disabled_no_conflict.normalized().is_ok());
    }

    #[test]
    fn canvas_layout_item_defaults_canvas_id_for_legacy_payloads() {
        let legacy: CanvasLayoutItem = serde_json::from_value(json!({
            "widgetId": "com.pulsehub.radar",
            "x": 10.0,
            "y": 20.0,
            "w": 300,
            "h": 180
        }))
        .expect("deserialize legacy layout");
        assert_eq!(legacy.canvas_id, DEFAULT_CANVAS_ID);
        assert!(legacy.visible);
    }

    #[test]
    fn validates_actions_against_network_whitelist_and_roundtrips_headers_body() {
        let mut m = sample_manifest();
        m.actions.push(ActionSpec {
            id: "restart".into(),
            label: "Restart Service".into(),
            action_type: "http_webhook".into(),
            url: "http://127.0.0.1:11434/api/restart".into(),
            method: "POST".into(),
            requires_confirm: true,
            headers: HashMap::from([("Authorization".into(), "Bearer {{secret:api_tok}}".into())]),
            body: Some(json!({ "force": true })),
            topic: None,
        });
        assert!(m.validate().is_ok());

        let pkg = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("zip export with actions");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("zip import with actions");
        assert_eq!(restored.manifest.actions, m.actions);

        // Undeclared action host -> denied
        let mut undeclared = sample_manifest();
        undeclared.actions.push(ActionSpec {
            id: "evil".into(),
            label: "Evil".into(),
            action_type: "http_webhook".into(),
            url: "https://evil.example.com/hook".into(),
            method: "POST".into(),
            requires_confirm: true,
            headers: HashMap::new(),
            body: None,
            topic: None,
        });
        assert!(matches!(
            undeclared.validate(),
            Err(WidgetPkgError::NetworkPermissionDenied(_))
        ));

        // Cloud metadata action host -> blocked even if declared
        let mut metadata = sample_manifest();
        metadata.permissions.network.push("169.254.169.254".into());
        metadata.actions.push(ActionSpec {
            id: "meta".into(),
            label: "Meta".into(),
            action_type: "http_webhook".into(),
            url: "http://169.254.169.254/latest/meta-data/".into(),
            method: "GET".into(),
            requires_confirm: false,
            headers: HashMap::new(),
            body: None,
            topic: None,
        });
        assert!(matches!(
            metadata.validate(),
            Err(WidgetPkgError::BlockedCloudMetadata(_))
        ));
    }

    #[test]
    fn validates_and_roundtrips_all_bundled_widgets() {
        let widgets_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../widgets");
        let entries: Vec<_> = std::fs::read_dir(&widgets_dir)
            .expect("read widgets dir")
            .filter_map(Result::ok)
            .filter(|e| e.path().is_dir())
            .collect();

        assert!(
            entries.len() >= 6,
            "expected at least 6 built-in example widgets, found {}",
            entries.len()
        );

        let mut widget_ids = std::collections::HashSet::new();
        let mut renderers = std::collections::HashSet::new();
        let mut source_types = std::collections::HashSet::new();

        for entry in entries {
            let dir = entry.path();
            let manifest_raw = std::fs::read_to_string(dir.join("manifest.json"))
                .expect("read widget manifest.json");
            let manifest: WidgetManifest =
                serde_json::from_str(&manifest_raw).expect("parse widget manifest.json");
            let logic_path = dir.join("logic.js");
            let logic_js = if logic_path.exists() {
                Some(std::fs::read_to_string(logic_path).expect("read logic.js"))
            } else {
                None
            };
            let view_js_path = dir.join("view.js");
            let view_js = if view_js_path.exists() {
                std::fs::read_to_string(view_js_path).expect("read widget view.js")
            } else {
                String::new()
            };
            let view_html_path = dir.join("view.html");
            let view_html = if view_html_path.exists() {
                Some(std::fs::read_to_string(view_html_path).expect("read widget view.html"))
            } else {
                None
            };

            let pkg = WidgetPackage {
                manifest,
                logic_js,
                view_js,
                view_html,
            };
            pkg.validate()
                .unwrap_or_else(|e| panic!("widget {} failed validation: {e}", pkg.manifest.id));

            let zip_bytes = pkg.export_zip_bytes().expect("export .pulsewidget");
            let restored = WidgetPackage::import_zip_bytes(&zip_bytes).expect("reimport zip");
            assert_eq!(pkg, restored);

            widget_ids.insert(pkg.manifest.id.clone());
            renderers.insert(format!("{:?}", pkg.manifest.renderer));
            for src in &pkg.manifest.sources {
                source_types.insert(src.source_type.clone());
            }
        }

        for expected_id in [
            "com.pulsehub.pulse-radar",
            "com.pulsehub.service-metrics",
            "com.pulsehub.activity-heatmap",
            "com.pulsehub.quick-scratchpad",
            "com.pulsehub.mini-kanban",
            "com.pulsehub.daily-briefing",
            "com.pulsehub.agent-radar",
        ] {
            assert!(
                widget_ids.contains(expected_id),
                "expected bundled showcase widget '{expected_id}' to exist"
            );
        }
        assert!(renderers.contains("CanvasWorker"));
        assert!(renderers.contains("Svg"));
        assert!(renderers.contains("Schema"));
        assert!(renderers.contains("HtmlSandbox"));
        assert!(source_types.contains("system_metrics"));
        assert!(source_types.contains("local_command"));
        assert!(source_types.contains("http_poll"));
        assert!(source_types.contains("agent_monitor"));
    }

    #[test]
    fn validates_bus_publish_actions_and_blocks_reserved_hub_topics() {
        let mut m = sample_manifest();
        m.sources.clear();
        m.permissions.network.clear();
        m.actions.push(ActionSpec {
            id: "publish_snippet".into(),
            label: "Publish Snippet".into(),
            action_type: "bus_publish".into(),
            url: String::new(),
            method: "POST".into(),
            requires_confirm: false,
            headers: HashMap::new(),
            body: Some(json!({ "action": "publish_snippet" })),
            topic: Some("notes.updated".into()),
        });
        assert!(m.validate().is_ok());

        let pkg = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };
        let bytes = pkg.export_zip_bytes().expect("export bus_publish zip");
        let restored = WidgetPackage::import_zip_bytes(&bytes).expect("import bus_publish zip");
        assert_eq!(restored.manifest.actions, m.actions);

        let mut missing_topic = m.clone();
        missing_topic.actions[0].topic = Some("   ".into());
        assert!(matches!(
            missing_topic.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut reserved_topic = m;
        reserved_topic.actions[0].topic = Some("hub.widget.updated".into());
        assert!(matches!(
            reserved_topic.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));
    }

    #[test]
    fn validates_roundtrips_and_enforces_guardrails_on_html_sandbox_packages() {
        let mut m = sample_manifest();
        m.id = "com.pulsehub.html-demo".into();
        m.renderer = RendererKind::HtmlSandbox;
        m.sources.clear();
        m.permissions.network.clear();

        // Missing both view.html and view.js -> rejected
        let empty = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: String::new(),
            view_html: None,
        };
        assert!(matches!(
            empty.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Forbidden API in view.html -> rejected by static scan
        let unsafe_html = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: String::new(),
            view_html: Some("<div>hi</div><script>window.__TAURI__.invoke('x')</script>".into()),
        };
        assert!(matches!(
            unsafe_html.validate(),
            Err(WidgetPkgError::UnsafeCode { .. })
        ));

        // Exceeding 2 MB limit -> rejected
        let oversized = WidgetPackage {
            manifest: m.clone(),
            logic_js: None,
            view_js: String::new(),
            view_html: Some("a".repeat(MAX_PACKAGE_BYTES + 1)),
        };
        assert!(matches!(
            oversized.validate(),
            Err(WidgetPkgError::PackageTooLarge(_))
        ));

        // Valid view.html -> roundtrips via .pulsewidget ZIP
        let valid_html = WidgetPackage {
            manifest: m.clone(),
            logic_js: Some("export function onEvent(e, s) { return { ...s, ts: e.ts }; }".into()),
            view_js: String::new(),
            view_html: Some(
                "<!doctype html><html><body><button onclick=\"window.pulseHub.triggerAction('ping')\">Go</button></body></html>".into(),
            ),
        };
        assert_eq!(
            valid_html.effective_view_html(),
            valid_html.view_html.as_deref()
        );
        let zip_bytes = valid_html
            .export_zip_bytes()
            .expect("export html-sandbox zip");
        let restored = WidgetPackage::import_zip_bytes(&zip_bytes).expect("import html-sandbox");
        assert_eq!(valid_html, restored);

        // Fallback single-file HTML passed via viewJs without viewHtml also works
        let via_view_js = WidgetPackage {
            manifest: m,
            logic_js: None,
            view_js: "<div>Inline HTML via viewJs</div>".into(),
            view_html: None,
        };
        assert_eq!(
            via_view_js.effective_view_html(),
            Some("<div>Inline HTML via viewJs</div>")
        );
        let js_zip = via_view_js
            .export_zip_bytes()
            .expect("export viewJs html-sandbox");
        let js_restored = WidgetPackage::import_zip_bytes(&js_zip).expect("import viewJs html");
        assert_eq!(via_view_js, js_restored);
    }

    #[test]
    fn validates_config_templates_in_sources_and_blocks_url_authority_or_secret_abuse() {
        let mut m = sample_manifest();
        m.permissions = WidgetPermissions {
            network: vec!["api.github.com".into()],
            commands: vec!["git".into()],
        };
        m.config_schema = json!({
            "type": "object",
            "required": ["repo", "apiToken"],
            "properties": {
                "repo": { "type": "string" },
                "apiToken": { "type": "string", "format": "secret" },
                "pollSec": { "type": "integer", "default": 30, "minimum": 5, "maximum": 300 },
                "mode": { "type": "string", "enum": ["fast", "full"], "default": "fast" },
                "overrideBg": { "type": "string", "format": "color" }
            }
        });
        m.sources = vec![
            DataSourceSpec {
                id: "gh".into(),
                source_type: "http_poll".into(),
                url: "https://api.github.com/repos/{{config:repo}}?mode={{config:mode}}".into(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Template("{{config:pollSec}}".into()),
                topic: "dev.github".into(),
                headers: HashMap::from([
                    ("Authorization".into(), "Bearer {{config:apiToken}}".into()),
                    ("X-Mode".into(), "{{config:mode}}".into()),
                ]),
                ..DataSourceSpec::default()
            },
            DataSourceSpec {
                id: "git-local".into(),
                source_type: "local_command".into(),
                url: String::new(),
                method: "GET".into(),
                interval_sec: IntervalSpec::Seconds(15),
                topic: "dev.git".into(),
                command: Some("git".into()),
                args: vec!["-C".into(), "{{config:repo}}".into(), "status".into()],
                ..DataSourceSpec::default()
            },
        ];
        assert!(m.validate().is_ok());

        // Reject host/port/userinfo templating in URL
        for bad_url in [
            "https://{{config:host}}/repos/a/b",
            "https://api.github.com:{{config:port}}/repos/a/b",
            "https://{{config:user}}@api.github.com/repos/a/b",
            "https://api.github.com{{config:suffix}}",
            "https://api.github.com/repos/{{config:apiToken}}",
            "https://api.github.com/repos?tok={{secret:raw_tok}}",
        ] {
            let mut bad = m.clone();
            bad.sources[0].url = bad_url.into();
            assert!(
                bad.validate().is_err(),
                "expected URL '{bad_url}' to be rejected"
            );
        }

        // Reject secret config fields or {{secret:...}} in local_command.args or intervalSec
        let mut secret_in_arg = m.clone();
        secret_in_arg.sources[1].args = vec!["{{config:apiToken}}".into()];
        assert!(matches!(
            secret_in_arg.validate(),
            Err(WidgetPkgError::CommandPermissionDenied(_))
        ));

        let mut secret_in_interval = m.clone();
        secret_in_interval.sources[0].interval_sec =
            IntervalSpec::Template("{{config:apiToken}}".into());
        assert!(secret_in_interval.validate().is_err());

        let mut templated_cmd = m.clone();
        templated_cmd.sources[1].command = Some("{{config:cmd}}".into());
        templated_cmd
            .permissions
            .commands
            .push("{{config:cmd}}".into());
        assert!(matches!(
            templated_cmd.validate(),
            Err(WidgetPkgError::CommandPermissionDenied(_))
        ));

        // Runtime URL resolution must preserve declared host & block control chars
        let effective = resolve_effective_config(
            &m.config_schema,
            Some(&json!({ "repo": "One-h/pulse-hub", "apiToken": "gh_pat" })),
        );
        let resolved_url = resolve_source_url(
            &m.sources[0].url,
            &m.permissions,
            &m.config_schema,
            &effective,
        )
        .expect("valid templated URL");
        assert_eq!(
            resolved_url,
            "https://api.github.com/repos/One-h/pulse-hub?mode=fast"
        );

        let crlf_effective = resolve_effective_config(
            &m.config_schema,
            Some(&json!({ "repo": "a/b\r\nHost: evil.com", "apiToken": "gh_pat" })),
        );
        assert!(resolve_source_url(
            &m.sources[0].url,
            &m.permissions,
            &m.config_schema,
            &crlf_effective,
        )
        .is_err());

        // Validate config schema bounds, required, enum, and safe CSS colors
        assert!(validate_config_values(&m.config_schema, &json!({ "repo": "a/b" })).is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({ "repo": "a/b", "apiToken": "gh_pat", "pollSec": 1 })
        )
        .is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({ "repo": "a/b", "apiToken": "gh_pat", "mode": "invalid" })
        )
        .is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({
                "repo": "a/b",
                "apiToken": "gh_pat",
                "overrideBg": "url(https://evil.com/x.png)"
            })
        )
        .is_err());
        assert!(validate_config_values(
            &m.config_schema,
            &json!({
                "repo": "a/b",
                "apiToken": "gh_pat",
                "pollSec": 60,
                "mode": "full",
                "overrideBg": "#0f172a"
            })
        )
        .is_ok());
    }

    #[test]
    fn computes_rendered_box_and_chrome_for_widgets_with_and_without_actions() {
        let mut manifest_no_actions = sample_manifest();
        manifest_no_actions.actions.clear();
        let pkg_plain = WidgetPackage {
            manifest: manifest_no_actions.clone(),
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        let mut manifest_with_actions = manifest_no_actions;
        manifest_with_actions.actions = vec![ActionSpec {
            id: "ping".into(),
            label: "Ping".into(),
            action_type: "http_webhook".into(),
            url: "http://127.0.0.1:4820/api/v1/health".into(),
            method: "GET".into(),
            requires_confirm: false,
            headers: HashMap::new(),
            body: None,
            topic: None,
        }];
        let pkg_actions = WidgetPackage {
            manifest: manifest_with_actions,
            logic_js: None,
            view_js: "export function render() { return false; }".into(),
            view_html: None,
        };

        let layout = CanvasLayoutItem {
            canvas_id: DEFAULT_CANVAS_ID.into(),
            widget_id: pkg_plain.manifest.id.clone(),
            x: 60.0,
            y: 80.0,
            w: 320,
            h: 180,
            visible: true,
            z_index: 1,
        };

        let entry_plain = compute_rendered_layout_entry(&layout, Some(&pkg_plain));
        assert_eq!(entry_plain.chrome.header_height, 30.0);
        assert_eq!(entry_plain.chrome.action_bar_height, 0.0);
        assert_eq!(entry_plain.chrome.border_px, 2.0);
        assert_eq!(
            entry_plain.rendered_box,
            RenderedBox {
                x: 60.0,
                y: 80.0,
                width: 322.0,
                height: 212.0,
            }
        );

        let entry_actions = compute_rendered_layout_entry(&layout, Some(&pkg_actions));
        assert_eq!(entry_actions.chrome.action_bar_height, 40.0);
        assert_eq!(
            entry_actions.rendered_box,
            RenderedBox {
                x: 60.0,
                y: 80.0,
                width: 322.0,
                height: 252.0,
            }
        );

        // Missing widget fallback assumes no action bar
        let entry_missing = compute_rendered_layout_entry(&layout, None);
        assert_eq!(entry_missing.rendered_box, entry_plain.rendered_box);
    }

    #[test]
    fn validates_notification_rules_presets_and_settings() {
        let mut m = sample_manifest();
        m.notification_presets.push(NotificationPreset {
            id: "cpu-hot".into(),
            name: "CPU High".into(),
            description: Some("CPU sustained above 90%".into()),
            topic: "system.pulse".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "cpuPercent".into(),
                op: ConditionOperator::Gt,
                value: Some(json!(90)),
            }],
            for_sec: 60,
            cooldown_sec: 300,
            actions: NotificationActions {
                os_notification: Some(OsNotificationAction {
                    enabled: true,
                    title: "CPU High".into(),
                    body: "{{cpuPercent}}%".into(),
                }),
                highlight_widget_id: Some("com.pulsehub.sample".into()),
                summon_edge: Some(EdgeDirection::Right),
            },
        });
        assert!(m.validate().is_ok());

        // Duplicate preset IDs must fail validation
        let dup_preset = m.notification_presets[0].clone();
        m.notification_presets.push(dup_preset);
        assert!(matches!(
            m.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Numeric condition without finite number fails normalization
        let bad_rule = NotificationRule {
            id: "r1".into(),
            name: "Bad".into(),
            enabled: true,
            topic: "system.pulse".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "cpuPercent".into(),
                op: ConditionOperator::Gt,
                value: Some(json!("not-a-number")),
            }],
            for_sec: 0,
            cooldown_sec: 300,
            actions: NotificationActions::default(),
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        };
        assert!(matches!(
            bad_rule.normalized(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Quiet hours normalization & validation
        let valid_settings = NotificationSettings {
            notifications_muted: true,
            quiet_hours: Some(QuietHoursConfig {
                enabled: true,
                start_hhmm: "23:5".into(),
                end_hhmm: "7:30".into(),
            }),
        }
        .normalized()
        .expect("valid settings");
        let qh = valid_settings.quiet_hours.expect("qh");
        assert_eq!(qh.start_hhmm, "23:05");
        assert_eq!(qh.end_hhmm, "07:30");

        let bad_settings = NotificationSettings {
            notifications_muted: false,
            quiet_hours: Some(QuietHoursConfig {
                enabled: true,
                start_hhmm: "25:00".into(),
                end_hhmm: "08:00".into(),
            }),
        };
        assert!(bad_settings.normalized().is_err());
    }

    #[test]
    fn validates_agent_monitor_source_rules_and_rejects_unsafe_fields() {
        let mut m = sample_manifest();
        m.permissions.network.clear();
        m.sources = vec![DataSourceSpec {
            id: "agent-radar".into(),
            source_type: "agent_monitor".into(),
            interval_ms: Some(3000),
            topic: "agent.tasks.status".into(),
            engines: vec![
                "claude".into(),
                "codex".into(),
                "agy".into(),
                "opencode".into(),
            ],
            stale_ttl_sec: Some(300),
            priority: Some("high".into()),
            ..DataSourceSpec::default()
        }];
        assert!(m.validate().is_ok());

        // Also valid with intervalSec only and empty engines (defaults to all 4 at runtime)
        let mut fallback_interval = m.clone();
        fallback_interval.sources[0].interval_ms = None;
        fallback_interval.sources[0].interval_sec = IntervalSpec::Seconds(5);
        fallback_interval.sources[0].engines.clear();
        assert!(fallback_interval.validate().is_ok());

        // Rejects unknown engine
        let mut unknown_engine = m.clone();
        unknown_engine.sources[0].engines.push("bash".into());
        assert!(matches!(
            unknown_engine.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Rejects duplicate engine
        let mut dup_engine = m.clone();
        dup_engine.sources[0].engines.push("claude".into());
        assert!(matches!(
            dup_engine.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Rejects overly aggressive polling interval (< 500ms)
        let mut fast_poll = m.clone();
        fast_poll.sources[0].interval_ms = Some(100);
        assert!(matches!(
            fast_poll.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Rejects missing interval when both intervalMs is None and intervalSec is 0
        let mut zero_interval = m.clone();
        zero_interval.sources[0].interval_ms = None;
        zero_interval.sources[0].interval_sec = IntervalSpec::Seconds(0);
        assert!(matches!(
            zero_interval.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Rejects zero staleTtlSec
        let mut zero_ttl = m.clone();
        zero_ttl.sources[0].stale_ttl_sec = Some(0);
        assert!(matches!(
            zero_ttl.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        // Rejects command or url smuggling on agent_monitor
        let mut with_cmd = m.clone();
        with_cmd.sources[0].command = Some("ps".into());
        assert!(matches!(
            with_cmd.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));

        let mut with_url = m;
        with_url.sources[0].url = "http://127.0.0.1:4820".into();
        assert!(matches!(
            with_url.validate(),
            Err(WidgetPkgError::InvalidManifest(_))
        ));
    }
}
