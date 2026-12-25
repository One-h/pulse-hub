use hub_contracts::schedules::{default_schedule_timezone, MissedPolicy, ScheduleKind};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct ScheduleListArgs {
    pub enabled_only: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScheduleUpsertArgs {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub payload_json: Option<Value>,
    #[serde(default)]
    pub schedule_kind: ScheduleKind,
    #[serde(default)]
    pub schedule_expr: String,
    #[serde(default = "default_schedule_timezone")]
    pub timezone: String,
    #[serde(default)]
    pub missed_policy: MissedPolicy,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScheduleDeleteArgs {
    pub id: String,
    #[schemars(required)]
    pub confirmed: Option<bool>,
}
