use crate::layout::default_canvas_id;
use crate::WidgetPkgError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub const DEFAULT_ACP_CARD_WIDTH: u32 = 360;
pub const DEFAULT_ACP_CARD_HEIGHT: u32 = 280;
pub const MAX_RECENT_ACP_CWDS: usize = 15;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AcpSessionStatus {
    #[default]
    Idle,
    Running,
    Waiting,
    Done,
    Error,
}

impl AcpSessionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Running => "running",
            Self::Waiting => "waiting",
            Self::Done => "done",
            Self::Error => "error",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "idle" => Some(Self::Idle),
            "running" => Some(Self::Running),
            "waiting" => Some(Self::Waiting),
            "done" => Some(Self::Done),
            "error" => Some(Self::Error),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AcpPermissionMode {
    #[default]
    Ask,
    AutoSession,
    ReadOnly,
}

impl AcpPermissionMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AutoSession => "auto_session",
            Self::ReadOnly => "read_only",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" => Some(Self::Ask),
            "auto_session" | "auto-session" | "autosession" => Some(Self::AutoSession),
            "read_only" | "read-only" | "readonly" => Some(Self::ReadOnly),
            _ => None,
        }
    }

    pub fn is_auto_allow(self) -> bool {
        matches!(self, Self::AutoSession)
    }

    pub fn is_read_only(self) -> bool {
        matches!(self, Self::ReadOnly)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AcpPermissionDecision {
    AllowOnce,
    AllowSession,
    Reject,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpModelOption {
    pub model_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AcpTimelineItem {
    User {
        id: String,
        text: String,
        ts: i64,
    },
    Thought {
        id: String,
        text: String,
        ts: i64,
    },
    Tool {
        id: String,
        #[serde(
            default,
            rename = "toolCallId",
            skip_serializing_if = "Option::is_none"
        )]
        tool_call_id: Option<String>,
        title: String,
        status: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        ts: i64,
    },
    Assistant {
        id: String,
        text: String,
        ts: i64,
    },
    Permission {
        id: String,
        #[serde(rename = "requestId")]
        request_id: String,
        title: String,
        #[serde(default, rename = "toolKind", skip_serializing_if = "Option::is_none")]
        tool_kind: Option<String>,
        #[serde(
            default,
            rename = "rawInputSummary",
            skip_serializing_if = "Option::is_none"
        )]
        raw_input_summary: Option<String>,
        #[serde(default)]
        options: Vec<AcpPermissionOption>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolution: Option<AcpPermissionDecision>,
        ts: i64,
    },
    Error {
        id: String,
        summary: String,
        hint: String,
        detail: String,
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionCardRecord {
    pub session_id: String,
    #[serde(default = "default_canvas_id")]
    pub canvas_id: String,
    pub title: String,
    pub engine: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    pub cwd: String,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    #[serde(default = "crate::default_true")]
    pub visible: bool,
    #[serde(default)]
    pub z_index: i32,
    #[serde(default)]
    pub status: AcpSessionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_models: Vec<AcpModelOption>,
    #[serde(default = "crate::default_true")]
    pub model_switch_supported: bool,
    #[serde(default)]
    pub permission_mode: AcpPermissionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timeline: Vec<AcpTimelineItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

pub fn normalize_cwd_for_history(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "/" || trimmed == "\\" {
        return trimmed.to_string();
    }
    // Preserve Windows drive root like `C:\` or `C:/`
    let bytes = trimmed.as_bytes();
    if bytes.len() == 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return trimmed.to_string();
    }
    let stripped = trimmed.trim_end_matches(['/', '\\']);
    if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
        return format!("{stripped}\\");
    }
    if stripped.is_empty() {
        trimmed.to_string()
    } else {
        stripped.to_string()
    }
}

fn same_cwd_history_entry(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

pub fn record_recent_cwd_list(existing: Vec<String>, cwd: &str, max_items: usize) -> Vec<String> {
    let normalized = normalize_cwd_for_history(cwd);
    if normalized.is_empty() || max_items == 0 {
        return existing;
    }
    let mut out = Vec::with_capacity(max_items.min(existing.len() + 1));
    out.push(normalized.clone());
    for item in existing {
        let candidate = normalize_cwd_for_history(&item);
        if candidate.is_empty() {
            continue;
        }
        if out
            .iter()
            .any(|seen| same_cwd_history_entry(seen, &candidate))
        {
            continue;
        }
        out.push(candidate);
        if out.len() >= max_items {
            break;
        }
    }
    out
}

pub fn remove_recent_cwd_list(existing: Vec<String>, cwd: &str) -> Vec<String> {
    let target = normalize_cwd_for_history(cwd);
    if target.is_empty() {
        return existing;
    }
    existing
        .into_iter()
        .map(|item| normalize_cwd_for_history(&item))
        .filter(|item| !item.is_empty() && !same_cwd_history_entry(item, &target))
        .collect()
}

pub fn extract_cwd_basename(cwd: &str) -> String {
    let trimmed = cwd.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return cwd.trim().to_string();
    }
    trimmed
        .rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
        .unwrap_or(trimmed)
        .to_string()
}

