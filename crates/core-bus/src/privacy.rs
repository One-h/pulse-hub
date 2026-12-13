pub use hub_store::redact_sensitive_string;
use serde_json::{Map, Value};
use std::collections::HashSet;
use widget_pkg::is_secret_config_field;

const REDACTED_MARKER: &str = "[REDACTED]";

pub fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower.contains("secret")
        || lower.contains("token")
        || lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("passphrase")
        || lower.contains("authorization")
        || lower.contains("apikey")
        || lower.contains("api_key")
        || lower.contains("credential")
        || lower.contains("private_key")
        || lower.contains("privatekey")
        || lower.contains("access_key")
        || lower.contains("accesskey")
        || lower.contains("cookie")
}

pub fn collect_secret_field_names(schema: &Value) -> HashSet<String> {
    let mut out = HashSet::new();
    if let Some(props) = schema.get("properties").and_then(Value::as_object) {
        for key in props.keys() {
            if is_secret_config_field(schema, key) {
                out.insert(key.clone());
            }
        }
    }
    out
}

fn sanitize_value_inner(
    val: &Value,
    secret_fields: &HashSet<String>,
    secret_plaintexts: &[String],
    omit_secret_fields: bool,
) -> Value {
    match val {
        Value::Object(map) => {
            let mut clean = Map::with_capacity(map.len());
            for (k, v) in map {
                if secret_fields.contains(k) {
                    if !omit_secret_fields {
                        clean.insert(k.clone(), Value::String(REDACTED_MARKER.into()));
                    }
                    continue;
                }
                if is_sensitive_key(k) {
                    if !omit_secret_fields {
                        clean.insert(k.clone(), Value::String(REDACTED_MARKER.into()));
                    }
                    continue;
                }
                clean.insert(
                    k.clone(),
                    sanitize_value_inner(v, secret_fields, secret_plaintexts, omit_secret_fields),
                );
            }
            Value::Object(clean)
        }
        Value::Array(arr) => Value::Array(
            arr.iter()
                .map(|item| {
                    sanitize_value_inner(item, secret_fields, secret_plaintexts, omit_secret_fields)
                })
                .collect(),
        ),
        Value::String(s) => Value::String(redact_sensitive_string(s, secret_plaintexts)),
        other => other.clone(),
    }
}

/// Remove all `format: "secret"` fields and sensitive keys from effective widget config before
/// passing to `toContext(state, config)` or returning via `canvas_context`.
pub fn sanitize_non_secret_config(
    config_schema: &Value,
    effective: &Map<String, Value>,
    secret_plaintexts: &[String],
) -> Value {
    let secret_fields = collect_secret_field_names(config_schema);
    let obj = Value::Object(effective.clone());
    sanitize_value_inner(&obj, &secret_fields, secret_plaintexts, true)
}

/// Sanitize a widget state, custom `toContext` output, or bus event payload:
/// omits any `format: "secret"` config keys, redacts sensitive keys, and scrubs credential patterns
/// and resolved secret plaintexts. Does not truncate output length.
pub fn sanitize_context_value(
    config_schema: &Value,
    val: &Value,
    secret_plaintexts: &[String],
) -> Value {
    let secret_fields = collect_secret_field_names(config_schema);
    match val {
        Value::Object(map) => {
            let mut clean = Map::with_capacity(map.len());
            for (k, v) in map {
                if secret_fields.contains(k) {
                    continue;
                }
                if is_sensitive_key(k) {
                    clean.insert(k.clone(), Value::String(REDACTED_MARKER.into()));
                    continue;
                }
                clean.insert(
                    k.clone(),
                    sanitize_context_value(config_schema, v, secret_plaintexts),
                );
            }
            Value::Object(clean)
        }
        Value::Array(arr) => Value::Array(
            arr.iter()
                .map(|item| sanitize_context_value(config_schema, item, secret_plaintexts))
                .collect(),
        ),
        Value::String(s) => Value::String(redact_sensitive_string(s, secret_plaintexts)),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redacts_secret_fields_sensitive_keys_patterns_and_plaintexts() {
        let schema = json!({
            "type": "object",
            "properties": {
                "repoSlug": { "type": "string" },
                "apiToken": { "type": "string", "format": "secret" },
                "maxFiles": { "type": "integer", "default": 5 }
            }
        });
        let plaintexts = vec!["my-actual-vault-secret-999".to_string()];

        let mut cfg = Map::new();
        cfg.insert("repoSlug".into(), json!("One-h/pulse-hub"));
        cfg.insert("apiToken".into(), json!("gh_vault_key_name"));
        cfg.insert("customPassword".into(), json!("hunter2"));

        let clean_cfg = sanitize_non_secret_config(&schema, &cfg, &plaintexts);
        assert_eq!(clean_cfg["repoSlug"], "One-h/pulse-hub");
        assert!(clean_cfg.get("apiToken").is_none());
        assert!(clean_cfg.get("customPassword").is_none());

        let dirty_state = json!({
            "title": "Repo Status",
            "apiToken": "gh_vault_key_name",
            "authHeader": "Bearer ghp_1234567890abcdef",
            "rawSecret": "abc",
            "nested": {
                "echo": "Leaked my-actual-vault-secret-999 and sk-proj-1234567890",
                "normalTask": "task-12345678"
            }
        });
        let clean_state = sanitize_context_value(&schema, &dirty_state, &plaintexts);
        assert!(clean_state.get("apiToken").is_none());
        assert_eq!(clean_state["rawSecret"], "[REDACTED]");
        assert_eq!(clean_state["authHeader"], "Bearer [REDACTED]");
        assert_eq!(
            clean_state["nested"]["echo"],
            "Leaked [REDACTED] and [REDACTED]"
        );
        assert_eq!(clean_state["nested"]["normalTask"], "task-12345678");
        assert_eq!(
            redact_sensitive_string("main · ↑0 ↓0 状态正常", &plaintexts),
            "main · ↑0 ↓0 状态正常"
        );
        assert_eq!(
            redact_sensitive_string("状态 · Bearer 密钥_123 · ghp_1234567890abcdef", &plaintexts),
            "状态 · Bearer [REDACTED] · [REDACTED]"
        );
    }
}
