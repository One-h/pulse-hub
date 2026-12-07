use crate::WidgetPkgError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_HITL_TIMEOUT_SEC: f64 = 300.0;
pub const MIN_HITL_TIMEOUT_SEC: f64 = 0.05;
pub const MAX_HITL_TIMEOUT_SEC: f64 = 86_400.0;
pub const DEFAULT_SOURCE_AGENT: &str = "external-agent";

fn default_source_agent() -> String {
    DEFAULT_SOURCE_AGENT.to_string()
}

fn default_timeout_sec() -> f64 {
    DEFAULT_HITL_TIMEOUT_SEC
}

fn default_empty_object() -> Value {
    json!({ "blocks": [] })
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitlUrgency {
    Silent,
    #[default]
    Normal,
    Attention,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitlResponseKind {
    #[default]
    Confirm,
    Choice,
    Form,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitlOptionTone {
    Primary,
    #[default]
    Default,
    Danger,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HitlOption {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub tone: HitlOptionTone,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitlFormFieldKind {
    #[default]
    Text,
    Select,
    Boolean,
    Number,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(untagged)]
pub enum HitlSelectOption {
    Value(String),
    Labeled { value: String, label: String },
}

impl HitlSelectOption {
    pub fn value_str(&self) -> &str {
        match self {
            Self::Value(v) => v.as_str(),
            Self::Labeled { value, .. } => value.as_str(),
        }
    }

    pub fn label_str(&self) -> &str {
        match self {
            Self::Value(v) => v.as_str(),
            Self::Labeled { label, .. } => label.as_str(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlFormField {
    #[serde(alias = "name", alias = "key")]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(rename = "type", alias = "kind", default)]
    pub field_type: HitlFormFieldKind,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", alias = "default")]
    pub default_value: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<HitlSelectOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HitlResponseSpec {
    pub kind: HitlResponseKind,
    pub options: Vec<HitlOption>,
    pub fields: Vec<HitlFormField>,
    pub allow_comment: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submit_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancel_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlAskRequest {
    pub title: String,
    #[serde(default = "default_source_agent")]
    pub source_agent: String,
    #[serde(default)]
    pub urgency: HitlUrgency,
    #[serde(default = "default_timeout_sec")]
    pub timeout_sec: f64,
    #[serde(default = "default_empty_object")]
    pub body: Value,
    #[serde(default)]
    pub response: HitlResponseSpec,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitlAskStatus {
    Answered,
    Dismissed,
    Timeout,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlAskResult {
    pub request_id: String,
    pub status: HitlAskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choice: Option<String>,
    #[serde(default)]
    pub values: HashMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub answered_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlAskCard {
    pub request_id: String,
    pub title: String,
    pub source_agent: String,
    pub urgency: HitlUrgency,
    pub timeout_sec: f64,
    pub body: Value,
    pub response: HitlResponseSpec,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HitlPresentStatus {
    #[default]
    Running,
    Success,
    Warning,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlPresentRequest {
    #[serde(default)]
    pub card_id: String,
    pub title: String,
    #[serde(default = "default_source_agent")]
    pub source_agent: String,
    #[serde(default)]
    pub status: HitlPresentStatus,
    #[serde(default)]
    pub urgency: HitlUrgency,
    #[serde(default = "default_true")]
    pub dismissible: bool,
    #[serde(default = "default_empty_object")]
    pub body: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlPresentCard {
    pub card_id: String,
    pub title: String,
    pub source_agent: String,
    pub status: HitlPresentStatus,
    pub urgency: HitlUrgency,
    pub dismissible: bool,
    pub body: Value,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlAskSubmission {
    pub request_id: String,
    pub status: HitlAskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choice: Option<String>,
    #[serde(default)]
    pub values: HashMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlInboxSnapshot {
    #[serde(default)]
    pub pending_asks: Vec<HitlAskCard>,
    #[serde(default)]
    pub ephemeral_cards: Vec<HitlPresentCard>,
    pub pending_ask_count: usize,
    pub total_count: usize,
    pub has_attention: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitlClearResult {
    pub cleared_count: usize,
    pub snapshot: HitlInboxSnapshot,
}

fn normalize_body_value(body: Value) -> Result<Value, WidgetPkgError> {
    if body.is_null() {
        return Ok(default_empty_object());
    }
    if let Some(text) = body.as_str() {
        return Ok(json!({
            "blocks": [{ "type": "markdown", "content": text }]
        }));
    }
    if !body.is_object() {
        return Err(WidgetPkgError::InvalidHitl(
            "body must be a JSON object compatible with SchemaCard".into(),
        ));
    }
    Ok(body)
}

fn normalize_options(options: Vec<HitlOption>) -> Result<Vec<HitlOption>, WidgetPkgError> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(options.len());
    for opt in options {
        let id = opt.id.trim().to_string();
        let label = opt.label.trim().to_string();
        if id.is_empty() {
            return Err(WidgetPkgError::InvalidHitl(
                "response option id cannot be empty".into(),
            ));
        }
        if label.is_empty() {
            return Err(WidgetPkgError::InvalidHitl(format!(
                "response option '{id}' label cannot be empty"
            )));
        }
        if !seen.insert(id.clone()) {
            return Err(WidgetPkgError::InvalidHitl(format!(
                "duplicate response option id '{id}'"
            )));
        }
        out.push(HitlOption {
            id,
            label,
            tone: opt.tone,
        });
    }
    Ok(out)
}

fn normalize_fields(fields: Vec<HitlFormField>) -> Result<Vec<HitlFormField>, WidgetPkgError> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(fields.len());
    for mut field in fields {
        let id = field.id.trim().to_string();
        if id.is_empty() {
            return Err(WidgetPkgError::InvalidHitl(
                "form field id cannot be empty".into(),
            ));
        }
        if !seen.insert(id.clone()) {
            return Err(WidgetPkgError::InvalidHitl(format!(
                "duplicate form field id '{id}'"
            )));
        }
        field.id = id.clone();
        let trimmed_label = field.label.trim().to_string();
        field.label = if trimmed_label.is_empty() {
            id.clone()
        } else {
            trimmed_label
        };

        if field.field_type == HitlFormFieldKind::Select {
            if field.options.is_empty() {
                return Err(WidgetPkgError::InvalidHitl(format!(
                    "select field '{id}' must specify at least one option"
                )));
            }
            for opt in &field.options {
                if opt.value_str().trim().is_empty() {
                    return Err(WidgetPkgError::InvalidHitl(format!(
                        "select field '{id}' contains an empty option value"
                    )));
                }
            }
        }

        if let (Some(min), Some(max)) = (field.min, field.max) {
            if min > max {
                return Err(WidgetPkgError::InvalidHitl(format!(
                    "number field '{id}' has min ({min}) greater than max ({max})"
                )));
            }
        }

        out.push(field);
    }
    Ok(out)
}

impl HitlAskRequest {
    pub fn normalized(mut self) -> Result<Self, WidgetPkgError> {
        let clean_title = self.title.trim().to_string();
        if clean_title.is_empty() {
            return Err(WidgetPkgError::InvalidHitl(
                "ui_ask title cannot be empty".into(),
            ));
        }
        self.title = clean_title;

        let clean_agent = self.source_agent.trim().to_string();
        self.source_agent = if clean_agent.is_empty() {
            default_source_agent()
        } else {
            clean_agent
        };

        if !self.timeout_sec.is_finite()
            || self.timeout_sec < MIN_HITL_TIMEOUT_SEC
            || self.timeout_sec > MAX_HITL_TIMEOUT_SEC
        {
            return Err(WidgetPkgError::InvalidHitl(format!(
                "timeoutSec must be between {MIN_HITL_TIMEOUT_SEC} and {MAX_HITL_TIMEOUT_SEC}"
            )));
        }

        self.body = normalize_body_value(self.body)?;

        let mut options = normalize_options(self.response.options)?;
        let fields = normalize_fields(self.response.fields)?;

        match self.response.kind {
            HitlResponseKind::Confirm => {
                if options.is_empty() {
                    let confirm_label = self
                        .response
                        .submit_label
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Confirm")
                        .to_string();
                    let cancel_label = self
                        .response
                        .cancel_label
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Cancel")
                        .to_string();
                    options = vec![
                        HitlOption {
                            id: "confirm".to_string(),
                            label: confirm_label,
                            tone: HitlOptionTone::Primary,
                        },
                        HitlOption {
                            id: "cancel".to_string(),
                            label: cancel_label,
                            tone: HitlOptionTone::Danger,
                        },
                    ];
                }
            }
            HitlResponseKind::Choice => {
                if options.is_empty() {
                    return Err(WidgetPkgError::InvalidHitl(
                        "ui_ask with response.kind='choice' requires at least one option".into(),
                    ));
                }
            }
            HitlResponseKind::Form => {
                if fields.is_empty() {
                    return Err(WidgetPkgError::InvalidHitl(
                        "ui_ask with response.kind='form' requires at least one field".into(),
                    ));
                }
            }
        }

        self.response.options = options;
        self.response.fields = fields;
        Ok(self)
    }
}

impl HitlPresentRequest {
    pub fn normalized<F>(mut self, generate_id: F) -> Result<Self, WidgetPkgError>
    where
        F: FnOnce() -> String,
    {
        let clean_title = self.title.trim().to_string();
        if clean_title.is_empty() {
            return Err(WidgetPkgError::InvalidHitl(
                "ui_present title cannot be empty".into(),
            ));
        }
        self.title = clean_title;

        let clean_id = self.card_id.trim().to_string();
        self.card_id = if clean_id.is_empty() {
            generate_id()
        } else {
            clean_id
        };

        let clean_agent = self.source_agent.trim().to_string();
        self.source_agent = if clean_agent.is_empty() {
            default_source_agent()
        } else {
            clean_agent
        };

        self.body = normalize_body_value(self.body)?;
        if self.status != HitlPresentStatus::Running {
            self.dismissible = true;
        }
        Ok(self)
    }
}

fn normalize_comment(allow_comment: bool, comment: Option<&str>) -> Option<String> {
    if !allow_comment {
        return None;
    }
    comment
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

impl HitlAskSubmission {
    pub fn validate_against(&self, card: &HitlAskCard) -> Result<HitlAskResult, WidgetPkgError> {
        if self.status == HitlAskStatus::Timeout {
            return Err(WidgetPkgError::InvalidHitl(
                "client submission status cannot be 'timeout'".into(),
            ));
        }

        let comment = normalize_comment(card.response.allow_comment, self.comment.as_deref());
        let answered_at = format_utc_timestamp_iso(now_epoch_ms());

        if self.status == HitlAskStatus::Dismissed {
            return Ok(HitlAskResult {
                request_id: card.request_id.clone(),
                status: HitlAskStatus::Dismissed,
                choice: None,
                values: HashMap::new(),
                comment,
                answered_at,
            });
        }

        match card.response.kind {
            HitlResponseKind::Confirm | HitlResponseKind::Choice => {
                let raw_choice = self
                    .choice
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        WidgetPkgError::InvalidHitl("missing choice for confirm/choice card".into())
                    })?;

                if !card.response.options.iter().any(|o| o.id == raw_choice) {
                    return Err(WidgetPkgError::InvalidHitl(format!(
                        "choice '{raw_choice}' is not among declared options"
                    )));
                }

                Ok(HitlAskResult {
                    request_id: card.request_id.clone(),
                    status: HitlAskStatus::Answered,
                    choice: Some(raw_choice.to_string()),
                    values: HashMap::new(),
                    comment,
                    answered_at,
                })
            }
            HitlResponseKind::Form => {
                let mut normalized_values = HashMap::new();
                for field in &card.response.fields {
                    let raw = self
                        .values
                        .get(&field.id)
                        .cloned()
                        .or_else(|| field.default_value.clone());

                    match field.field_type {
                        HitlFormFieldKind::Text => {
                            let text_val = match raw {
                                None | Some(Value::Null) => None,
                                Some(Value::String(s)) => {
                                    let t = s.trim().to_string();
                                    if t.is_empty() {
                                        None
                                    } else {
                                        Some(t)
                                    }
                                }
                                Some(other) => {
                                    return Err(WidgetPkgError::InvalidHitl(format!(
                                        "form field '{}' expects text, got {other}",
                                        field.id
                                    )));
                                }
                            };
                            if field.required && text_val.is_none() {
                                return Err(WidgetPkgError::InvalidHitl(format!(
                                    "form field '{}' is required",
                                    field.label
                                )));
                            }
                            if let Some(val) = text_val {
                                normalized_values.insert(field.id.clone(), Value::String(val));
                            }
                        }
                        HitlFormFieldKind::Select => {
                            let sel_val = match raw {
                                None | Some(Value::Null) => None,
                                Some(Value::String(s)) => {
                                    let t = s.trim().to_string();
                                    if t.is_empty() {
                                        None
                                    } else {
                                        Some(t)
                                    }
                                }
                                Some(other) => {
                                    return Err(WidgetPkgError::InvalidHitl(format!(
                                        "select field '{}' expects string option, got {other}",
                                        field.id
                                    )));
                                }
                            };
                            if field.required && sel_val.is_none() {
                                return Err(WidgetPkgError::InvalidHitl(format!(
                                    "form field '{}' is required",
                                    field.label
                                )));
                            }
                            if let Some(val) = sel_val {
                                if !field.options.iter().any(|opt| opt.value_str() == val) {
                                    return Err(WidgetPkgError::InvalidHitl(format!(
                                        "invalid option '{val}' for field '{}'",
                                        field.id
                                    )));
                                }
                                normalized_values.insert(field.id.clone(), Value::String(val));
                            }
                        }
                        HitlFormFieldKind::Boolean => {
                            let bool_val = match raw {
                                None | Some(Value::Null) => false,
                                Some(Value::Bool(b)) => b,
                                Some(other) => {
                                    return Err(WidgetPkgError::InvalidHitl(format!(
                                        "boolean field '{}' expects boolean, got {other}",
                                        field.id
                                    )));
                                }
                            };
                            normalized_values.insert(field.id.clone(), Value::Bool(bool_val));
                        }
                        HitlFormFieldKind::Number => {
                            let num_val = match raw {
                                None | Some(Value::Null) => None,
                                Some(Value::Number(n)) => n.as_f64(),
                                Some(Value::String(s)) if !s.trim().is_empty() => {
                                    Some(s.trim().parse::<f64>().map_err(|_| {
                                        WidgetPkgError::InvalidHitl(format!(
                                            "number field '{}' received invalid number '{s}'",
                                            field.id
                                        ))
                                    })?)
                                }
                                Some(Value::String(_)) => None,
                                Some(other) => {
                                    return Err(WidgetPkgError::InvalidHitl(format!(
                                        "number field '{}' expects number, got {other}",
                                        field.id
                                    )));
                                }
                            };
                            if field.required && num_val.is_none() {
                                return Err(WidgetPkgError::InvalidHitl(format!(
                                    "form field '{}' is required",
                                    field.label
                                )));
                            }
                            if let Some(num) = num_val {
                                if !num.is_finite() {
                                    return Err(WidgetPkgError::InvalidHitl(format!(
                                        "number field '{}' must be finite",
                                        field.id
                                    )));
                                }
                                if let Some(min) = field.min {
                                    if num < min {
                                        return Err(WidgetPkgError::InvalidHitl(format!(
                                            "form field '{}' must be >= {min}",
                                            field.label
                                        )));
                                    }
                                }
                                if let Some(max) = field.max {
                                    if num > max {
                                        return Err(WidgetPkgError::InvalidHitl(format!(
                                            "form field '{}' must be <= {max}",
                                            field.label
                                        )));
                                    }
                                }
                                normalized_values.insert(field.id.clone(), json!(num));
                            }
                        }
                    }
                }

                let choice = self
                    .choice
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);

                Ok(HitlAskResult {
                    request_id: card.request_id.clone(),
                    status: HitlAskStatus::Answered,
                    choice,
                    values: normalized_values,
                    comment,
                    answered_at,
                })
            }
        }
    }
}

pub fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Format an epoch millisecond timestamp as RFC3339 / ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
pub fn format_utc_timestamp_iso(epoch_ms: i64) -> String {
    let clamped_ms = epoch_ms.max(0) as u64;
    let total_secs = clamped_ms / 1000;
    let millis = clamped_ms % 1000;
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant civil-from-days algorithm (days since 1970-01-01)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_confirm_choice_and_form_hitl_requests_and_validates_submissions() {
        // 1. Confirm request auto-populates default confirm/cancel options
        let confirm_req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Restart local worker?",
            "sourceAgent": "codex"
        }))
        .expect("parse confirm ask");
        let confirm_norm = confirm_req.normalized().expect("normalize confirm");
        assert_eq!(confirm_norm.timeout_sec, DEFAULT_HITL_TIMEOUT_SEC);
        assert_eq!(confirm_norm.response.kind, HitlResponseKind::Confirm);
        assert_eq!(confirm_norm.response.options.len(), 2);
        assert_eq!(confirm_norm.response.options[0].id, "confirm");
        assert_eq!(confirm_norm.response.options[1].id, "cancel");

        // 2. Choice request without options fails cleanly
        let bad_choice: HitlAskRequest = serde_json::from_value(json!({
            "title": "Pick one",
            "response": { "kind": "choice", "options": [] }
        }))
        .expect("parse bad choice");
        assert!(matches!(
            bad_choice.normalized(),
            Err(WidgetPkgError::InvalidHitl(_))
        ));

        // 3. Form request validates fields and submission types/bounds
        let form_req: HitlAskRequest = serde_json::from_value(json!({
            "title": "Deploy parameters",
            "sourceAgent": "claude-code",
            "urgency": "attention",
            "timeoutSec": 120,
            "body": {
                "blocks": [{ "type": "markdown", "content": "Review rollout config" }]
            },
            "response": {
                "kind": "form",
                "allowComment": true,
                "fields": [
                    { "id": "env", "label": "Target Env", "type": "select", "required": true, "options": ["staging", "prod"] },
                    { "id": "replicas", "label": "Replicas", "type": "number", "required": true, "min": 1, "max": 10 },
                    { "id": "dryRun", "label": "Dry Run", "type": "boolean", "defaultValue": true },
                    { "id": "reason", "label": "Reason", "type": "text" }
                ]
            }
        }))
        .expect("parse form ask");
        let form_norm = form_req.normalized().expect("normalize form");
        let card = HitlAskCard {
            request_id: "ask-1".into(),
            title: form_norm.title.clone(),
            source_agent: form_norm.source_agent.clone(),
            urgency: form_norm.urgency,
            timeout_sec: form_norm.timeout_sec,
            body: form_norm.body.clone(),
            response: form_norm.response.clone(),
            created_at: 1000,
            expires_at: 121000,
        };

        // Invalid out-of-range number rejected
        let bad_sub = HitlAskSubmission {
            request_id: "ask-1".into(),
            status: HitlAskStatus::Answered,
            choice: None,
            values: HashMap::from([
                ("env".into(), json!("prod")),
                ("replicas".into(), json!(42)),
            ]),
            comment: Some("ship it".into()),
        };
        assert!(matches!(
            bad_sub.validate_against(&card),
            Err(WidgetPkgError::InvalidHitl(_))
        ));

        // Valid form submission succeeds and normalizes comment + defaults
        let ok_sub = HitlAskSubmission {
            request_id: "ask-1".into(),
            status: HitlAskStatus::Answered,
            choice: None,
            values: HashMap::from([
                ("env".into(), json!("prod")),
                ("replicas".into(), json!("3")),
            ]),
            comment: Some("  LGTM  ".into()),
        };
        let res = ok_sub.validate_against(&card).expect("valid form");
        assert_eq!(res.status, HitlAskStatus::Answered);
        assert_eq!(res.values["env"], json!("prod"));
        assert_eq!(res.values["replicas"], json!(3.0));
        assert_eq!(res.values["dryRun"], json!(true));
        assert_eq!(res.comment.as_deref(), Some("LGTM"));
        assert!(res.answered_at.ends_with('Z'));
    }

    #[test]
    fn formats_utc_epoch_ms_into_iso8601_cleanly() {
        assert_eq!(format_utc_timestamp_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_utc_timestamp_iso(1_765_000_000_123),
            "2025-12-06T05:46:40.123Z"
        );
    }
}