pub fn acp_engine_display_label(engine: &str) -> &'static str {
    match engine.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" | "claude-agent-acp" => "Claude Code",
        "codex" | "codex-cli" | "codex-acp" => "Codex",
        "agy" | "antigravity" => "AGY",
        "opencode" | "open-code" | "opencode-cli" => "OpenCode",
        _ => "Agent",
    }
}

pub fn derive_default_acp_title(engine: &str, cwd: &str) -> String {
    let label = acp_engine_display_label(engine);
    let base = extract_cwd_basename(cwd);
    if base.is_empty() {
        label.to_string()
    } else {
        format!("{label} · {base}")
    }
}

impl AcpSessionCardRecord {
    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        if self.session_id.trim().is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "acp sessionId cannot be empty".into(),
            ));
        }
        if self.engine.trim().is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "acp engine cannot be empty".into(),
            ));
        }
        if self.cwd.trim().is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "acp cwd cannot be empty".into(),
            ));
        }
        if self.w == 0 || self.h == 0 {
            return Err(WidgetPkgError::InvalidManifest(
                "acp session card dimensions must be > 0".into(),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_cwd_basename_and_derives_title_across_platforms() {
        assert_eq!(
            extract_cwd_basename("/Users/hongan/Documents/super/runtimes/pulse-hub/"),
            "pulse-hub"
        );
        assert_eq!(extract_cwd_basename(r"C:\workspace\my-app\"), "my-app");
        assert_eq!(
            derive_default_acp_title("claude", "/tmp/pulse-hub"),
            "Claude Code · pulse-hub"
        );
        assert_eq!(
            derive_default_acp_title("opencode", r"D:\dev\api"),
            "OpenCode · api"
        );
    }

    #[test]
    fn round_trips_acp_status_strings() {
        for status in [
            AcpSessionStatus::Idle,
            AcpSessionStatus::Running,
            AcpSessionStatus::Waiting,
            AcpSessionStatus::Done,
            AcpSessionStatus::Error,
        ] {
            assert_eq!(AcpSessionStatus::parse(status.as_str()), Some(status));
        }
        assert_eq!(AcpSessionStatus::parse("unknown"), None);
    }

    #[test]
    fn round_trips_permission_modes_and_dedups_recent_cwds() {
        for mode in [
            AcpPermissionMode::Ask,
            AcpPermissionMode::AutoSession,
            AcpPermissionMode::ReadOnly,
        ] {
            assert_eq!(AcpPermissionMode::parse(mode.as_str()), Some(mode));
        }
        assert_eq!(AcpPermissionMode::parse("invalid"), None);
        assert!(!AcpPermissionMode::Ask.is_auto_allow());
        assert!(AcpPermissionMode::AutoSession.is_auto_allow());
        assert!(AcpPermissionMode::ReadOnly.is_read_only());

        let mut list = vec![];
        list = record_recent_cwd_list(list, "/tmp/alpha/", 3);
        list = record_recent_cwd_list(list, "/tmp/beta", 3);
        list = record_recent_cwd_list(list, "/tmp/gamma", 3);
        assert_eq!(list, vec!["/tmp/gamma", "/tmp/beta", "/tmp/alpha"]);

        // Re-adding existing entry promotes to front without duplicating
        list = record_recent_cwd_list(list, "/tmp/alpha", 3);
        assert_eq!(list, vec!["/tmp/alpha", "/tmp/gamma", "/tmp/beta"]);

        // Adding a 4th item evicts the oldest
        list = record_recent_cwd_list(list, "/tmp/delta", 3);
        assert_eq!(list, vec!["/tmp/delta", "/tmp/alpha", "/tmp/gamma"]);

        // Removing an entry strips trailing slashes cleanly
        list = remove_recent_cwd_list(list, "/tmp/alpha/");
        assert_eq!(list, vec!["/tmp/delta", "/tmp/gamma"]);
    }
}
