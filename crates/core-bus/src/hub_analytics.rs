use crate::agent_monitor::normalize_engine_id;
use crate::privacy::redact_sensitive_string;
use serde::{Deserialize, Serialize};
use widget_pkg::{
    DEFAULT_HUB_ANALYTICS_WINDOW_HOURS, MAX_HUB_ANALYTICS_WINDOW_HOURS,
    MIN_HUB_ANALYTICS_WINDOW_HOURS,
};

pub const MAX_TOP_RULES: usize = 5;
pub const MAX_TOP_TOOLS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HubAnalyticsQuery {
    pub window_hours: u64,
    pub canvas_id: Option<String>,
    pub now_ms: i64,
}

impl HubAnalyticsQuery {
    pub fn new(window_hours: u64, canvas_id: Option<String>, now_ms: i64) -> Self {
        let clamped_hours = window_hours.clamp(
            MIN_HUB_ANALYTICS_WINDOW_HOURS,
            MAX_HUB_ANALYTICS_WINDOW_HOURS,
        );
        let clean_canvas = canvas_id
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty() && !c.eq_ignore_ascii_case("all") && c != "*");
        Self {
            window_hours: clamped_hours,
            canvas_id: clean_canvas,
            now_ms,
        }
    }

    pub fn default_window(now_ms: i64) -> Self {
        Self::new(DEFAULT_HUB_ANALYTICS_WINDOW_HOURS, None, now_ms)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsArtifactsByKind {
    pub rich: u64,
    pub graph: u64,
    pub pr: u64,
    pub markdown: u64,
    pub html: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsOverview {
    pub active_sessions: u64,
    pub error_sessions: u64,
    pub total_turns: u64,
    pub user_turns: u64,
    pub assistant_turns: u64,
    pub tool_calls: u64,
    pub tool_failures: u64,
    pub tool_error_rate: f64,
    pub artifacts_total: u64,
    pub artifacts_by_kind: HubAnalyticsArtifactsByKind,
    pub routes_total: u64,
    pub routes_delivered: u64,
    pub routes_failed: u64,
    pub routes_dedup_skipped: u64,
    pub route_success_rate: f64,
    pub hitl_total: u64,
    pub hitl_answered: u64,
    pub hitl_dismissed: u64,
    pub hitl_timeout: u64,
    pub hitl_cancelled: u64,
    pub hitl_pending: u64,
    pub hitl_resolved_rate: f64,
    pub hitl_median_wait_ms: u64,
    pub hitl_wait_samples: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsTrendBucket {
    pub bucket_start_ms: i64,
    pub label: String,
    pub turns: u64,
    pub artifacts: u64,
    pub tool_calls: u64,
    pub routes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsEngineStats {
    pub engine: String,
    pub sessions: u64,
    pub turns: u64,
    pub tool_calls: u64,
    pub tool_failures: u64,
    pub error_sessions: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsRuleStats {
    pub rule_id: String,
    pub rule_name: String,
    pub triggers: u64,
    pub delivered: u64,
    pub failed: u64,
    pub dedup_skipped: u64,
    pub success_rate: f64,
    pub last_status: String,
    pub last_routed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsToolStats {
    pub tool_name: String,
    pub calls: u64,
    pub failures: u64,
    pub error_rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsWindowMeta {
    pub window_hours: u64,
    pub preset: String,
    pub granularity: String,
    pub since_ms: i64,
    pub until_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsSummary {
    pub overview: HubAnalyticsOverview,
    pub daily_trend: Vec<HubAnalyticsTrendBucket>,
    pub by_engine: Vec<HubAnalyticsEngineStats>,
    pub top_rules: Vec<HubAnalyticsRuleStats>,
    pub top_tools: Vec<HubAnalyticsToolStats>,
    pub window: HubAnalyticsWindowMeta,
    pub generated_at: i64,
}

pub(crate) fn format_window_preset(window_hours: u64) -> String {
    match window_hours {
        24 => "24h".to_string(),
        168 => "7d".to_string(),
        720 => "30d".to_string(),
        h if h >= 48 && h % 24 == 0 => format!("{}d", h / 24),
        h => format!("{h}h"),
    }
}

pub(crate) fn round_pct(numerator: u64, denominator: u64) -> f64 {
    if denominator == 0 {
        return 0.0;
    }
    let pct = (numerator as f64 / denominator as f64) * 100.0;
    if !pct.is_finite() {
        return 0.0;
    }
    ((pct * 10.0).round() / 10.0).clamp(0.0, 100.0)
}

pub(crate) fn compute_median_u64(values: &mut [u64]) -> u64 {
    if values.is_empty() {
        return 0;
    }
    values.sort_unstable();
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        values[mid - 1].saturating_add(values[mid]) / 2
    }
}

pub(crate) fn normalize_analytics_engine(raw: &str) -> String {
    if let Some(canonical) = normalize_engine_id(raw) {
        return canonical.to_string();
    }
    let cleaned: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(24)
        .collect();
    if cleaned.is_empty() {
        "other".to_string()
    } else {
        cleaned
    }
}

pub(crate) fn is_tool_failure_status(status: Option<&str>) -> bool {
    let Some(raw) = status else {
        return false;
    };
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "failed" | "error" | "errored" | "denied" | "rejected" | "timeout" | "timed_out"
    )
}

pub(crate) fn sanitize_analytics_label(raw: &str, max_chars: usize, fallback: &str) -> String {
    let redacted = redact_sensitive_string(raw, &[]);
    let collapsed: String = redacted
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() {
        return fallback.to_string();
    }
    let count = collapsed.chars().count();
    if count <= max_chars {
        collapsed
    } else {
        let truncated: String = collapsed
            .chars()
            .take(max_chars.saturating_sub(1))
            .collect();
        format!("{truncated}…")
    }
}

/// Extract a strictly sanitized tool name that never exposes file paths, URLs, shell arguments,
/// prompt text, or secret material.
pub(crate) fn sanitize_tool_name(raw_title: Option<&str>, raw_tool_kind: Option<&str>) -> String {
    let fallback_kind = raw_tool_kind
        .map(|k| sanitize_analytics_label(k, 24, "tool"))
        .filter(|k| !k.contains("[REDACTED]"))
        .unwrap_or_else(|| "tool".to_string());

    let Some(title) = raw_title else {
        return fallback_kind;
    };

    let redacted = redact_sensitive_string(title, &[]);
    let first_line = redacted.lines().next().unwrap_or("").trim();
    if first_line.is_empty() {
        return fallback_kind;
    }

    // Strip colon / parenthesis argument suffixes like "Bash: curl ..." or "read_file(/etc/passwd)"
    let head = first_line
        .split([':', '(', '\t'])
        .next()
        .unwrap_or("")
        .trim();

    // If space-separated tokens contain paths, flags, URLs, assignments, or redactions, keep only the leading verb/name.
    let mut parts = head.split_whitespace();
    let first_word = parts.next().unwrap_or("");
    let rest_tokens: Vec<&str> = parts.collect();
    let has_unsafe_arg_tokens = rest_tokens.iter().any(|tok| {
        tok.contains('/')
            || tok.contains('\\')
            || tok.contains("://")
            || tok.contains('=')
            || tok.starts_with('-')
            || tok.contains("[REDACTED]")
            || tok.contains('"')
            || tok.contains('\'')
            || tok.contains('@')
    });
    let candidate = if rest_tokens.is_empty() || has_unsafe_arg_tokens {
        first_word.to_string()
    } else {
        // Keep at most 2 short words (e.g. "Web Search", "Read File")
        format!("{} {}", first_word, rest_tokens[0])
    };

    // Strip verbose MCP prefix `mcp__<server>__<tool>` -> `<tool>`
    let stripped = if let Some(after_mcp) = candidate.strip_prefix("mcp__") {
        if let Some((_, tool_part)) = after_mcp.split_once("__") {
            tool_part
        } else {
            candidate.as_str()
        }
    } else {
        candidate.as_str()
    };

    let clean = sanitize_analytics_label(stripped, 32, "");
    if clean.is_empty()
        || clean.contains("[REDACTED]")
        || clean.contains('/')
        || clean.contains('\\')
        || clean.contains("://")
    {
        fallback_kind
    } else {
        clean
    }
}
