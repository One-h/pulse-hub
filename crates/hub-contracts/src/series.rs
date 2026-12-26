use crate::error::ContractError;
use crate::validation::contains_control_chars;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Default maximum number of lightweight snapshots retained per time series.
pub const MAX_ARTIFACT_SERIES_SNAPSHOTS: usize = 60;

/// Maximum number of structured numeric metrics extracted per snapshot.
pub const MAX_SERIES_METRICS_PER_SNAPSHOT: usize = 24;

/// Maximum byte size allowed for serialized `metrics_json` in a single snapshot.
pub const MAX_SERIES_SNAPSHOT_JSON_BYTES: usize = 4096;

/// Maximum character length allowed for a metric key identifier.
pub const MAX_SERIES_METRIC_KEY_LEN: usize = 96;

/// Maximum character length allowed for a metric display label.
pub const MAX_SERIES_METRIC_LABEL_LEN: usize = 80;

/// Maximum character length allowed for a metric unit suffix.
pub const MAX_SERIES_METRIC_UNIT_LEN: usize = 16;

/// Maximum character length allowed for a snapshot one-line summary.
pub const MAX_SERIES_SUMMARY_LEN: usize = 280;

/// Maximum character length of `[Previous Baseline]` context injected into an ACP prompt.
pub const MAX_SERIES_BASELINE_CONTEXT_CHARS: usize = 800;

/// Maximum number of series keys accepted in a single batch metadata query.
pub const MAX_SERIES_BATCH_KEYS: usize = 200;

/// Kind of structured numeric block from which a time-series metric was extracted.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SeriesMetricKind {
    Kpi,
    Progress,
    BarChart,
}

impl SeriesMetricKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Kpi => "kpi",
            Self::Progress => "progress",
            Self::BarChart => "bar_chart",
        }
    }
}

/// Lightweight structured numeric metric stored inside an [`ArtifactSeriesSnapshot`].
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesMetric {
    pub key: String,
    pub label: String,
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub kind: SeriesMetricKind,
}

/// Compact historical snapshot for one versioned delivery in a time-series deliverable.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesSnapshot {
    pub seq: u64,
    pub series_key: String,
    pub artifact_id: String,
    pub widget_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_id: Option<String>,
    pub version: u32,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub metrics: Vec<ArtifactSeriesMetric>,
    pub recorded_at: i64,
}

/// Change between the latest value and the immediately preceding period.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesDelta {
    pub abs: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
}

/// Single timestamped data point within an [`ArtifactSeriesMetricTrend`].
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesPoint {
    pub seq: u64,
    pub recorded_at: i64,
    pub version: u32,
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// Aggregated multi-period series for one metric key, ready for sparkline/bar rendering.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesMetricTrend {
    pub key: String,
    pub label: String,
    pub kind: SeriesMetricKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub latest_value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<ArtifactSeriesDelta>,
    #[serde(default)]
    pub points: Vec<ArtifactSeriesPoint>,
}

/// Lightweight count/recency metadata for a time series (used in batch header queries).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesMetaSummary {
    pub series_key: String,
    pub snapshot_count: usize,
    pub latest_recorded_at: i64,
}

/// Response payload returned by `artifact_series_history_read`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSeriesHistoryResponse {
    pub series_key: String,
    pub artifact_id: String,
    pub widget_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_id: Option<String>,
    pub total_snapshots: usize,
    #[serde(default)]
    pub snapshots: Vec<ArtifactSeriesSnapshot>,
    #[serde(default)]
    pub metric_trends: Vec<ArtifactSeriesMetricTrend>,
}

/// Validate an optional `seriesKey` identifier (1..=128 chars, no whitespace or control chars).
pub fn validate_series_key(raw: &str) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > 128
        || contains_control_chars(trimmed)
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(ContractError::InvalidManifest(format!(
            "invalid seriesKey '{raw}' (must be 1..=128 chars with no whitespace or control characters)"
        )));
    }
    Ok(trimmed.to_string())
}

/// Validate an optional `scheduleId` identifier (1..=128 chars, no whitespace or control chars).
pub fn validate_schedule_id(raw: &str) -> Result<String, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > 128
        || contains_control_chars(trimmed)
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(ContractError::InvalidManifest(format!(
            "invalid scheduleId '{raw}' (must be 1..=128 chars with no whitespace or control characters)"
        )));
    }
    Ok(trimmed.to_string())
}
