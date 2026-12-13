use crate::error::StoreError;
use crate::StateStore;
use chrono::DateTime;
use rusqlite::params;
use std::collections::{HashMap, HashSet};

use crate::acp_sessions::normalize_engine_id;
use crate::redaction::redact_sensitive_string;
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

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 86_400_000;
const TIMELINE_SCAN_LIMIT: i64 = 200_000;
const TOOL_SCAN_LIMIT: i64 = 100_000;
const ARTIFACT_SCAN_LIMIT: i64 = 20_000;
const ROUTE_SCAN_LIMIT: i64 = 50_000;
const HITL_SCAN_LIMIT: i64 = 50_000;

struct SessionRowMeta {
    canvas_id: String,
    engine: String,
    is_error_status: bool,
}

#[derive(Default)]
struct EngineAccum {
    sessions: u64,
    turns: u64,
    tool_calls: u64,
    tool_failures: u64,
    error_sessions: u64,
}

struct RuleAccum {
    rule_id: String,
    rule_name: String,
    triggers: u64,
    delivered: u64,
    failed: u64,
    dedup_skipped: u64,
    last_status: String,
    last_routed_at: i64,
}

#[derive(Default)]
struct ToolAccum {
    calls: u64,
    failures: u64,
}

fn format_bucket_label(ts_ms: i64, hourly: bool) -> String {
    match DateTime::from_timestamp_millis(ts_ms) {
        Some(dt) => {
            if hourly {
                dt.format("%H:00").to_string()
            } else {
                dt.format("%m-%d").to_string()
            }
        }
        None => "—".to_string(),
    }
}

