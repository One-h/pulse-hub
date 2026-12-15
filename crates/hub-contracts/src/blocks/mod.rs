mod deserialize;
mod unescape;

pub(crate) use unescape::unescape_double_escaped_newlines;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const RICH_BLOCK_MAX_NESTING_DEPTH: usize = 16;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum RichBlockKind {
    Kpi,
    Progress,
    Sparkline,
    BarChart,
    StatusGrid,
    Table,
    Checklist,
    Timeline,
    Log,
    Callout,
    Flow,
    Sketch,
    MediaCompare,
    Image,
    Markdown,
    Row,
    Grid,
    Tabs,
}

impl RichBlockKind {
    pub const ALL: &'static [Self] = &[
        Self::Kpi,
        Self::Progress,
        Self::Sparkline,
        Self::BarChart,
        Self::StatusGrid,
        Self::Table,
        Self::Checklist,
        Self::Timeline,
        Self::Log,
        Self::Callout,
        Self::Flow,
        Self::Sketch,
        Self::MediaCompare,
        Self::Image,
        Self::Markdown,
        Self::Row,
        Self::Grid,
        Self::Tabs,
    ];

    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Kpi => "kpi",
            Self::Progress => "progress",
            Self::Sparkline => "sparkline",
            Self::BarChart => "bar_chart",
            Self::StatusGrid => "status_grid",
            Self::Table => "table",
            Self::Checklist => "checklist",
            Self::Timeline => "timeline",
            Self::Log => "log",
            Self::Callout => "callout",
            Self::Flow => "flow",
            Self::Sketch => "sketch",
            Self::MediaCompare => "media_compare",
            Self::Image => "image",
            Self::Markdown => "markdown",
            Self::Row => "row",
            Self::Grid => "grid",
            Self::Tabs => "tabs",
        }
    }

    pub fn parse_alias(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("diagram") {
            return Some(Self::Flow);
        }
        Self::ALL.iter().copied().find(|k| k.as_str() == trimmed)
    }
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichTone {
    Success,
    Warning,
    Danger,
    Accent,
    Muted,
}

