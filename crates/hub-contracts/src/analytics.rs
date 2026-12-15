use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsArtifactsByKind {
    pub rich: u64,
    pub graph: u64,
    pub pr: u64,
    pub markdown: u64,
    pub html: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsTrendBucket {
    pub bucket_start_ms: i64,
    pub label: String,
    pub turns: u64,
    pub artifacts: u64,
    pub tool_calls: u64,
    pub routes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsEngineStats {
    pub engine: String,
    pub sessions: u64,
    pub turns: u64,
    pub tool_calls: u64,
    pub tool_failures: u64,
    pub error_sessions: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubAnalyticsToolStats {
    pub tool_name: String,
    pub calls: u64,
    pub failures: u64,
    pub error_rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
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
