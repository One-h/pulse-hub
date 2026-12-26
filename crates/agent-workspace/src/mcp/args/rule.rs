use hub_contracts::desktop::EdgeDirection;
use hub_contracts::notifications::{
    ConditionMatchMode, ConditionOperator, DEFAULT_NOTIFICATION_COOLDOWN_SEC,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn default_true() -> bool {
    true
}

fn default_cooldown_sec() -> u64 {
    DEFAULT_NOTIFICATION_COOLDOWN_SEC
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RuleListArgs {
    pub topic: Option<String>,
    pub target_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleConditionArg {
    pub path: String,
    pub op: ConditionOperator,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleOsNotificationActionArg {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RuleRouteToAcpSessionActionArg {
    pub enabled: bool,
    pub target_session_id: String,
    pub prompt_template: String,
    pub include_previous_baseline: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_series_key: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct RuleActionsArg {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os_notification: Option<RuleOsNotificationActionArg>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight_widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summon_edge: Option<EdgeDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_to_acp_session: Option<RuleRouteToAcpSessionActionArg>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleUpsertArgs {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub topic: String,
    #[serde(default)]
    pub match_mode: ConditionMatchMode,
    #[serde(default)]
    pub conditions: Vec<RuleConditionArg>,
    #[serde(default)]
    #[schemars(range(min = 0))]
    pub for_sec: u64,
    #[serde(default = "default_cooldown_sec")]
    #[schemars(range(min = 0))]
    pub cooldown_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_key_template: Option<String>,
    #[serde(default)]
    #[schemars(range(min = 0))]
    pub dedup_ttl_sec: u64,
    #[serde(default)]
    pub actions: RuleActionsArg,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_widget_id: Option<String>,
    #[serde(default)]
    #[schemars(skip)]
    pub created_at: i64,
    #[serde(default)]
    #[schemars(skip)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleDeleteArgs {
    pub id: String,
    #[schemars(required)]
    pub confirmed: Option<bool>,
}
