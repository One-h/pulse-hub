use crate::error::ContractError;
use crate::events::is_hub_topic;
use crate::notifications::parse_hhmm_minutes;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Default Event Bus topic prefix for native local wall-clock scheduled triggers.
pub const SCHEDULE_TOPIC_PREFIX: &str = "schedule.";

/// Minimum allowed interval (in seconds) between consecutive automatic schedule fires.
pub const MIN_SCHEDULE_INTERVAL_SEC: u64 = 60;

/// Default schedule timezone identifier (tracks the host operating system local timezone).
pub const DEFAULT_SCHEDULE_TIMEZONE: &str = "local";

fn default_true() -> bool {
    true
}

pub fn default_schedule_timezone() -> String {
    DEFAULT_SCHEDULE_TIMEZONE.to_string()
}

pub fn default_schedule_payload() -> Value {
    Value::Object(Map::new())
}

/// Supported wall-clock scheduling strategies for [`ScheduledTrigger`].
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleKind {
    #[default]
    DailyTime,
    WeekdaysTime,
    Cron,
    OnWakeOnceDaily,
}

impl ScheduleKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DailyTime => "daily_time",
            Self::WeekdaysTime => "weekdays_time",
            Self::Cron => "cron",
            Self::OnWakeOnceDaily => "on_wake_once_daily",
        }
    }
}

/// Anti-storm catch-up policy applied when one or more scheduled windows were missed during sleep or downtime.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MissedPolicy {
    #[default]
    Skip,
    FireOnceOnWake,
}

impl MissedPolicy {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Skip => "skip",
            Self::FireOnceOnWake => "fire_once_on_wake",
        }
    }
}

/// Persisted native local wall-clock scheduled trigger emitting `schedule.<id>` events onto the Event Bus.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTrigger {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub topic: String,
    #[serde(default = "default_schedule_payload")]
    pub payload_json: Value,
    #[serde(default)]
    pub schedule_kind: ScheduleKind,
    #[serde(default)]
    pub schedule_expr: String,
    #[serde(default = "default_schedule_timezone")]
    pub timezone: String,
    #[serde(default)]
    pub missed_policy: MissedPolicy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_fired_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_fire_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// Standard Event Bus payload emitted to `schedule.<id>` when a scheduled trigger fires.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleFireEvent {
    pub trigger_id: String,
    pub name: String,
    pub scheduled_at: i64,
    pub fired_at: i64,
    #[serde(default)]
    pub is_test: bool,
    #[serde(default = "default_schedule_payload")]
    pub payload: Value,
}

/// Outcome returned after manually test-firing a scheduled trigger.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleTestFireResult {
    pub trigger_id: String,
    pub topic: String,
    pub fired_at: i64,
    pub matched_rule_count: usize,
    pub dispatched_acp_count: usize,
}

/// Returns `true` if `topic` uses the `schedule.` prefix.
pub fn is_schedule_topic(topic: &str) -> bool {
    topic.trim().starts_with(SCHEDULE_TOPIC_PREFIX)
}

/// Validate a scheduled trigger Event Bus topic (must be non-empty, no whitespace, not `hub.*`).
pub fn validate_schedule_topic(raw: &str) -> Result<String, ContractError> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err(ContractError::InvalidManifest(
            "scheduled trigger topic cannot be empty".into(),
        ));
    }
    if clean.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ContractError::InvalidManifest(format!(
            "scheduled trigger topic '{clean}' cannot contain whitespace or control characters"
        )));
    }
    if clean.contains('*') {
        return Err(ContractError::InvalidManifest(format!(
            "scheduled trigger topic '{clean}' cannot contain wildcards"
        )));
    }
    if is_hub_topic(clean) {
        return Err(ContractError::InvalidManifest(format!(
            "scheduled trigger topic '{clean}' cannot use reserved 'hub.' prefix"
        )));
    }
    Ok(clean.to_string())
}

