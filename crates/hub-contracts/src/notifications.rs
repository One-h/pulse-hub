use crate::desktop::EdgeDirection;
use crate::error::ContractError;
use crate::webhooks::{
    validate_away_threshold_sec, DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC,
    DEFAULT_LONG_TASK_THRESHOLD_SEC,
};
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

fn default_long_task_threshold_sec() -> u64 {
    DEFAULT_LONG_TASK_THRESHOLD_SEC
}

fn default_approval_timeout_threshold_sec() -> u64 {
    DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC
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
    #[serde(default)]
    pub include_previous_baseline: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_series_key: Option<String>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub webhook_target_ids: Vec<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct NotificationSettings {
    pub notifications_muted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quiet_hours: Option<QuietHoursConfig>,
    #[serde(default)]
    pub auto_routing_paused: bool,
    #[serde(default = "default_true")]
    pub os_notify_on_hitl_ask: bool,
    #[serde(default = "default_true")]
    pub os_notify_on_acp_permission: bool,
    #[serde(default = "default_true")]
    pub os_notify_on_acp_complete: bool,
    #[serde(default = "default_true")]
    pub os_notify_only_when_unfocused: bool,
    #[serde(default = "default_true")]
    pub away_long_task_enabled: bool,
    #[serde(default = "default_long_task_threshold_sec")]
    pub away_long_task_threshold_sec: u64,
    #[serde(default = "default_true")]
    pub away_approval_timeout_enabled: bool,
    #[serde(default = "default_approval_timeout_threshold_sec")]
    pub away_approval_timeout_threshold_sec: u64,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            notifications_muted: false,
            quiet_hours: None,
            auto_routing_paused: false,
            os_notify_on_hitl_ask: true,
            os_notify_on_acp_permission: true,
            os_notify_on_acp_complete: true,
            os_notify_only_when_unfocused: true,
            away_long_task_enabled: true,
            away_long_task_threshold_sec: DEFAULT_LONG_TASK_THRESHOLD_SEC,
            away_approval_timeout_enabled: true,
            away_approval_timeout_threshold_sec: DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OsNotificationPermissionState {
    Granted,
    Denied,
    Prompt,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OsNotificationPermissionInfo {
    pub state: OsNotificationPermissionState,
    pub plugin_available: bool,
    pub platform: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OsNotificationTestResult {
    pub sent: bool,
    pub permission_state: OsNotificationPermissionState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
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

fn normalize_topic_pattern(raw: &str) -> Result<String, ContractError> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err(ContractError::InvalidManifest(
            "notification rule topic cannot be empty".into(),
        ));
    }
    if clean.chars().any(char::is_whitespace) {
        return Err(ContractError::InvalidManifest(format!(
            "notification rule topic '{clean}' cannot contain whitespace"
        )));
    }
    Ok(clean.to_string())
}

fn validate_notification_json_path_inner(
    raw: &str,
    allow_template_hint: bool,
) -> Result<(), ContractError> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err(ContractError::InvalidManifest(
            "notification condition path cannot be empty".into(),
        ));
    }
    if clean.chars().any(char::is_control) {
        return Err(ContractError::InvalidManifest(format!(
            "notification path '{clean}' cannot contain control characters"
        )));
    }
    if allow_template_hint && (clean.contains("{{") || clean.contains("}}")) {
        return Err(ContractError::InvalidManifest(format!(
            "notification condition path '{clean}' must be a dot/bracket JSON path (e.g. 'cpuPercent'), not a '{{{{...}}}}' template"
        )));
    }
    if matches!(clean, "$topic" | "$source" | "$ts") {
        return Ok(());
    }

    let mut s = clean;
    if let Some(rest) = s.strip_prefix("$.") {
        s = rest;
    } else if let Some(rest) = s.strip_prefix('$') {
        s = rest.trim_start_matches('.');
    }
    if s.is_empty() {
        return Err(ContractError::InvalidManifest(format!(
            "notification path '{clean}' is incomplete"
        )));
    }

    for dot_part in s.split('.') {
        if dot_part.is_empty() {
            return Err(ContractError::InvalidManifest(format!(
                "notification path '{clean}' contains an empty segment"
            )));
        }
        let mut rem = dot_part;
        while !rem.is_empty() {
            if let Some(open) = rem.find('[') {
                let prefix = &rem[..open];
                if prefix.contains(']') {
                    return Err(ContractError::InvalidManifest(format!(
                        "notification path '{clean}' contains an unmatched ']'"
                    )));
                }
                let after_open = &rem[open + 1..];
                let Some(close) = after_open.find(']') else {
                    return Err(ContractError::InvalidManifest(format!(
                        "notification path '{clean}' contains an unclosed '['"
                    )));
                };
                let idx_str = after_open[..close].trim();
                if idx_str.is_empty() || idx_str.parse::<usize>().is_err() {
                    return Err(ContractError::InvalidManifest(format!(
                        "notification path '{clean}' has invalid array index '[{idx_str}]'"
                    )));
                }
                rem = &after_open[close + 1..];
            } else {
                if rem.contains(']') {
                    return Err(ContractError::InvalidManifest(format!(
                        "notification path '{clean}' contains an unmatched ']'"
                    )));
                }
                break;
            }
        }
    }
    Ok(())
}

/// Validate a condition JSON path (`$topic`, `$source`, `$ts`, or `a.b[0].c` / `$.a.b`).
pub fn validate_notification_json_path(raw: &str) -> Result<(), ContractError> {
    validate_notification_json_path_inner(raw, true)
}

/// Validate and normalize an optional `dedupKeyTemplate` string.
pub fn validate_dedup_key_template(raw: &str) -> Result<Option<String>, ContractError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().any(char::is_control) {
        return Err(ContractError::InvalidManifest(
            "dedupKeyTemplate cannot contain control characters or newlines".into(),
        ));
    }
    if trimmed.chars().count() > 512 {
        return Err(ContractError::InvalidManifest(
            "dedupKeyTemplate exceeds maximum length of 512 characters".into(),
        ));
    }

    let reject_stray_single_braces = |literal: &str| -> Result<(), ContractError> {
        if literal.contains('{') || literal.contains('}') {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': placeholders must use double braces '{{{{field}}}}'"
            )));
        }
        Ok(())
    };

    let mut rest = trimmed;
    while let Some(open_idx) = rest.find("{{") {
        let before = &rest[..open_idx];
        if before.contains("}}") {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': unmatched '}}}}'"
            )));
        }
        reject_stray_single_braces(before)?;

        let after_open = &rest[open_idx + 2..];
        let Some(close_idx) = after_open.find("}}") else {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': unclosed '{{{{'"
            )));
        };
        let inner = &after_open[..close_idx];
        if inner.contains("{{") {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': nested '{{{{' inside placeholder"
            )));
        }
        if inner.contains('{') || inner.contains('}') {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': unexpected brace inside placeholder"
            )));
        }
        let key = inner.trim();
        if key.is_empty() {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': empty placeholder '{{{{}}}}'"
            )));
        }
        if key.starts_with("secret:") {
            return Err(ContractError::InvalidManifest(
                "dedupKeyTemplate cannot reference secret placeholders".into(),
            ));
        }
        if key.chars().any(char::is_whitespace) {
            return Err(ContractError::InvalidManifest(format!(
                "invalid dedupKeyTemplate '{trimmed}': placeholder '{{{{{key}}}}}' cannot contain whitespace"
            )));
        }
        if !matches!(
            key,
            "topic" | "$topic" | "source" | "$source" | "ts" | "$ts" | "payload" | "$payload"
        ) {
            validate_notification_json_path_inner(key, false).map_err(|_| {
                ContractError::InvalidManifest(format!(
                    "invalid dedupKeyTemplate '{trimmed}': invalid placeholder path '{key}'"
                ))
            })?;
        }
        rest = &after_open[close_idx + 2..];
    }

    if rest.contains("}}") {
        return Err(ContractError::InvalidManifest(format!(
            "invalid dedupKeyTemplate '{trimmed}': unmatched '}}}}'"
        )));
    }
    reject_stray_single_braces(rest)?;

    Ok(Some(trimmed.to_string()))
}