impl RichTone {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Warning => "warning",
            Self::Danger => "danger",
            Self::Accent => "accent",
            Self::Muted => "muted",
        }
    }

    pub fn parse_alias(raw: &str) -> Option<Self> {
        let s = raw.trim().to_ascii_lowercase();
        if matches!(
            s.as_str(),
            "danger" | "error" | "critical" | "failed" | "fail" | "alert" | "down"
        ) {
            return Some(Self::Danger);
        }
        if matches!(s.as_str(), "warning" | "warn" | "degraded" | "pending") || s.contains("dirty")
        {
            return Some(Self::Warning);
        }
        if matches!(
            s.as_str(),
            "accent" | "info" | "active" | "running" | "untracked"
        ) {
            return Some(Self::Accent);
        }
        if matches!(
            s.as_str(),
            "muted" | "no-repo" | "offline" | "idle" | "debug" | "unknown" | "disabled"
        ) {
            return Some(Self::Muted);
        }
        if matches!(
            s.as_str(),
            "success" | "ok" | "healthy" | "clean" | "passed" | "pass" | "up" | "online" | "ready"
        ) {
            return Some(Self::Success);
        }
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(untagged)]
pub enum RichScalarValue {
    String(String),
    Number(#[serde(serialize_with = "deserialize::serialize_clean_f64")] f64),
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichKpiItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub label: String,
    pub value: RichScalarValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta_tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichKpiBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<RichScalarValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta_tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<RichKpiItem>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichProgressBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    pub label: String,
    #[serde(serialize_with = "deserialize::serialize_clean_f64")]
    pub value: f64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_label: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize::deserialize_opt_tone"
    )]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_percent: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichSparklineVariant {
    Line,
    Area,
    Bar,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichSparklineBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize::deserialize_finite_f64_vec",
        serialize_with = "deserialize::serialize_clean_f64_vec"
    )]
    pub values: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<RichSparklineVariant>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize::deserialize_opt_tone"
    )]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_label: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub min: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub max: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub height: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichStatusGridItem {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichStatusGridBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
    #[serde(default)]
    pub items: Vec<RichStatusGridItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichMarkdownBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    pub content: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichTableAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichTableColumn {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<RichTableAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichTableCellObject {
    pub text: RichScalarValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<bool>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(untagged)]
pub enum RichTableCellValue {
    Bool(bool),
    Number(#[serde(serialize_with = "deserialize::serialize_clean_f64")] f64),
    String(String),
    Object(RichTableCellObject),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(untagged)]
pub enum RichTableRow {
    Array(Vec<Option<RichTableCellValue>>),
    Map(BTreeMap<String, Option<RichTableCellValue>>),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichTableBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "deserialize::deserialize_table_columns")]
    pub columns: Vec<RichTableColumn>,
    #[serde(default)]
    pub rows: Vec<RichTableRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichLogEntryObject {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(untagged)]
pub enum RichLogEntry {
    String(String),
    Object(RichLogEntryObject),
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichLogBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub entries: Vec<RichLogEntry>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub max_height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_scroll: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichImageFit {
    Contain,
    Cover,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichImageBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    pub src: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<RichImageFit>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichRowGap {
    Xs,
    Sm,
    Md,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichRowAlign {
    Start,
    Center,
    Stretch,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichRowBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap: Option<RichRowGap>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<RichRowAlign>,
    #[serde(default)]
    pub children: Vec<RichBlock>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichGridBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap: Option<RichRowGap>,
    #[serde(default)]
    pub children: Vec<RichBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichTabItem {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default)]
    pub blocks: Vec<RichBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichTabsBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_tab: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_tab: Option<String>,
    pub tabs: Vec<RichTabItem>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichChecklistItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub label: String,
    pub checked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichChecklistBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "deserialize::deserialize_checklist_items")]
    pub items: Vec<RichChecklistItem>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichBarChartOrientation {
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichBarChartItem {
    pub label: String,
    #[serde(serialize_with = "deserialize::serialize_clean_f64")]
    pub value: f64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub compare_value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compare_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_label: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize::deserialize_opt_tone"
    )]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichBarChartBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orientation: Option<RichBarChartOrientation>,
    #[serde(default)]
    pub items: Vec<RichBarChartItem>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_delta: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichMediaCompareMode {
    Slider,
    Gallery,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichMediaCompareEndpoint {
    pub src: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichMediaCompareGalleryItem {
    pub src: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichMediaCompareBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<RichMediaCompareMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<RichMediaCompareEndpoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<RichMediaCompareEndpoint>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "deserialize::serialize_opt_clean_f64"
    )]
    pub initial_position: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<RichMediaCompareGalleryItem>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichTimelineItemStatus {
    Done,
    Active,
    Pending,
    Warning,
    Error,
}

impl RichTimelineItemStatus {
    pub fn parse_alias(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "done" | "completed" | "complete" | "success" | "passed" | "ok" => Self::Done,
            "active" | "running" | "in_progress" | "in-progress" | "current" => Self::Active,
            "warning" | "warn" | "degraded" => Self::Warning,
            "error" | "failed" | "fail" | "danger" | "critical" => Self::Error,
            _ => Self::Pending,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichTimelineItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub title: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize::deserialize_opt_timeline_status"
    )]
    pub status: Option<RichTimelineItemStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize::deserialize_opt_unescaped_str"
    )]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize::deserialize_opt_tone"
    )]
    pub tone: Option<RichTone>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichTimelineBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact: Option<bool>,
    #[serde(default)]
    pub items: Vec<RichTimelineItem>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichCalloutBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, JsonSchema, PartialEq, Eq)]