/// Validate a schedule timezone specification (`local`, `UTC`/`Z`/`GMT`, or fixed offset `±HH:MM` / `±HHMM`).
pub fn validate_schedule_timezone(raw: &str) -> Result<String, ContractError> {
    let clean = raw.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case(DEFAULT_SCHEDULE_TIMEZONE) {
        return Ok(DEFAULT_SCHEDULE_TIMEZONE.to_string());
    }
    if clean.eq_ignore_ascii_case("utc")
        || clean.eq_ignore_ascii_case("gmt")
        || clean.eq_ignore_ascii_case("z")
    {
        return Ok("UTC".to_string());
    }
    let bytes = clean.as_bytes();
    if bytes.is_empty() || (bytes[0] != b'+' && bytes[0] != b'-') {
        return Err(ContractError::InvalidManifest(format!(
            "invalid schedule timezone '{clean}'; expected 'local', 'UTC', or fixed offset like '+08:00'"
        )));
    }
    let sign = clean.chars().next().unwrap_or('+');
    let rest = &clean[1..];
    let (hh_str, mm_str) = if let Some((h, m)) = rest.split_once(':') {
        (h, m)
    } else if rest.len() == 4 && rest.bytes().all(|b| b.is_ascii_digit()) {
        (&rest[..2], &rest[2..])
    } else {
        return Err(ContractError::InvalidManifest(format!(
            "invalid schedule timezone offset '{clean}'; expected '±HH:MM'"
        )));
    };
    if hh_str.len() != 2
        || mm_str.len() != 2
        || !hh_str.bytes().all(|b| b.is_ascii_digit())
        || !mm_str.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(ContractError::InvalidManifest(format!(
            "invalid schedule timezone offset '{clean}'; expected '±HH:MM'"
        )));
    }
    let hour: u8 = hh_str.parse().map_err(|_| {
        ContractError::InvalidManifest(format!("invalid hour in timezone '{clean}'"))
    })?;
    let min: u8 = mm_str.parse().map_err(|_| {
        ContractError::InvalidManifest(format!("invalid minute in timezone '{clean}'"))
    })?;
    if hour > 23 || min > 59 {
        return Err(ContractError::InvalidManifest(format!(
            "timezone offset '{clean}' out of range (-23:59..=+23:59)"
        )));
    }
    if hour == 0 && min == 0 {
        return Ok("UTC".to_string());
    }
    Ok(format!("{sign}{hour:02}:{min:02}"))
}

fn cron_name_to_value(token: &str, names: &[(&str, u32)]) -> Option<u32> {
    let upper = token.to_ascii_uppercase();
    names.iter().find(|(k, _)| *k == upper).map(|(_, v)| *v)
}

fn validate_cron_atom(
    atom: &str,
    min: u32,
    max: u32,
    names: &[(&str, u32)],
    field_name: &str,
) -> Result<(), ContractError> {
    let trimmed = atom.trim();
    if trimmed.is_empty() {
        return Err(ContractError::InvalidManifest(format!(
            "empty cron entry in {field_name} field"
        )));
    }
    let (base, step_opt) = match trimmed.split_once('/') {
        Some((b, s)) => {
            if s.contains('/') {
                return Err(ContractError::InvalidManifest(format!(
                    "invalid cron step '{trimmed}' in {field_name} field"
                )));
            }
            let step: u32 = s.trim().parse().map_err(|_| {
                ContractError::InvalidManifest(format!(
                    "invalid cron step '{s}' in {field_name} field"
                ))
            })?;
            if step == 0 {
                return Err(ContractError::InvalidManifest(format!(
                    "cron step must be >= 1 in {field_name} field (minimum interval is {MIN_SCHEDULE_INTERVAL_SEC}s)"
                )));
            }
            (b.trim(), Some(step))
        }
        None => (trimmed, None),
    };

    let parse_val = |tok: &str| -> Result<u32, ContractError> {
        let t = tok.trim();
        if let Some(named) = cron_name_to_value(t, names) {
            return Ok(named);
        }
        let num: u32 = t.parse().map_err(|_| {
            ContractError::InvalidManifest(format!(
                "invalid cron value '{t}' in {field_name} field"
            ))
        })?;
        if num < min || num > max {
            return Err(ContractError::InvalidManifest(format!(
                "cron value '{num}' out of range ({min}..={max}) in {field_name} field"
            )));
        }
        Ok(num)
    };

    if base == "*" {
        return Ok(());
    }
    if let Some((start_raw, end_raw)) = base.split_once('-') {
        let start = parse_val(start_raw)?;
        let end = parse_val(end_raw)?;
        if start > end {
            return Err(ContractError::InvalidManifest(format!(
                "invalid cron range '{base}' in {field_name} field (start > end)"
            )));
        }
        return Ok(());
    }
    let _ = parse_val(base)?;
    if let Some(step) = step_opt {
        if step > max.saturating_sub(min).saturating_add(1) {
            // Valid per standard cron syntax (only fires on the base value).
            return Ok(());
        }
    }
    Ok(())
}