pub fn normalize_notification_conditions(
    conditions: Vec<NotificationCondition>,
) -> Result<Vec<NotificationCondition>, ContractError> {
    let mut out = Vec::with_capacity(conditions.len());
    for mut cond in conditions {
        cond.path = cond.path.trim().to_string();
        validate_notification_json_path(&cond.path)?;
        match cond.op {
            ConditionOperator::Exists => {
                if let Some(ref val) = cond.value {
                    if !val.is_boolean() {
                        return Err(ContractError::InvalidManifest(format!(
                            "condition on '{}' with 'exists' operator only accepts a boolean or omitted value",
                            cond.path
                        )));
                    }
                }
            }
            ConditionOperator::Gt
            | ConditionOperator::Gte
            | ConditionOperator::Lt
            | ConditionOperator::Lte => {
                let val = cond.value.as_ref().ok_or_else(|| {
                    ContractError::InvalidManifest(format!(
                        "numeric comparison on '{}' requires a numeric value",
                        cond.path
                    ))
                })?;
                if parse_finite_number(val).is_none() {
                    return Err(ContractError::InvalidManifest(format!(
                        "condition on '{}' with numeric operator requires a finite number",
                        cond.path
                    )));
                }
            }
            ConditionOperator::Eq | ConditionOperator::Neq | ConditionOperator::Contains => {
                if cond.value.is_none() {
                    return Err(ContractError::InvalidManifest(format!(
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
) -> Result<NotificationActions, ContractError> {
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
        acp.baseline_series_key = match acp.baseline_series_key {
            Some(ref raw) if !raw.trim().is_empty() => {
                Some(crate::series::validate_series_key(raw)?)
            }
            _ => None,
        };
        if acp.enabled {
            if acp.target_session_id.is_empty() {
                return Err(ContractError::InvalidManifest(
                    "routeToAcpSession targetSessionId cannot be empty when enabled".into(),
                ));
            }
            if acp.prompt_template.is_empty() {
                acp.prompt_template = DEFAULT_ACP_PROMPT_TEMPLATE.to_string();
            }
            actions.route_to_acp_session = Some(acp);
        } else if acp.target_session_id.is_empty()
            && acp.prompt_template.is_empty()
            && !acp.include_previous_baseline
            && acp.baseline_series_key.is_none()
        {
            actions.route_to_acp_session = None;
        } else {
            actions.route_to_acp_session = Some(acp);
        }
    }

    let mut dedup_targets = Vec::with_capacity(actions.webhook_target_ids.len());
    for raw_id in actions.webhook_target_ids {
        let trimmed = raw_id.trim();
        if !trimmed.is_empty() && !dedup_targets.iter().any(|existing| existing == trimmed) {
            dedup_targets.push(trimmed.to_string());
        }
    }
    actions.webhook_target_ids = dedup_targets;

    Ok(actions)
}

/// Parse `"HH:MM"` into minutes since midnight (`0..1440`).
pub fn parse_hhmm_minutes(raw: &str) -> Result<(String, u16), ContractError> {
    let clean = raw.trim();
    let Some((hh, mm)) = clean.split_once(':') else {
        return Err(ContractError::InvalidManifest(format!(
            "quietHours time '{raw}' must use HH:MM format"
        )));
    };
    let hour: u16 = hh.trim().parse().map_err(|_| {
        ContractError::InvalidManifest(format!("invalid hour in quietHours '{raw}'"))
    })?;
    let min: u16 = mm.trim().parse().map_err(|_| {
        ContractError::InvalidManifest(format!("invalid minute in quietHours '{raw}'"))
    })?;
    if hour > 23 || min > 59 {
        return Err(ContractError::InvalidManifest(format!(
            "quietHours time '{raw}' out of range (00:00–23:59)"
        )));
    }
    Ok((format!("{hour:02}:{min:02}"), hour * 60 + min))
}

impl NotificationPreset {
    pub fn normalized(mut self) -> Result<Self, ContractError> {
        self.id = self.id.trim().to_string();
        if self.id.is_empty() {
            return Err(ContractError::InvalidManifest(
                "notificationPreset id cannot be empty".into(),
            ));
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(ContractError::InvalidManifest(format!(
                "notificationPreset '{}' name cannot be empty",
                self.id
            )));
        }
        self.description = self
            .description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        self.topic = normalize_topic_pattern(&self.topic)?;
        self.conditions = normalize_notification_conditions(self.conditions)?;
        self.dedup_key_template = self
            .dedup_key_template
            .as_deref()
            .map(validate_dedup_key_template)
            .transpose()?
            .flatten();
        self.actions = normalize_actions(self.actions, &self.name)?;
        Ok(self)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        let _ = self.clone().normalized()?;
        Ok(())
    }
}

impl NotificationRule {
    pub fn normalized(mut self) -> Result<Self, ContractError> {
        self.id = self.id.trim().to_string();
        if self.id.chars().any(char::is_control) {
            return Err(ContractError::InvalidManifest(
                "notification rule id cannot contain control characters".into(),
            ));
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(ContractError::InvalidManifest(
                "notification rule name cannot be empty".into(),
            ));
        }
        self.topic = normalize_topic_pattern(&self.topic)?;
        self.conditions = normalize_notification_conditions(self.conditions)?;
        self.dedup_key_template = self
            .dedup_key_template
            .as_deref()
            .map(validate_dedup_key_template)
            .transpose()?
            .flatten();
        self.actions = normalize_actions(self.actions, &self.name)?;
        self.source_widget_id = self
            .source_widget_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Ok(self)
    }
}

impl QuietHoursConfig {
    pub fn normalized(mut self) -> Result<Self, ContractError> {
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
    pub fn normalized(mut self) -> Result<Self, ContractError> {
        self.quiet_hours = match self.quiet_hours {
            Some(q) => Some(q.normalized()?),
            None => None,
        };
        self.away_long_task_threshold_sec = validate_away_threshold_sec(
            self.away_long_task_threshold_sec,
            "awayLongTaskThresholdSec",
        )?;
        self.away_approval_timeout_threshold_sec = validate_away_threshold_sec(
            self.away_approval_timeout_threshold_sec,
            "awayApprovalTimeoutThresholdSec",
        )?;
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_condition_paths_exists_and_dedup_templates() {
        for ok_path in [
            "cpuPercent",
            "summary.totalWaiting",
            "engines[0].status",
            "$.meta.owner",
            "$topic",
            "$source",
            "$ts",
        ] {
            assert!(
                validate_notification_json_path(ok_path).is_ok(),
                "expected valid path: {ok_path}"
            );
        }

        for bad_path in [
            "",
            "   ",
            "$",
            "$.",
            "foo..bar",
            ".foo",
            "foo.",
            "items[]",
            "items[abc]",
            "items[-1]",
            "items[",
            "items]",
            "{{cpuPercent}}",
        ] {
            assert!(
                validate_notification_json_path(bad_path).is_err(),
                "expected invalid path: {bad_path}"
            );
        }

        for ok_tmpl in [
            "{{item.id}}",
            " {{topic}}-{{status}} ",
            "alert-{{engines[0].name}}",
            "{{source}}",
            "static-key",
        ] {
            assert!(
                validate_dedup_key_template(ok_tmpl).is_ok(),
                "expected valid dedup template: {ok_tmpl}"
            );
        }

        assert_eq!(validate_dedup_key_template("   ").unwrap(), None);

        for bad_tmpl in [
            "{{unclosed",
            "unmatched}}",
            "{{}}",
            "{{   }}",
            "{{a{{b}}}}",
            "{single}",
            "{{foo..bar}}",
            "{{items[abc]}}",
            "{{foo bar}}",
            "{{secret:api_token}}",
            "line1\n{{id}}",
        ] {
            assert!(
                validate_dedup_key_template(bad_tmpl).is_err(),
                "expected invalid dedup template: {bad_tmpl}"
            );
        }

        let bad_exists = NotificationRule {
            id: String::new(),
            name: "Bad exists".into(),
            enabled: true,
            topic: "alerts.*".into(),
            match_mode: ConditionMatchMode::All,
            conditions: vec![NotificationCondition {
                path: "error".into(),
                op: ConditionOperator::Exists,
                value: Some(json!("yes")),
            }],
            for_sec: 0,
            cooldown_sec: 0,
            dedup_key_template: None,
            dedup_ttl_sec: 0,
            actions: NotificationActions::default(),
            source_widget_id: None,
            created_at: 0,
            updated_at: 0,
        };
        assert!(bad_exists.normalized().is_err());
    }

    #[test]
    fn notification_settings_defaults_new_os_notify_flags_to_true_for_legacy_json() {
        let legacy: NotificationSettings =
            serde_json::from_str(r#"{"notificationsMuted":true,"autoRoutingPaused":false}"#)
                .expect("legacy json deserializes");
        assert!(legacy.notifications_muted);
        assert!(!legacy.auto_routing_paused);
        assert!(legacy.os_notify_on_hitl_ask);
        assert!(legacy.os_notify_on_acp_permission);
        assert!(legacy.os_notify_on_acp_complete);
        assert!(legacy.os_notify_only_when_unfocused);

        let explicit: NotificationSettings = serde_json::from_str(
            r#"{
                "notificationsMuted": false,
                "osNotifyOnHitlAsk": false,
                "osNotifyOnAcpPermission": true,
                "osNotifyOnAcpComplete": false,
                "osNotifyOnlyWhenUnfocused": false
            }"#,
        )
        .expect("explicit json deserializes");
        assert!(!explicit.os_notify_on_hitl_ask);
        assert!(explicit.os_notify_on_acp_permission);
        assert!(!explicit.os_notify_on_acp_complete);
        assert!(!explicit.os_notify_only_when_unfocused);
    }
}
