use hub_contracts::bus::BusEvent;
use hub_contracts::notifications::{
    parse_finite_number, parse_hhmm_minutes, ConditionMatchMode, ConditionOperator,
    NotificationCondition, NotificationRule, NotificationSettings,
};
use serde_json::{Map, Value};

/// Deterministic wildcard topic matching (`alerts.*`, `*.failed`, `*`, exact).
/// Internal `hub.*` lifecycle topics are excluded from catch-all wildcards unless explicitly targeted.
pub fn topic_matches(pattern: &str, topic: &str) -> bool {
    let p = pattern.trim();
    let t = topic.trim();
    if p.is_empty() || t.is_empty() {
        return false;
    }
    if hub_contracts::events::is_hub_notification_topic(t) {
        return false;
    }
    if hub_contracts::events::is_hub_topic(t) && !hub_contracts::events::is_hub_topic(p) {
        return false;
    }
    wildcard_match(p.as_bytes(), t.as_bytes())
}

fn wildcard_match(pattern: &[u8], text: &[u8]) -> bool {
    let mut pi = 0usize;
    let mut ti = 0usize;
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < text.len() {
        if pi < pattern.len() && pattern[pi] == text[ti] {
            pi += 1;
            ti += 1;
        } else if pi < pattern.len() && pattern[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }

    while pi < pattern.len() && pattern[pi] == b'*' {
        pi += 1;
    }
    pi == pattern.len()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PathSegment<'a> {
    Key(&'a str),
    Index(usize),
}

fn parse_json_path(raw: &str) -> Option<Vec<PathSegment<'_>>> {
    let mut s = raw.trim();
    if let Some(rest) = s.strip_prefix("$.") {
        s = rest;
    } else if let Some(rest) = s.strip_prefix('$') {
        s = rest.trim_start_matches('.');
    }
    if s.is_empty() {
        return None;
    }

    let mut segments = Vec::new();
    for dot_part in s.split('.') {
        if dot_part.is_empty() {
            return None;
        }
        let mut rem = dot_part;
        while !rem.is_empty() {
            if let Some(open) = rem.find('[') {
                let prefix = &rem[..open];
                if !prefix.is_empty() {
                    segments.push(PathSegment::Key(prefix));
                }
                let after_open = &rem[open + 1..];
                let close = after_open.find(']')?;
                let idx_str = after_open[..close].trim();
                let idx = idx_str.parse::<usize>().ok()?;
                segments.push(PathSegment::Index(idx));
                rem = &after_open[close + 1..];
            } else {
                segments.push(PathSegment::Key(rem));
                break;
            }
        }
    }

    if segments.is_empty() {
        None
    } else {
        Some(segments)
    }
}

/// Extract a nested field from a JSON payload using dot + `[index]` notation (e.g. `engines[0].waiting`).
pub fn extract_json_path<'a>(payload: &'a Value, path: &str) -> Option<&'a Value> {
    let segments = parse_json_path(path)?;
    let mut cur = payload;
    for seg in segments {
        match seg {
            PathSegment::Key(k) => match cur {
                Value::Object(map) => {
                    cur = map.get(k)?;
                }
                Value::Array(arr) => {
                    let idx = k.parse::<usize>().ok()?;
                    cur = arr.get(idx)?;
                }
                _ => return None,
            },
            PathSegment::Index(idx) => {
                cur = cur.as_array()?.get(idx)?;
            }
        }
    }
    Some(cur)
}

fn extract_event_value(event: &BusEvent, path: &str) -> Option<Value> {
    let clean = path.trim();
    match clean {
        "$topic" => Some(Value::String(event.topic.clone())),
        "$source" => Some(Value::String(event.source.clone())),
        "$ts" => Some(Value::Number(event.ts.into())),
        _ => extract_json_path(&event.payload, clean).cloned(),
    }
}