fn validate_cron_field(
    field: &str,
    min: u32,
    max: u32,
    names: &[(&str, u32)],
    field_name: &str,
) -> Result<(), ContractError> {
    if field.is_empty() {
        return Err(ContractError::InvalidManifest(format!(
            "empty cron {field_name} field"
        )));
    }
    for atom in field.split(',') {
        validate_cron_atom(atom, min, max, names, field_name)?;
    }
    Ok(())
}

const CRON_MONTH_NAMES: &[(&str, u32)] = &[
    ("JAN", 1),
    ("FEB", 2),
    ("MAR", 3),
    ("APR", 4),
    ("MAY", 5),
    ("JUN", 6),
    ("JUL", 7),
    ("AUG", 8),
    ("SEP", 9),
    ("OCT", 10),
    ("NOV", 11),
    ("DEC", 12),
];

const CRON_DOW_NAMES: &[(&str, u32)] = &[
    ("SUN", 0),
    ("MON", 1),
    ("TUE", 2),
    ("WED", 3),
    ("THU", 4),
    ("FRI", 5),
    ("SAT", 6),
];

/// Validate and normalize a schedule expression for the given [`ScheduleKind`].
/// Enforces minute-level granularity (>= 60s minimum interval) by rejecting sub-minute/6-field cron.
pub fn validate_schedule_expr(kind: ScheduleKind, raw: &str) -> Result<String, ContractError> {
    let clean = raw.trim();
    match kind {
        ScheduleKind::DailyTime | ScheduleKind::WeekdaysTime => {
            let (norm, _) = parse_hhmm_minutes(clean).map_err(|_| {
                ContractError::InvalidManifest(format!(
                    "invalid time '{clean}' for {}; expected HH:MM (00:00–23:59)",
                    kind.as_str()
                ))
            })?;
            Ok(norm)
        }
        ScheduleKind::OnWakeOnceDaily => {
            if clean.is_empty() {
                return Ok("00:00".to_string());
            }
            let (norm, _) = parse_hhmm_minutes(clean).map_err(|_| {
                ContractError::InvalidManifest(format!(
                    "invalid earliest time '{clean}' for on_wake_once_daily; expected HH:MM or empty"
                ))
            })?;
            Ok(norm)
        }
        ScheduleKind::Cron => {
            let parts: Vec<&str> = clean.split_whitespace().collect();
            if parts.len() != 5 {
                return Err(ContractError::InvalidManifest(format!(
                    "cron expression '{clean}' must have exactly 5 fields (minute hour day month weekday; minimum interval is {MIN_SCHEDULE_INTERVAL_SEC}s)"
                )));
            }
            validate_cron_field(parts[0], 0, 59, &[], "minute")?;
            validate_cron_field(parts[1], 0, 23, &[], "hour")?;
            validate_cron_field(parts[2], 1, 31, &[], "day-of-month")?;
            validate_cron_field(parts[3], 1, 12, CRON_MONTH_NAMES, "month")?;
            validate_cron_field(parts[4], 0, 7, CRON_DOW_NAMES, "day-of-week")?;
            Ok(parts.join(" "))
        }
    }
}

/// Validate optional static JSON payload attached to a scheduled trigger (normalizes `null` to `{}`).
pub fn validate_schedule_payload(raw: Value) -> Result<Value, ContractError> {
    match raw {
        Value::Null => Ok(Value::Object(Map::new())),
        Value::Object(map) => Ok(Value::Object(map)),
        _ => Err(ContractError::InvalidManifest(
            "scheduled trigger payloadJson must be a JSON object or null".into(),
        )),
    }
}

