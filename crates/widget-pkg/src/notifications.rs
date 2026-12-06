use crate::{EdgeDirection, WidgetPkgError};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Default per-rule debounce cooldown in seconds when none is specified.
pub const DEFAULT_NOTIFICATION_COOLDOWN_SEC: u64 = 300;

/// Maximum retained entries in the notification history ring table.
pub const MAX_NOTIFICATION_HISTORY: usize = 100;

/// Maximum retained entries in the ACP event routing history ring table.
pub const MAX_ACP_ROUTING_HISTORY: usize = 100;

/// Fallback prompt template used when an enabled `routeToAcpSession` omits a template.
pub const DEFAULT_ACP_PROMPT_TEMPLATE: &str = "[{{topic}}] {{payload}}";

fn default_true() -> bool {
    true
}

fn default_cooldown_sec() -> u64 {
    DEFAULT_NOTIFICATION_COOLDOWN_SEC
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConditionOperator {
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    Exists,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConditionMatchMode {
    #[default]
    All,
    Any,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationCondition {
    pub path: String,
    pub op: ConditionOperator,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OsNotificationAction {
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct RouteToAcpSessionAction {
    pub enabled: bool,
    #[serde(default)]
    pub target_session_id: String,
    #[serde(default)]
    pub prompt_template: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationActions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os_notification: Option<OsNotificationAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight_widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summon_edge: Option<EdgeDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_to_acp_session: Option<RouteToAcpSessionAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPreset {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub topic: String,
    #[serde(default)]
    pub match_mode: ConditionMatchMode,
    #[serde(default)]
    pub conditions: Vec<NotificationCondition>,
    #[serde(default)]
    pub for_sec: u64,
    #[serde(default = "default_cooldown_sec")]
    pub cooldown_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_key_template: Option<String>,
    #[serde(default)]
    pub dedup_ttl_sec: u64,
    #[serde(default)]
    pub actions: NotificationActions,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRule {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub topic: String,
    #[serde(default)]
    pub match_mode: ConditionMatchMode,
    #[serde(default)]
    pub conditions: Vec<NotificationCondition>,
    #[serde(default)]
    pub for_sec: u64,
    #[serde(default = "default_cooldown_sec")]
    pub cooldown_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_key_template: Option<String>,
    #[serde(default)]
    pub dedup_ttl_sec: u64,
    #[serde(default)]
    pub actions: NotificationActions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_widget_id: Option<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct QuietHoursConfig {
    pub enabled: bool,
    pub start_hhmm: String,
    pub end_hhmm: String,
}

impl Default for QuietHoursConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            start_hhmm: "23:00".to_string(),
            end_hhmm: "08:00".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationSettings {
    pub notifications_muted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quiet_hours: Option<QuietHoursConfig>,
    #[serde(default)]
    pub auto_routing_paused: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AcpRouteStatus {
    Pending,
    Delivered,
    DedupSkipped,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpRoutingHistoryEntry {
    pub id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub topic: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_widget_id: Option<String>,
    pub target_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_session_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_key: Option<String>,
    #[serde(default)]
    pub rendered_prompt_preview: String,
    pub status: AcpRouteStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    pub routed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AcpRouteDispatchEvent {
    pub history_id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub topic: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_widget_id: Option<String>,
    pub target_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedup_key: Option<String>,
    pub rendered_prompt: String,
    #[serde(default)]
    pub is_test: bool,
    pub routed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationHistoryEntry {
    pub id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub topic: String,
    pub title: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight_widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summon_edge: Option<EdgeDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_preview: Option<String>,
    pub read: bool,
    #[serde(default)]
    pub is_test: bool,
    pub fired_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationTriggerEvent {
    pub history_id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub topic: String,
    pub title: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub os_notification: Option<OsNotificationAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight_widget_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summon_edge: Option<EdgeDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_preview: Option<String>,
    #[serde(default)]
    pub is_test: bool,
    pub fired_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TopicSummary {
    pub topic: String,
    pub sample_count: usize,
    pub last_ts: i64,
}

/// Parse a `Value` as a finite `f64`, accepting JSON numbers and finite numeric strings.
pub fn parse_finite_number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(num) => num.as_f64().filter(|n| n.is_finite()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            trimmed.parse::<f64>().ok().filter(|n| n.is_finite())
        }
        _ => None,
    }
}

fn normalize_topic_pattern(raw: &str) -> Result<String, WidgetPkgError> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err(WidgetPkgError::InvalidManifest(
            "notification rule topic cannot be empty".into(),
        ));
    }
    if clean.chars().any(char::is_whitespace) {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "notification rule topic '{clean}' cannot contain whitespace"
        )));
    }
    Ok(clean.to_string())
}

fn normalize_conditions(
    conditions: Vec<NotificationCondition>,
) -> Result<Vec<NotificationCondition>, WidgetPkgError> {
    let mut out = Vec::with_capacity(conditions.len());
    for mut cond in conditions {
        cond.path = cond.path.trim().to_string();
        if cond.path.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "notification condition path cannot be empty".into(),
            ));
        }
        match cond.op {
            ConditionOperator::Exists => {}
            ConditionOperator::Gt
            | ConditionOperator::Gte
            | ConditionOperator::Lt
            | ConditionOperator::Lte => {
                let val = cond.value.as_ref().ok_or_else(|| {
                    WidgetPkgError::InvalidManifest(format!(
                        "numeric comparison on '{}' requires a numeric value",
                        cond.path
                    ))
                })?;
                if parse_finite_number(val).is_none() {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "condition on '{}' with numeric operator requires a finite number",
                        cond.path
                    )));
                }
            }
            ConditionOperator::Eq | ConditionOperator::Neq | ConditionOperator::Contains => {
                if cond.value.is_none() {
                    return Err(WidgetPkgError::InvalidManifest(format!(
                        "condition on '{}' requires a comparison value",
                        cond.path
                    )));
                }
            }
        }
        out.push(cond);
    }
    Ok(out)
}

fn normalize_actions(
    mut actions: NotificationActions,
    fallback_title: &str,
) -> Result<NotificationActions, WidgetPkgError> {
    actions.highlight_widget_id = actions
        .highlight_widget_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(mut os) = actions.os_notification {
        os.title = os.title.trim().to_string();
        os.body = os.body.trim().to_string();
        if os.enabled && os.title.is_empty() {
            os.title = fallback_title.to_string();
        }
        actions.os_notification = Some(os);
    }

    if let Some(mut acp) = actions.route_to_acp_session {
        acp.target_session_id = acp.target_session_id.trim().to_string();
        acp.prompt_template = acp.prompt_template.trim().to_string();
        if acp.enabled {
            if acp.target_session_id.is_empty() {
                return Err(WidgetPkgError::InvalidManifest(
                    "routeToAcpSession targetSessionId cannot be empty when enabled".into(),
                ));
            }
            if acp.prompt_template.is_empty() {
                acp.prompt_template = DEFAULT_ACP_PROMPT_TEMPLATE.to_string();
            }
            actions.route_to_acp_session = Some(acp);
        } else if acp.target_session_id.is_empty() && acp.prompt_template.is_empty() {
            actions.route_to_acp_session = None;
        } else {
            actions.route_to_acp_session = Some(acp);
        }
    }

    Ok(actions)
}

/// Parse `"HH:MM"` into minutes since midnight (`0..1440`).
pub fn parse_hhmm_minutes(raw: &str) -> Result<(String, u16), WidgetPkgError> {
    let clean = raw.trim();
    let Some((hh, mm)) = clean.split_once(':') else {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "quietHours time '{raw}' must use HH:MM format"
        )));
    };
    let hour: u16 = hh.trim().parse().map_err(|_| {
        WidgetPkgError::InvalidManifest(format!("invalid hour in quietHours '{raw}'"))
    })?;
    let min: u16 = mm.trim().parse().map_err(|_| {
        WidgetPkgError::InvalidManifest(format!("invalid minute in quietHours '{raw}'"))
    })?;
    if hour > 23 || min > 59 {
        return Err(WidgetPkgError::InvalidManifest(format!(
            "quietHours time '{raw}' out of range (00:00–23:59)"
        )));
    }
    Ok((format!("{hour:02}:{min:02}"), hour * 60 + min))
}