fn json_values_equal(a: &Value, b: &Value) -> bool {
    if let (Some(na), Some(nb)) = (a.as_f64(), b.as_f64()) {
        if na.is_finite() && nb.is_finite() {
            return (na - nb).abs() <= f64::EPSILON;
        }
    }
    a == b
}

pub fn evaluate_condition(event: &BusEvent, cond: &NotificationCondition) -> bool {
    let extracted = extract_event_value(event, &cond.path);
    match cond.op {
        ConditionOperator::Exists => {
            let exists = extracted.as_ref().is_some_and(|v| !v.is_null());
            if cond.value == Some(Value::Bool(false)) {
                !exists
            } else {
                exists
            }
        }
        ConditionOperator::Eq => match (extracted.as_ref(), cond.value.as_ref()) {
            (Some(actual), Some(expected)) => json_values_equal(actual, expected),
            _ => false,
        },
        ConditionOperator::Neq => match (extracted.as_ref(), cond.value.as_ref()) {
            (Some(actual), Some(expected)) => !json_values_equal(actual, expected),
            _ => false,
        },
        ConditionOperator::Gt
        | ConditionOperator::Gte
        | ConditionOperator::Lt
        | ConditionOperator::Lte => {
            let (Some(actual), Some(expected)) = (extracted.as_ref(), cond.value.as_ref()) else {
                return false;
            };
            let (Some(lhs), Some(rhs)) =
                (parse_finite_number(actual), parse_finite_number(expected))
            else {
                return false;
            };
            match cond.op {
                ConditionOperator::Gt => lhs > rhs,
                ConditionOperator::Gte => lhs >= rhs,
                ConditionOperator::Lt => lhs < rhs,
                ConditionOperator::Lte => lhs <= rhs,
                _ => false,
            }
        }
        ConditionOperator::Contains => match (extracted.as_ref(), cond.value.as_ref()) {
            (Some(Value::String(haystack)), Some(Value::String(needle))) => {
                haystack.contains(needle.as_str())
            }
            (Some(Value::Array(items)), Some(expected)) => {
                items.iter().any(|item| json_values_equal(item, expected))
            }
            _ => false,
        },
    }
}

pub fn evaluate_conditions(
    event: &BusEvent,
    match_mode: ConditionMatchMode,
    conditions: &[NotificationCondition],
) -> bool {
    if conditions.is_empty() {
        return true;
    }
    match match_mode {
        ConditionMatchMode::All => conditions.iter().all(|c| evaluate_condition(event, c)),
        ConditionMatchMode::Any => conditions.iter().any(|c| evaluate_condition(event, c)),
    }
}

fn format_template_value(val: &Value) -> String {
    match val {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

/// Interpolate `{{field}}` placeholders against `event.payload` (with `topic`/`source`/`ts` fallback).
pub fn interpolate_template(template: &str, event: &BusEvent) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let key = after_open[..end].trim();
        let resolved = extract_event_value(event, key).or_else(|| match key {
            "topic" => Some(Value::String(event.topic.clone())),
            "source" => Some(Value::String(event.source.clone())),
            "ts" => Some(Value::Number(event.ts.into())),
            "payload" | "$payload" => Some(redact_value(&event.payload)),
            _ => None,
        });
        if let Some(val) = resolved {
            out.push_str(&format_template_value(&val));
        }
        rest = &after_open[end + 2..];
    }
    out.push_str(rest);
    out
}

pub fn is_in_quiet_hours_for_minute(settings: &NotificationSettings, minute_of_day: u16) -> bool {
    let Some(qh) = &settings.quiet_hours else {
        return false;
    };
    if !qh.enabled {
        return false;
    }
    let Ok((_, start)) = parse_hhmm_minutes(&qh.start_hhmm) else {
        return false;
    };
    let Ok((_, end)) = parse_hhmm_minutes(&qh.end_hhmm) else {
        return false;
    };
    if start == end {
        return false;
    }
    if start < end {
        minute_of_day >= start && minute_of_day < end
    } else {
        minute_of_day >= start || minute_of_day < end
    }
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower.contains("secret")
        || lower.contains("token")
        || lower.contains("password")
        || lower.contains("authorization")
        || lower.contains("apikey")
        || lower.contains("api_key")
        || lower.contains("credential")
}