impl ScheduledTrigger {
    pub fn normalized(mut self) -> Result<Self, ContractError> {
        self.id = self.id.trim().to_string();
        if self.id.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(ContractError::InvalidManifest(
                "scheduled trigger id cannot contain whitespace or control characters".into(),
            ));
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(ContractError::InvalidManifest(
                "scheduled trigger name cannot be empty".into(),
            ));
        }
        if self.topic.trim().is_empty() {
            if !self.id.is_empty() {
                self.topic = format!("{SCHEDULE_TOPIC_PREFIX}{}", self.id);
            }
        } else {
            self.topic = validate_schedule_topic(&self.topic)?;
        }
        self.payload_json = validate_schedule_payload(self.payload_json)?;
        self.schedule_expr = validate_schedule_expr(self.schedule_kind, &self.schedule_expr)?;
        self.timezone = validate_schedule_timezone(&self.timezone)?;
        Ok(self)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        let _ = self.clone().normalized()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_daily_weekdays_cron_and_wake_expressions() {
        assert_eq!(
            validate_schedule_expr(ScheduleKind::DailyTime, "9:5").unwrap(),
            "09:05"
        );
        assert_eq!(
            validate_schedule_expr(ScheduleKind::WeekdaysTime, "17:30").unwrap(),
            "17:30"
        );
        assert_eq!(
            validate_schedule_expr(ScheduleKind::OnWakeOnceDaily, "").unwrap(),
            "00:00"
        );
        assert_eq!(
            validate_schedule_expr(ScheduleKind::OnWakeOnceDaily, "08:00").unwrap(),
            "08:00"
        );
        assert_eq!(
            validate_schedule_expr(ScheduleKind::Cron, "0  9 * * MON-FRI").unwrap(),
            "0 9 * * MON-FRI"
        );
        assert_eq!(
            validate_schedule_expr(ScheduleKind::Cron, "*/5 9-18 1,15 JAN-DEC 1-5").unwrap(),
            "*/5 9-18 1,15 JAN-DEC 1-5"
        );

        // Reject 6-field sub-minute cron and invalid ranges
        assert!(validate_schedule_expr(ScheduleKind::Cron, "*/10 * * * * *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "*/0 * * * *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "60 * * * *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "0 24 * * *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "0 9 32 * *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "0 9 * 13 *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "0 9 * * 8").is_err());
        assert!(validate_schedule_expr(ScheduleKind::Cron, "5-1 * * * *").is_err());
        assert!(validate_schedule_expr(ScheduleKind::DailyTime, "25:00").is_err());
    }

    #[test]
    fn validates_timezone_topic_and_payload() {
        assert_eq!(validate_schedule_timezone("").unwrap(), "local");
        assert_eq!(validate_schedule_timezone("LOCAL").unwrap(), "local");
        assert_eq!(validate_schedule_timezone("utc").unwrap(), "UTC");
        assert_eq!(validate_schedule_timezone("+00:00").unwrap(), "UTC");
        assert_eq!(validate_schedule_timezone("+08:00").unwrap(), "+08:00");
        assert_eq!(validate_schedule_timezone("-0530").unwrap(), "-05:30");
        assert!(validate_schedule_timezone("Mars/Olympus").is_err());
        assert!(validate_schedule_timezone("+25:00").is_err());

        assert_eq!(
            validate_schedule_topic("schedule.morning").unwrap(),
            "schedule.morning"
        );
        assert!(validate_schedule_topic("hub.internal").is_err());
        assert!(validate_schedule_topic("schedule.*").is_err());
        assert!(validate_schedule_topic("bad topic").is_err());

        assert_eq!(validate_schedule_payload(Value::Null).unwrap(), json!({}));
        assert_eq!(
            validate_schedule_payload(json!({ "repo": "pulse-hub" })).unwrap(),
            json!({ "repo": "pulse-hub" })
        );
        assert!(validate_schedule_payload(json!([1, 2, 3])).is_err());
    }
}