impl NotificationPreset {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        self.id = self.id.trim().to_string();
        if self.id.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "notificationPreset id cannot be empty".into(),
            ));
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(format!(
                "notificationPreset '{}' name cannot be empty",
                self.id
            )));
        }
        self.description = self
            .description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        self.topic = normalize_topic_pattern(&self.topic)?;
        self.conditions = normalize_conditions(self.conditions)?;
        self.dedup_key_template = self
            .dedup_key_template
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.actions = normalize_actions(self.actions, &self.name)?;
        Ok(self)
    }

    pub fn validate(&self) -> Result<(), WidgetPkgError> {
        let _ = self.clone().normalized()?;
        Ok(())
    }
}

impl NotificationRule {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        self.id = self.id.trim().to_string();
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(WidgetPkgError::InvalidManifest(
                "notification rule name cannot be empty".into(),
            ));
        }
        self.topic = normalize_topic_pattern(&self.topic)?;
        self.conditions = normalize_conditions(self.conditions)?;
        self.dedup_key_template = self
            .dedup_key_template
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.actions = normalize_actions(self.actions, &self.name)?;
        self.source_widget_id = self
            .source_widget_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Ok(self)
    }
}

impl QuietHoursConfig {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        if !self.enabled && self.start_hhmm.trim().is_empty() && self.end_hhmm.trim().is_empty() {
            return Ok(Self::default());
        }
        let (start_norm, _) = parse_hhmm_minutes(&self.start_hhmm)?;
        let (end_norm, _) = parse_hhmm_minutes(&self.end_hhmm)?;
        self.start_hhmm = start_norm;
        self.end_hhmm = end_norm;
        Ok(self)
    }
}

impl NotificationSettings {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        self.quiet_hours = match self.quiet_hours {
            Some(q) => Some(q.normalized()?),
            None => None,
        };
        Ok(self)
    }
}