fn redact_value(val: &Value) -> Value {
    match val {
        Value::Object(map) => {
            let mut clean = Map::with_capacity(map.len());
            for (k, v) in map {
                if is_sensitive_key(k) {
                    clean.insert(k.clone(), Value::String("[REDACTED]".into()));
                } else {
                    clean.insert(k.clone(), redact_value(v));
                }
            }
            Value::Object(clean)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(redact_value).collect()),
        other => other.clone(),
    }
}

pub fn build_redacted_payload_preview(payload: &Value) -> Option<String> {
    let sanitized = redact_value(payload);
    let raw = serde_json::to_string(&sanitized).ok()?;
    const MAX_PREVIEW_CHARS: usize = 220;
    if raw.chars().count() <= MAX_PREVIEW_CHARS {
        Some(raw)
    } else {
        let truncated: String = raw.chars().take(MAX_PREVIEW_CHARS).collect();
        Some(format!("{truncated}…"))
    }
}

fn insert_nested_path(root: &mut Map<String, Value>, path: &str, value: Value) {
    let clean = path.trim().trim_start_matches("$.").trim_start_matches('$');
    let parts: Vec<&str> = clean
        .split('.')
        .filter(|s| !s.is_empty() && !s.contains('['))
        .collect();
    if parts.is_empty() {
        return;
    }
    let mut cur = root;
    for part in &parts[..parts.len() - 1] {
        let entry = cur
            .entry((*part).to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() {
            *entry = Value::Object(Map::new());
        }
        if let Some(obj) = entry.as_object_mut() {
            cur = obj;
        } else {
            return;
        }
    }
    if let Some(leaf) = parts.last() {
        cur.insert((*leaf).to_string(), value);
    }
}

pub fn build_synthetic_sample_event(rule: &NotificationRule, now_ms: i64) -> BusEvent {
    let mut map = Map::new();
    for cond in &rule.conditions {
        let sample_val = match cond.op {
            ConditionOperator::Eq => cond.value.clone().unwrap_or(Value::Bool(true)),
            ConditionOperator::Neq => Value::String("unexpected".into()),
            ConditionOperator::Gt => cond
                .value
                .as_ref()
                .and_then(parse_finite_number)
                .map(|n| serde_json::json!(n + 5.0))
                .unwrap_or_else(|| serde_json::json!(95)),
            ConditionOperator::Gte => cond.value.clone().unwrap_or_else(|| serde_json::json!(90)),
            ConditionOperator::Lt => cond
                .value
                .as_ref()
                .and_then(parse_finite_number)
                .map(|n| serde_json::json!(n - 5.0))
                .unwrap_or_else(|| serde_json::json!(5)),
            ConditionOperator::Lte => cond.value.clone().unwrap_or_else(|| serde_json::json!(10)),
            ConditionOperator::Contains => cond
                .value
                .as_ref()
                .and_then(Value::as_str)
                .map(|s| Value::String(format!("sample {s}")))
                .unwrap_or_else(|| Value::String("sample".into())),
            ConditionOperator::Exists => Value::Bool(true),
        };
        insert_nested_path(&mut map, &cond.path, sample_val);
    }
    if map.is_empty() {
        map.insert("status".into(), Value::String("triggered".into()));
    }

    let topic = if rule.topic.contains('*') {
        rule.topic.replace('*', "sample")
    } else {
        rule.topic.clone()
    };

    BusEvent {
        topic,
        payload: Value::Object(map),
        ts: now_ms,
        source: "ui:notification.test".into(),
    }
}
