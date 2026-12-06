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

fn is_token_boundary_before(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    !(prev.is_ascii_alphanumeric() || prev == b'_')
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
}

fn is_token_boundary_before_sk(bytes: &[u8], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = bytes[idx - 1];
    prev.is_ascii_whitespace()
        || matches!(
            prev,
            b':' | b'=' | b'"' | b'\'' | b'/' | b',' | b'(' | b'[' | b'{' | b'<'
        )
}

fn match_prefixed_token(input: &str, idx: usize) -> Option<usize> {
    let bytes = input.as_bytes();
    let rest_bytes = &bytes[idx..];

    const LOWER_PREFIXES: &[(&[u8], usize)] = &[
        (b"github_pat_", 6),
        (b"ghp_", 6),
        (b"gho_", 6),
        (b"ghu_", 6),
        (b"ghs_", 6),
        (b"ghr_", 6),
        (b"xoxb-", 6),
        (b"xoxp-", 6),
        (b"xoxa-", 6),
        (b"xoxr-", 6),
    ];

    for &(prefix, min_tail) in LOWER_PREFIXES {
        if rest_bytes.len() >= prefix.len() + min_tail
            && rest_bytes[..prefix.len()].eq_ignore_ascii_case(prefix)
            && is_token_boundary_before(bytes, idx)
        {
            let mut end = idx + prefix.len();
            while end < bytes.len() && is_token_char(bytes[end]) {
                end += 1;
            }
            if end - (idx + prefix.len()) >= min_tail {
                return Some(end);
            }
        }
    }

    if rest_bytes.len() >= 11
        && rest_bytes[..3].eq_ignore_ascii_case(b"sk-")
        && is_token_boundary_before_sk(bytes, idx)
    {
        let mut end = idx + 3;
        while end < bytes.len()
            && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'_' | b'-'))
        {
            end += 1;
        }
        if end - (idx + 3) >= 8 {
            return Some(end);
        }
    }

    if rest_bytes.starts_with(b"AKIA")
        && rest_bytes.len() >= 16
        && is_token_boundary_before(bytes, idx)
    {
        let mut end = idx + 4;
        while end < bytes.len() && (bytes[end].is_ascii_uppercase() || bytes[end].is_ascii_digit())
        {
            end += 1;
        }
        if end - (idx + 4) >= 12 {
            return Some(end);
        }
    }

    if rest_bytes.starts_with(b"AIza")
        && rest_bytes.len() >= 20
        && is_token_boundary_before(bytes, idx)
    {
        let mut end = idx + 4;
        while end < bytes.len()
            && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'_' | b'-'))
        {
            end += 1;
        }
        if end - (idx + 4) >= 16 {
            return Some(end);
        }
    }

    None
}

fn scrub_credential_patterns(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < input.len() {
        let rest = &input[i..];

        // Scrub PEM private keys
        if rest.starts_with("-----BEGIN ") && rest.contains("PRIVATE KEY-----") {
            if let Some(end_marker) = rest.find("PRIVATE KEY-----") {
                let tail = &rest[end_marker + "PRIVATE KEY-----".len()..];
                if let Some(second) = tail.find("PRIVATE KEY-----") {
                    out.push_str(REDACTED_MARKER);
                    i += end_marker + "PRIVATE KEY-----".len() + second + "PRIVATE KEY-----".len();
                    continue;
                }
            }
            out.push_str(REDACTED_MARKER);
            break;
        }

        // Scrub {{secret:...}} template markers
        if rest.starts_with("{{secret:") {
            if let Some(nested_end) = rest.find("}}}}") {
                if rest.starts_with("{{secret:{{config:") {
                    out.push_str(REDACTED_MARKER);
                    i += nested_end + 4;
                    continue;
                }
            }
            if let Some(end) = rest.find("}}") {
                out.push_str(REDACTED_MARKER);
                i += end + 2;
                continue;
            }
        }

        // Scrub Authorization Bearer tokens (keep placeholder docs like <local_token>)
        let bytes = input.as_bytes();
        let rest_bytes = &bytes[i..];
        if rest_bytes.len() > 7
            && rest_bytes[..7].eq_ignore_ascii_case(b"bearer ")
            && is_token_boundary_before(bytes, i)
        {
            let after_bearer = &bytes[i + 7..];
            let ws_len = after_bearer
                .iter()
                .take_while(|b| b.is_ascii_whitespace())
                .count();
            let tok_start = i + 7 + ws_len;
            let mut tok_end = tok_start;
            while tok_end < bytes.len()
                && !bytes[tok_end].is_ascii_whitespace()
                && !matches!(
                    bytes[tok_end],
                    b'"' | b'\'' | b',' | b';' | b')' | b']' | b'}'
                )
            {
                tok_end += 1;
            }
            if tok_end > tok_start
                && input.is_char_boundary(tok_start)
                && input.is_char_boundary(tok_end)
            {
                let tok = &input[tok_start..tok_end];
                if !(tok.starts_with('<') && tok.ends_with('>')) {
                    out.push_str(&input[i..tok_start]);
                    out.push_str(REDACTED_MARKER);
                    i = tok_end;
                    continue;
                }
            }
        }

        if let Some(end) = match_prefixed_token(input, i) {
            out.push_str(REDACTED_MARKER);
            i = end;
            continue;
        }

        let Some(ch) = rest.chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

pub fn redact_sensitive_string(input: &str, secret_plaintexts: &[String]) -> String {
    let mut scrubbed = input.to_string();
    for secret in secret_plaintexts {
        if secret.len() >= 4 && scrubbed.contains(secret.as_str()) {
            scrubbed = scrubbed.replace(secret.as_str(), REDACTED_MARKER);
        }
    }
    scrub_credential_patterns(&scrubbed)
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
/// passing to `toContext(state, config)` or returning via `canvas.context`.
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
