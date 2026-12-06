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

pub fn detect_system_locale() -> ResolvedLocale {
    for key in ["PULSE_HUB_LOCALE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty()
                && !trimmed.eq_ignore_ascii_case("c")
                && !trimmed.eq_ignore_ascii_case("posix")
            {
                return parse_locale_hint(trimmed);
            }
        }
    }
    ResolvedLocale::EnUs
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
            max_concurrent_acp_sessions: default_max_concurrent_acp_sessions(),
            locale: LocalePreference::System,
            default_cwd: None,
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
}