pub enum RichFlowDirection {
    #[default]
    #[serde(rename = "LR")]
    Lr,
    #[serde(rename = "TB")]
    Tb,
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichFlowNodeShape {
    Rect,
    Ellipse,
    Diamond,
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichFlowNodeState {
    Todo,
    Doing,
    Done,
    Failed,
    Dim,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichFlowGroup {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<RichSketchColor>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichFlowNode {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sublabel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<RichFlowNodeShape>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<RichSketchColor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<RichFlowNodeState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_tab: Option<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichFlowEdge {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dashed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<RichTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<RichSketchColor>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RichFlowBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<RichSketchStyle>,
    #[serde(default)]
    pub direction: RichFlowDirection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<RichFlowGroup>>,
    #[serde(default)]
    pub nodes: Vec<RichFlowNode>,
    #[serde(default)]
    pub edges: Vec<RichFlowEdge>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichSketchStyle {
    #[default]
    Clean,
    Hand,
}

#[derive(Debug, Clone, Copy, Default, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichSketchLayout {
    #[default]
    Free,
    Stack,
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichSketchAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Copy, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichSketchShapeKind {
    Rect,
    Ellipse,
    Line,
    Arrow,
    Text,
    Polygon,
    Curve,
}

impl RichSketchShapeKind {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Rect => "rect",
            Self::Ellipse => "ellipse",
            Self::Line => "line",
            Self::Arrow => "arrow",
            Self::Text => "text",
            Self::Polygon => "polygon",
            Self::Curve => "curve",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RichSketchColor {
    #[default]
    Default,
    Gray,
    Red,
    Orange,
    Yellow,
    Green,
    Teal,
    Blue,
    Violet,
    Pink,
}

impl RichSketchColor {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Gray => "gray",
            Self::Red => "red",
            Self::Orange => "orange",
            Self::Yellow => "yellow",
            Self::Green => "green",
            Self::Teal => "teal",
            Self::Blue => "blue",
            Self::Violet => "violet",
            Self::Pink => "pink",
        }
    }
}

pub type RichSketchPoint = [f64; 2];

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichSketchShape {
    pub id: String,
    pub kind: RichSketchShapeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub points: Option<Vec<RichSketchPoint>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<RichSketchAlign>,
    #[serde(default)]
    pub color: RichSketchColor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dashed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RichSketchBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default)]
    pub style: RichSketchStyle,
    #[serde(default)]
    pub layout: RichSketchLayout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u32>,
    pub shapes: Vec<RichSketchShape>,
}

/// Strongly-typed SchemaCard Rich Block enum covering all 18 canonical block types plus an
/// `Unknown` fallback variant for forward/backward compatibility without losing fields.
#[derive(Debug, Clone, PartialEq)]
pub enum RichBlock {
    Kpi(RichKpiBlock),
    Progress(RichProgressBlock),
    Sparkline(RichSparklineBlock),
    BarChart(RichBarChartBlock),
    StatusGrid(RichStatusGridBlock),
    Table(RichTableBlock),
    Checklist(RichChecklistBlock),
    Timeline(RichTimelineBlock),
    Log(RichLogBlock),
    Callout(RichCalloutBlock),
    Flow(RichFlowBlock),
    Sketch(RichSketchBlock),
    MediaCompare(RichMediaCompareBlock),
    Image(RichImageBlock),
    Markdown(RichMarkdownBlock),
    Row(RichRowBlock),
    Grid(RichGridBlock),
    Tabs(RichTabsBlock),
    Unknown { raw: Value },
}

impl RichBlock {
    pub fn block_type(&self) -> &str {
        match self {
            Self::Kpi(_) => "kpi",
            Self::Progress(_) => "progress",
            Self::Sparkline(_) => "sparkline",
            Self::BarChart(_) => "bar_chart",
            Self::StatusGrid(_) => "status_grid",
            Self::Table(_) => "table",
            Self::Checklist(_) => "checklist",
            Self::Timeline(_) => "timeline",
            Self::Log(_) => "log",
            Self::Callout(_) => "callout",
            Self::Flow(_) => "flow",
            Self::Sketch(_) => "sketch",
            Self::MediaCompare(_) => "media_compare",
            Self::Image(_) => "image",
            Self::Markdown(_) => "markdown",
            Self::Row(_) => "row",
            Self::Grid(_) => "grid",
            Self::Tabs(_) => "tabs",
            Self::Unknown { raw } => raw
                .as_object()
                .and_then(|o| o.get("type"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("unknown"),
        }
    }

    pub fn id(&self) -> Option<&str> {
        let raw = match self {
            Self::Kpi(b) => b.id.as_deref(),
            Self::Progress(b) => b.id.as_deref(),
            Self::Sparkline(b) => b.id.as_deref(),
            Self::BarChart(b) => b.id.as_deref(),
            Self::StatusGrid(b) => b.id.as_deref(),
            Self::Table(b) => b.id.as_deref(),
            Self::Checklist(b) => b.id.as_deref(),
            Self::Timeline(b) => b.id.as_deref(),
            Self::Log(b) => b.id.as_deref(),
            Self::Callout(b) => b.id.as_deref(),
            Self::Flow(b) => b.id.as_deref(),
            Self::Sketch(b) => b.id.as_deref(),
            Self::MediaCompare(b) => b.id.as_deref(),
            Self::Image(b) => b.id.as_deref(),
            Self::Markdown(b) => b.id.as_deref(),
            Self::Row(b) => b.id.as_deref(),
            Self::Grid(b) => b.id.as_deref(),
            Self::Tabs(b) => b.id.as_deref(),
            Self::Unknown { raw } => raw
                .as_object()
                .and_then(|o| o.get("id"))
                .and_then(Value::as_str),
        };
        raw.map(str::trim).filter(|s| !s.is_empty())
    }

    pub fn set_id(&mut self, next_id: String) {
        match self {
            Self::Kpi(b) => b.id = Some(next_id),
            Self::Progress(b) => b.id = Some(next_id),
            Self::Sparkline(b) => b.id = Some(next_id),
            Self::BarChart(b) => b.id = Some(next_id),
            Self::StatusGrid(b) => b.id = Some(next_id),
            Self::Table(b) => b.id = Some(next_id),
            Self::Checklist(b) => b.id = Some(next_id),
            Self::Timeline(b) => b.id = Some(next_id),
            Self::Log(b) => b.id = Some(next_id),
            Self::Callout(b) => b.id = Some(next_id),
            Self::Flow(b) => b.id = Some(next_id),
            Self::Sketch(b) => b.id = Some(next_id),
            Self::MediaCompare(b) => b.id = Some(next_id),
            Self::Image(b) => b.id = Some(next_id),
            Self::Markdown(b) => b.id = Some(next_id),
            Self::Row(b) => b.id = Some(next_id),
            Self::Grid(b) => b.id = Some(next_id),
            Self::Tabs(b) => b.id = Some(next_id),
            Self::Unknown { raw } => {
                if let Some(obj) = raw.as_object_mut() {
                    obj.insert("id".into(), Value::String(next_id));
                }
            }
        }
    }

    pub fn faded(&self) -> Option<bool> {
        match self {
            Self::Kpi(b) => b.faded,
            Self::Progress(b) => b.faded,
            Self::Sparkline(b) => b.faded,
            Self::BarChart(b) => b.faded,
            Self::StatusGrid(b) => b.faded,
            Self::Table(b) => b.faded,
            Self::Checklist(b) => b.faded,
            Self::Timeline(b) => b.faded,
            Self::Log(b) => b.faded,
            Self::Callout(b) => b.faded,
            Self::Flow(b) => b.faded,
            Self::Sketch(b) => b.faded,
            Self::MediaCompare(b) => b.faded,
            Self::Image(b) => b.faded,
            Self::Markdown(b) => b.faded,
            Self::Row(b) => b.faded,
            Self::Grid(b) => b.faded,
            Self::Tabs(b) => b.faded,
            Self::Unknown { raw } => raw
                .as_object()
                .and_then(|o| o.get("faded"))
                .and_then(Value::as_bool),
        }
    }

    pub fn is_unknown(&self) -> bool {
        matches!(self, Self::Unknown { .. })
    }

    pub fn is_container(&self) -> bool {
        matches!(self, Self::Row(_) | Self::Grid(_) | Self::Tabs(_))
    }
}
