use crate::layout::default_canvas_id;
use crate::WidgetPkgError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub const DEFAULT_ACP_CARD_WIDTH: u32 = 360;
pub const DEFAULT_ACP_CARD_HEIGHT: u32 = 280;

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
pub struct AcpDispatchSource {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Normalize supported permission mode strings into canonical values (`ask`, `auto_allow`, `plan`).
pub fn normalize_acp_permission_mode(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ask" | "interactive" | "default" | "confirm" => Some("ask"),
        "auto" | "auto_allow" | "auto-allow" | "allow_session" | "allow-session" | "bypass"
        | "bypasspermissions" => Some("auto_allow"),
        "plan" | "read_only" | "read-only" | "readonly" => Some("plan"),
        _ => None,
    }
}

/// Returns whether the permission mode requires interactive approval prompts.
pub fn acp_permission_mode_is_interactive(mode: Option<&str>) -> bool {
    !matches!(
        mode.and_then(normalize_acp_permission_mode),
        Some("auto_allow")
    )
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    #[serde(default)]
    pub archived: bool,
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    #[serde(default = "crate::default_true")]
    pub visible: bool,
    #[serde(default)]
    pub z_index: i32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub status: AcpSessionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AcpTimelineMessageKind {
    User,
    Assistant,
    Thought,
    Tool,
    Permission,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpTimelineEntry {
    pub id: String,
    pub seq: u64,
    pub kind: AcpTimelineMessageKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locations: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<AcpPermissionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<AcpPermissionDecision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AcpDispatchSource>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpMcpSessionSummary {
    pub session_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub is_current_canvas: bool,
    pub title: String,
    pub engine: String,
    pub model: Option<String>,
    pub cwd: String,
    pub remote_session_id: Option<String>,
    pub status: AcpSessionStatus,
    pub archived: bool,
    pub last_user_prompt: Option<String>,
    pub last_assistant_summary: Option<String>,
    pub message_count: usize,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpListResult {
    pub active_canvas_id: String,
    pub active_canvas_name: String,
    pub count: usize,
    pub sessions: Vec<AcpMcpSessionSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpPendingPermissionInfo {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<serde_json::Value>,
    #[serde(default)]
    pub options: Vec<AcpPermissionOption>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadTimelineMessage {
    pub id: String,
    pub seq: u64,
    pub kind: AcpTimelineMessageKind,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locations: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<AcpPermissionDecision>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<AcpPermissionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<AcpDispatchSource>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AcpReadResult {
    pub session_id: String,
    pub canvas_id: String,
    pub canvas_name: String,
    pub is_current_canvas: bool,
    pub title: String,
    pub engine: String,
    pub model: Option<String>,
    pub cwd: String,
    pub remote_session_id: Option<String>,
    pub status: AcpSessionStatus,
    pub last_error: Option<String>,
    pub archived: bool,
    pub include_tool_calls: bool,
    pub total_messages: usize,
    pub truncated: bool,
    pub pending_permissions: Vec<AcpPendingPermissionInfo>,
    pub messages: Vec<AcpReadTimelineMessage>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Strip Pulse Hub injected prompt preamble when deriving clean user prompt previews.
pub fn strip_injected_acp_prompt_context(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("[Pulse Hub ") {
        if let Some((_, tail)) = trimmed.rsplit_once("\nUser request:") {
            let clean = tail.trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    trimmed.to_string()
}

/// Collapse whitespace and truncate cleanly at a UTF-8 character boundary for compact summaries.
pub fn summarize_acp_preview(raw: &str, max_chars: usize) -> Option<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() || max_chars == 0 {
        return None;
    }
    let count = collapsed.chars().count();
    if count <= max_chars {
        return Some(collapsed);
    }
    let take = max_chars.saturating_sub(1);
    let prefix: String = collapsed.chars().take(take).collect();
    Some(format!("{prefix}…"))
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
    fn normalizes_acp_permission_modes_and_interactive_flag() {
        assert_eq!(normalize_acp_permission_mode("ask"), Some("ask"));
        assert_eq!(normalize_acp_permission_mode("interactive"), Some("ask"));
        assert_eq!(
            normalize_acp_permission_mode("auto_allow"),
            Some("auto_allow")
        );
        assert_eq!(normalize_acp_permission_mode("auto"), Some("auto_allow"));
        assert_eq!(normalize_acp_permission_mode("read-only"), Some("plan"));
        assert_eq!(normalize_acp_permission_mode("bogus"), None);
        assert!(acp_permission_mode_is_interactive(None));
        assert!(acp_permission_mode_is_interactive(Some("ask")));
        assert!(acp_permission_mode_is_interactive(Some("plan")));
        assert!(!acp_permission_mode_is_interactive(Some("auto_allow")));
    }

    #[test]
    fn acp_session_record_defaults_pinned_to_false_when_omitted() {
        let parsed: AcpSessionCardRecord = serde_json::from_value(serde_json::json!({
            "sessionId": "acp-1",
            "title": "Claude · repo",
            "engine": "claude",
            "cwd": "/tmp/repo",
            "x": 60.0,
            "y": 80.0,
            "w": 360,
            "h": 280
        }))
        .expect("deserialize legacy acp record");
        assert!(!parsed.pinned);
    }

    #[test]
    fn strips_injected_context_and_summarizes_previews_safely() {
        let wrapped = "[Pulse Hub ACP Session Context]\n- activeCanvasId: focus\n- sessionId: acp-1\n\nUser request:   检查 PR 状态  ";
        assert_eq!(strip_injected_acp_prompt_context(wrapped), "检查 PR 状态");
        assert_eq!(strip_injected_acp_prompt_context("普通问题"), "普通问题");
        assert_eq!(
            summarize_acp_preview("   hello \n\t world  ", 32).as_deref(),
            Some("hello world")
        );
        assert_eq!(
            summarize_acp_preview("你好世界和平", 4).as_deref(),
            Some("你好世…")
        );
        assert_eq!(summarize_acp_preview("   \n ", 10), None);
    }
}