impl StateStore {
    /// Execute bounded, read-only SQLite aggregation queries for declarative `hub_analytics` sources.
    /// Never reads or emits raw prompts, tool arguments/outputs, secrets, or unredacted payloads.
    pub fn query_hub_analytics(
        &self,
        query: &HubAnalyticsQuery,
    ) -> Result<HubAnalyticsSummary, StoreError> {
        let window_hours = query.window_hours;
        let until_ms = query.now_ms;
        let since_ms = until_ms.saturating_sub((window_hours as i64).saturating_mul(HOUR_MS));
        let canvas_filter = query.canvas_id.as_deref();

        let hourly = window_hours <= 48;
        let bucket_ms = if hourly { HOUR_MS } else { DAY_MS };
        let num_buckets = if hourly {
            window_hours as usize
        } else {
            window_hours.div_ceil(24) as usize
        }
        .max(1);

        let mut daily_trend: Vec<HubAnalyticsTrendBucket> = (0..num_buckets)
            .map(|idx| {
                let start = since_ms.saturating_add((idx as i64).saturating_mul(bucket_ms));
                HubAnalyticsTrendBucket {
                    bucket_start_ms: start,
                    label: format_bucket_label(start, hourly),
                    turns: 0,
                    artifacts: 0,
                    tool_calls: 0,
                    routes: 0,
                }
            })
            .collect();

        let bucket_index = |ts: i64| -> Option<usize> {
            if ts < since_ms || ts > until_ms {
                return None;
            }
            let offset = ts.saturating_sub(since_ms);
            let idx = (offset / bucket_ms).clamp(0, (num_buckets - 1) as i64) as usize;
            Some(idx)
        };

        let conn = self.conn.lock().map_err(|_| StoreError::LockPoisoned)?;

        // 1. Lightweight session index (only IDs, canvas, engine, status, timestamps — never prompt/timeline/cwd)
        let mut sessions_by_id: HashMap<String, SessionRowMeta> = HashMap::new();
        let mut active_session_ids: HashSet<String> = HashSet::new();
        let mut error_session_ids: HashSet<String> = HashSet::new();
        let mut canvas_engines: HashSet<String> = HashSet::new();

        {
            let mut stmt = conn.prepare(
                "SELECT session_id, canvas_id, engine, status, created_at, updated_at
                 FROM acp_sessions",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            })?;
            for row in rows {
                let (sid, cid, raw_engine, status, created_at, updated_at) = row?;
                let engine = normalize_analytics_engine(&raw_engine);
                let is_error_status = status.eq_ignore_ascii_case("error");
                let matches_canvas = canvas_filter.is_none_or(|target| target == cid);
                if matches_canvas {
                    canvas_engines.insert(engine.clone());
                    let in_window = (updated_at >= since_ms && updated_at <= until_ms)
                        || (created_at >= since_ms && created_at <= until_ms);
                    if in_window {
                        active_session_ids.insert(sid.clone());
                        if is_error_status {
                            error_session_ids.insert(sid.clone());
                        }
                    }
                }
                sessions_by_id.insert(
                    sid,
                    SessionRowMeta {
                        canvas_id: cid,
                        engine,
                        is_error_status,
                    },
                );
            }
        }

        let mut engine_accums: HashMap<String, EngineAccum> = HashMap::new();
        let mut user_turns: u64 = 0;
        let mut assistant_turns: u64 = 0;

        // 2. Timeline turns & error items (zero item_json scanning!)
        {
            let mut stmt = conn.prepare(
                "SELECT session_id, kind, ts
                 FROM acp_timeline_items
                 WHERE ts >= ?1 AND ts <= ?2
                   AND kind IN ('user', 'assistant', 'error')
                 LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![since_ms, until_ms, TIMELINE_SCAN_LIMIT], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?;
            for row in rows {
                let (sid, kind, ts) = row?;
                let session_meta = sessions_by_id.get(&sid);
                if let Some(target_cid) = canvas_filter {
                    if session_meta.map(|m| m.canvas_id.as_str()) != Some(target_cid) {
                        continue;
                    }
                }
                active_session_ids.insert(sid.clone());
                let engine = session_meta
                    .map(|m| m.engine.clone())
                    .unwrap_or_else(|| "other".to_string());
                if session_meta.is_some_and(|m| m.is_error_status) {
                    error_session_ids.insert(sid.clone());
                }

                match kind.as_str() {
                    "user" => {
                        user_turns += 1;
                        engine_accums.entry(engine).or_default().turns += 1;
                        if let Some(idx) = bucket_index(ts) {
                            daily_trend[idx].turns += 1;
                        }
                    }
                    "assistant" => {
                        assistant_turns += 1;
                        engine_accums.entry(engine).or_default().turns += 1;
                        if let Some(idx) = bucket_index(ts) {
                            daily_trend[idx].turns += 1;
                        }
                    }
                    "error" => {
                        error_session_ids.insert(sid);
                    }
                    _ => {}
                }
            }
        }

        // 3. Tool calls (extract ONLY title, toolKind, status — never rawInput/rawOutput/detail)
        let mut tool_calls: u64 = 0;
        let mut tool_failures: u64 = 0;
        let mut tool_accums: HashMap<String, ToolAccum> = HashMap::new();
        {
            let mut stmt = conn.prepare(
                "SELECT session_id,
                        ts,
                        json_extract(item_json, '$.title'),
                        json_extract(item_json, '$.toolKind'),
                        json_extract(item_json, '$.status')
                 FROM acp_timeline_items
                 WHERE ts >= ?1 AND ts <= ?2
                   AND kind = 'tool'
                 LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![since_ms, until_ms, TOOL_SCAN_LIMIT], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            })?;
            for row in rows {
                let (sid, ts, title, tool_kind, status) = row?;
                let session_meta = sessions_by_id.get(&sid);
                if let Some(target_cid) = canvas_filter {
                    if session_meta.map(|m| m.canvas_id.as_str()) != Some(target_cid) {
                        continue;
                    }
                }
                active_session_ids.insert(sid.clone());
                let engine = session_meta
                    .map(|m| m.engine.clone())
                    .unwrap_or_else(|| "other".to_string());
                if session_meta.is_some_and(|m| m.is_error_status) {
                    error_session_ids.insert(sid);
                }

                let failed = is_tool_failure_status(status.as_deref());
                tool_calls += 1;
                if failed {
                    tool_failures += 1;
                }
                let eng_entry = engine_accums.entry(engine).or_default();
                eng_entry.tool_calls += 1;
                if failed {
                    eng_entry.tool_failures += 1;
                }
                if let Some(idx) = bucket_index(ts) {
                    daily_trend[idx].tool_calls += 1;
                }

                let clean_tool = sanitize_tool_name(title.as_deref(), tool_kind.as_deref());
                let t_entry = tool_accums.entry(clean_tool).or_default();
                t_entry.calls += 1;
                if failed {
                    t_entry.failures += 1;
                }
            }
        }

        // Attribute active sessions & error sessions once per engine
        for sid in &active_session_ids {
            let engine = sessions_by_id
                .get(sid)
                .map(|m| m.engine.clone())
                .unwrap_or_else(|| "other".to_string());
            let eng_entry = engine_accums.entry(engine).or_default();
            eng_entry.sessions += 1;
            if error_session_ids.contains(sid) {
                eng_entry.error_sessions += 1;
            }
        }

        // 4. Delivered artifact cards (only artifact metadata & timestamp — never view_html/logic_js)
        let mut artifacts_total: u64 = 0;
        let mut artifacts_by_kind = HubAnalyticsArtifactsByKind::default();
        {
            let mut stmt = conn.prepare(
                "SELECT json_extract(w.manifest_json, '$.artifact.kind'),
                        json_extract(w.manifest_json, '$.artifact.sourceSessionId'),
                        json_extract(w.manifest_json, '$.artifact.archivedFromCanvasId'),
                        w.updated_at,
                        (SELECT cl.canvas_id FROM canvas_layout cl WHERE cl.widget_id = w.id LIMIT 1)
                 FROM widgets w
                 WHERE w.updated_at >= ?1 AND w.updated_at <= ?2
                   AND json_extract(w.manifest_json, '$.artifact') IS NOT NULL
                 LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![since_ms, until_ms, ARTIFACT_SCAN_LIMIT], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            })?;
            for row in rows {
                let (kind_opt, source_sid, archived_canvas, updated_at, layout_canvas) = row?;
                if let Some(target_cid) = canvas_filter {
                    let resolved_canvas = layout_canvas
                        .as_deref()
                        .or(archived_canvas.as_deref())
                        .or_else(|| {
                            source_sid
                                .as_deref()
                                .and_then(|sid| sessions_by_id.get(sid))
                                .map(|m| m.canvas_id.as_str())
                        });
                    if resolved_canvas != Some(target_cid) {
                        continue;
                    }
                }
                artifacts_total += 1;
                match kind_opt
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str()
                {
                    "rich" => artifacts_by_kind.rich += 1,
                    "graph" => artifacts_by_kind.graph += 1,
                    "pr" => artifacts_by_kind.pr += 1,
                    "markdown" => artifacts_by_kind.markdown += 1,
                    "html" => artifacts_by_kind.html += 1,
                    _ => {}
                }
                if let Some(idx) = bucket_index(updated_at) {
                    daily_trend[idx].artifacts += 1;
                }
            }
        }

        // 5. Auto-routing history (never selects rendered_prompt_preview or error_message)
        let mut routes_total: u64 = 0;
        let mut routes_delivered: u64 = 0;
        let mut routes_failed: u64 = 0;
        let mut routes_dedup_skipped: u64 = 0;
        let mut rule_accums: HashMap<String, RuleAccum> = HashMap::new();
        {
            let mut stmt = conn.prepare(
                "SELECT rule_id, rule_name, target_session_id, status, routed_at
                 FROM acp_routing_history
                 WHERE routed_at >= ?1 AND routed_at <= ?2
                 ORDER BY routed_at DESC
                 LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![since_ms, until_ms, ROUTE_SCAN_LIMIT], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?;
            for row in rows {
                let (rule_id, raw_rule_name, target_sid, raw_status, routed_at) = row?;
                if let Some(target_cid) = canvas_filter {
                    let target_canvas = sessions_by_id
                        .get(&target_sid)
                        .map(|m| m.canvas_id.as_str());
                    if target_canvas != Some(target_cid) {
                        continue;
                    }
                }
                let status = match raw_status.trim().to_ascii_lowercase().as_str() {
                    "delivered" => "delivered",
                    "dedup_skipped" => "dedup_skipped",
                    "pending" => "pending",
                    _ => "failed",
                };
                routes_total += 1;
                match status {
                    "delivered" => routes_delivered += 1,
                    "failed" => routes_failed += 1,
                    "dedup_skipped" => routes_dedup_skipped += 1,
                    _ => {}
                }
                if let Some(idx) = bucket_index(routed_at) {
                    daily_trend[idx].routes += 1;
                }

                let clean_rule_name = sanitize_analytics_label(&raw_rule_name, 48, "Unnamed rule");
                let entry = rule_accums
                    .entry(rule_id.clone())
                    .or_insert_with(|| RuleAccum {
                        rule_id,
                        rule_name: clean_rule_name.clone(),
                        triggers: 0,
                        delivered: 0,
                        failed: 0,
                        dedup_skipped: 0,
                        last_status: status.to_string(),
                        last_routed_at: routed_at,
                    });
                entry.triggers += 1;
                match status {
                    "delivered" => entry.delivered += 1,
                    "failed" => entry.failed += 1,
                    "dedup_skipped" => entry.dedup_skipped += 1,
                    _ => {}
                }
                if routed_at > entry.last_routed_at {
                    entry.last_routed_at = routed_at;
                    entry.last_status = status.to_string();
                    entry.rule_name = clean_rule_name;
                }
            }
        }

        // 6. HITL ask requests (never selects request_json, response_json, or title)
        let mut hitl_total: u64 = 0;
        let mut hitl_answered: u64 = 0;
        let mut hitl_dismissed: u64 = 0;
        let mut hitl_timeout: u64 = 0;
        let mut hitl_cancelled: u64 = 0;
        let mut hitl_pending: u64 = 0;
        let mut hitl_wait_ms: Vec<u64> = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT source_agent, status, created_at, resolved_at
                 FROM hitl_ask_requests
                 WHERE created_at >= ?1 AND created_at <= ?2
                 LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![since_ms, until_ms, HITL_SCAN_LIMIT], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                ))
            })?;
            for row in rows {
                let (source_agent, raw_status, created_at, resolved_at) = row?;
                if let Some(target_cid) = canvas_filter {
                    let allowed = if let Some(meta) = sessions_by_id.get(&source_agent) {
                        meta.canvas_id == target_cid
                    } else {
                        let eng = normalize_analytics_engine(&source_agent);
                        canvas_engines.contains(&eng)
                    };
                    if !allowed {
                        continue;
                    }
                }
                hitl_total += 1;
                let status = raw_status.trim().to_ascii_lowercase();
                match status.as_str() {
                    "answered" => {
                        hitl_answered += 1;
                        if let Some(res_at) = resolved_at {
                            hitl_wait_ms.push(res_at.saturating_sub(created_at).max(0) as u64);
                        }
                    }
                    "dismissed" => {
                        hitl_dismissed += 1;
                        if let Some(res_at) = resolved_at {
                            hitl_wait_ms.push(res_at.saturating_sub(created_at).max(0) as u64);
                        }
                    }
                    "timeout" => hitl_timeout += 1,
                    "cancelled" => hitl_cancelled += 1,
                    _ => hitl_pending += 1,
                }
            }
        }

        // Build sorted engine stats
        let mut by_engine: Vec<HubAnalyticsEngineStats> = engine_accums
            .into_iter()
            .map(|(engine, acc)| HubAnalyticsEngineStats {
                engine,
                sessions: acc.sessions,
                turns: acc.turns,
                tool_calls: acc.tool_calls,
                tool_failures: acc.tool_failures,
                error_sessions: acc.error_sessions,
            })
            .collect();
        by_engine.sort_by(|a, b| {
            b.turns
                .cmp(&a.turns)
                .then_with(|| b.sessions.cmp(&a.sessions))
                .then_with(|| a.engine.cmp(&b.engine))
        });

        // Build Top 5 rules (failing rules surfaced first, then trigger count DESC)
        let mut top_rules: Vec<HubAnalyticsRuleStats> = rule_accums
            .into_values()
            .map(|acc| {
                let attempted = acc.delivered + acc.failed;
                let success_rate = if attempted > 0 {
                    round_pct(acc.delivered, attempted)
                } else if acc.dedup_skipped > 0 {
                    100.0
                } else {
                    0.0
                };
                HubAnalyticsRuleStats {
                    rule_id: acc.rule_id,
                    rule_name: acc.rule_name,
                    triggers: acc.triggers,
                    delivered: acc.delivered,
                    failed: acc.failed,
                    dedup_skipped: acc.dedup_skipped,
                    success_rate,
                    last_status: acc.last_status,
                    last_routed_at: acc.last_routed_at,
                }
            })
            .collect();
        top_rules.sort_by(|a, b| {
            (b.failed > 0)
                .cmp(&(a.failed > 0))
                .then_with(|| b.failed.cmp(&a.failed))
                .then_with(|| b.triggers.cmp(&a.triggers))
                .then_with(|| b.last_routed_at.cmp(&a.last_routed_at))
                .then_with(|| a.rule_id.cmp(&b.rule_id))
        });
        top_rules.truncate(MAX_TOP_RULES);

        // Build Top 5 tools (most called & highest failures)
        let mut top_tools: Vec<HubAnalyticsToolStats> = tool_accums
            .into_iter()
            .map(|(tool_name, acc)| HubAnalyticsToolStats {
                tool_name,
                calls: acc.calls,
                failures: acc.failures,
                error_rate: round_pct(acc.failures, acc.calls),
            })
            .collect();
        top_tools.sort_by(|a, b| {
            b.calls
                .cmp(&a.calls)
                .then_with(|| b.failures.cmp(&a.failures))
                .then_with(|| a.tool_name.cmp(&b.tool_name))
        });
        top_tools.truncate(MAX_TOP_TOOLS);

        let route_attempted = routes_delivered + routes_failed;
        let route_success_rate = if route_attempted > 0 {
            round_pct(routes_delivered, route_attempted)
        } else if routes_dedup_skipped > 0 {
            100.0
        } else {
            0.0
        };
        let hitl_handled = hitl_answered + hitl_dismissed;
        let hitl_wait_samples = hitl_wait_ms.len() as u64;
        let hitl_median_wait_ms = compute_median_u64(&mut hitl_wait_ms);

        let overview = HubAnalyticsOverview {
            active_sessions: active_session_ids.len() as u64,
            error_sessions: error_session_ids.len() as u64,
            total_turns: user_turns + assistant_turns,
            user_turns,
            assistant_turns,
            tool_calls,
            tool_failures,
            tool_error_rate: round_pct(tool_failures, tool_calls),
            artifacts_total,
            artifacts_by_kind,
            routes_total,
            routes_delivered,
            routes_failed,
            routes_dedup_skipped,
            route_success_rate,
            hitl_total,
            hitl_answered,
            hitl_dismissed,
            hitl_timeout,
            hitl_cancelled,
            hitl_pending,
            hitl_resolved_rate: round_pct(hitl_handled, hitl_total),
            hitl_median_wait_ms,
            hitl_wait_samples,
        };

        Ok(HubAnalyticsSummary {
            overview,
            daily_trend,
            by_engine,
            top_rules,
            top_tools,
            window: HubAnalyticsWindowMeta {
                window_hours,
                preset: format_window_preset(window_hours),
                granularity: if hourly { "hour" } else { "day" }.to_string(),
                since_ms,
                until_ms,
                canvas_id: query.canvas_id.clone(),
            },
            generated_at: until_ms,
        })
    }
}
