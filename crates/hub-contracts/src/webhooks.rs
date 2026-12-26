use crate::error::ContractError;
use crate::validation::{contains_control_chars, is_cloud_metadata_host};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::IpAddr;
use url::Url;

/// Maximum retained entries in the outbound webhook delivery audit table.
pub const MAX_WEBHOOK_DELIVERY_HISTORY: usize = 100;

/// Maximum number of custom headers allowed per outbound webhook target.
pub const MAX_WEBHOOK_HEADERS: usize = 20;

/// Default per-request HTTP timeout in milliseconds for outbound webhook deliveries.
pub const DEFAULT_WEBHOOK_TIMEOUT_MS: u64 = 5_000;

/// Default maximum retry attempts after an initial retryable webhook delivery failure.
pub const DEFAULT_WEBHOOK_MAX_RETRIES: u32 = 1;

/// Maximum response body bytes read from an outbound webhook endpoint before truncation.
pub const MAX_WEBHOOK_RESPONSE_BODY_BYTES: usize = 16 * 1024;

/// Maximum characters stored in a webhook error preview.
pub const MAX_WEBHOOK_ERROR_PREVIEW_CHARS: usize = 240;

/// Minimum configurable threshold (in seconds) for away-from-desk events.
pub const MIN_AWAY_THRESHOLD_SEC: u64 = 1;

/// Maximum configurable threshold (in seconds) for away-from-desk events (24 hours).
pub const MAX_AWAY_THRESHOLD_SEC: u64 = 86_400;

/// Default ACP turn duration threshold (in seconds) before emitting a long-task completion event.
pub const DEFAULT_LONG_TASK_THRESHOLD_SEC: u64 = 60;

/// Default wait threshold (in seconds) before emitting an approval/HITL wait-timeout event.
pub const DEFAULT_APPROVAL_TIMEOUT_THRESHOLD_SEC: u64 = 180;

/// Event Bus topic emitted when a long-running ACP turn finishes or errors past the threshold.
pub const AWAY_LONG_TASK_FINISHED_TOPIC: &str = "away.task.finished";

/// Event Bus topic emitted once when an ACP permission request or HITL `ui_ask` waits past the threshold.
pub const AWAY_APPROVAL_TIMEOUT_TOPIC: &str = "away.approval.timeout";

/// Stable rule ID for the optional built-in long-task away-from-desk reminder rule.
pub const DEFAULT_AWAY_LONG_TASK_RULE_ID: &str = "builtin-away-long-task";

/// Stable rule ID for the optional built-in approval-timeout away-from-desk reminder rule.
pub const DEFAULT_AWAY_APPROVAL_TIMEOUT_RULE_ID: &str = "builtin-away-approval-timeout";

fn default_true() -> bool {
    true
}

/// Built-in lightweight outbound webhook payload format presets.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WebhookPreset {
    #[default]
    GenericJson,
    Feishu,
    Slack,
    Wecom,
    Bark,
    Telegram,
}

impl WebhookPreset {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::GenericJson => "generic_json",
            Self::Feishu => "feishu",
            Self::Slack => "slack",
            Self::Wecom => "wecom",
            Self::Bark => "bark",
            Self::Telegram => "telegram",
        }
    }
}

/// Delivery lifecycle state recorded in `webhook_deliveries` and `webhook_targets`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WebhookDeliveryStatus {
    Pending,
    Delivered,
    Failed,
}

impl WebhookDeliveryStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Delivered => "delivered",
            Self::Failed => "failed",
        }
    }
}

/// Configured outbound webhook destination. Sensitive tokens inside `url` or `headers`
/// must use `{{secret:key_name}}` placeholders referencing the AES-256-GCM Secret Vault.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebhookTarget {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub preset: WebhookPreset,
    pub url: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_delivery_status: Option<WebhookDeliveryStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_delivery_http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_delivery_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_delivery_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// Redacted audit record for a single outbound webhook delivery attempt.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebhookDeliveryEntry {
    pub id: String,
    pub target_id: String,
    pub target_name: String,
    pub preset: WebhookPreset,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_name: Option<String>,
    pub topic: String,
    pub event_type: String,
    pub title: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<u64>,
    pub status: WebhookDeliveryStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    pub attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(default)]
    pub is_test: bool,
    pub delivered_at: i64,
}

/// Synchronous summary returned by the "Send Test Message" command.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebhookTestSendResult {
    pub target_id: String,
    pub target_name: String,
    pub delivered: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    pub attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    pub delivered_at: i64,
}

/// Privacy-restrained outbound webhook dispatch message produced by the notification rule engine.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebhookDispatchRequest {
    pub delivery_id: String,
    pub target_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_name: Option<String>,
    pub topic: String,
    pub event_type: String,
    pub title: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<u64>,
    #[serde(default)]
    pub is_test: bool,
    pub requested_at: i64,
}

/// Returns `true` if `host` is an explicit local loopback host (`127.0.0.1`, `localhost`, or `::1`).
pub fn is_loopback_host(host: &str) -> bool {
    let trimmed = host
        .trim()
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();
    if trimmed == "localhost" {
        return true;
    }
    match trimmed.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.octets() == [127, 0, 0, 1],
        Ok(IpAddr::V6(v6)) => v6.is_loopback(),
        Err(_) => false,
    }
}

/// Returns `true` if `name` is a syntactically valid HTTP header token name.
pub fn is_valid_webhook_header_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return false;
    }
    trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'!' | b'#'
                    | b'$'
                    | b'%'
                    | b'&'
                    | b'\''
                    | b'*'
                    | b'+'
                    | b'-'
                    | b'.'
                    | b'^'
                    | b'_'
                    | b'`'
                    | b'|'
                    | b'~'
            )
    })
}

/// Returns `true` if setting `name` as a custom outbound webhook header is forbidden.
pub fn is_forbidden_webhook_header_name(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "host" | "content-length" | "transfer-encoding" | "connection" | "keep-alive" | "upgrade"
    )
}

/// Validate a Vault secret key referenced inside `{{secret:<key>}}`.
pub fn validate_webhook_secret_key(key: &str) -> Result<(), ContractError> {
    let clean = key.trim();
    if clean.is_empty() {
        return Err(ContractError::InvalidManifest(
            "webhook secret placeholder '{{secret:...}}' requires a non-empty key name".into(),
        ));
    }
    if clean.chars().count() > 128
        || contains_control_chars(clean)
        || clean.chars().any(char::is_whitespace)
        || clean.contains('{')
        || clean.contains('}')
    {
        return Err(ContractError::InvalidManifest(
            "webhook secret placeholder contains invalid characters".into(),
        ));
    }
    Ok(())
}

fn is_blocked_metadata_or_link_local(host: &str) -> bool {
    if is_cloud_metadata_host(host) {
        return true;
    }
    let clean = host
        .trim()
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();
    if clean == "metadata.google.internal" {
        return true;
    }
    if let Ok(ip) = clean.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => return v4.is_link_local(),
            IpAddr::V6(v6) => {
                if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                    if mapped_v4.is_link_local() || is_cloud_metadata_host(&mapped_v4.to_string()) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Validate a fully resolved outbound webhook URL without echoing the raw URL in errors
/// (so resolved secret tokens can never leak into error messages or logs).
pub fn validate_webhook_url(raw_url: &str) -> Result<(), ContractError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err(ContractError::InvalidManifest(
            "webhook URL cannot be empty".into(),
        ));
    }
    if contains_control_chars(trimmed) || trimmed.chars().any(char::is_whitespace) {
        return Err(ContractError::InvalidManifest(
            "webhook URL cannot contain whitespace or control characters".into(),
        ));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|_| ContractError::InvalidManifest("webhook URL is not a valid URL".into()))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ContractError::InvalidManifest(
            "webhook URL cannot embed username or password credentials".into(),
        ));
    }
    let Some(host) = parsed.host_str().filter(|h| !h.is_empty()) else {
        return Err(ContractError::InvalidManifest(
            "webhook URL must specify a host".into(),
        ));
    };
    if is_blocked_metadata_or_link_local(host) {
        return Err(ContractError::InvalidManifest(
            "webhook URL host is blocked for security (cloud metadata/link-local)".into(),
        ));
    }
    match parsed.scheme() {
        "https" => Ok(()),
        "http" if is_loopback_host(host) => Ok(()),
        "http" => Err(ContractError::InvalidManifest(
            "webhook URL must use https:// (plain http:// is allowed only for localhost or 127.0.0.1)"
                .into(),
        )),
        _ => Err(ContractError::InvalidManifest(
            "webhook URL scheme must be https:// (or http://127.0.0.1 / http://localhost)".into(),
        )),
    }
}

fn validate_secret_only_template(raw: &str, context: &str) -> Result<String, ContractError> {
    let mut sanitized = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(open_idx) = rest.find("{{") {
        let before = &rest[..open_idx];
        if before.contains("}}") {
            return Err(ContractError::InvalidManifest(format!(
                "{context} contains unmatched '}}}}'"
            )));
        }
        if before.contains('{') || before.contains('}') {
            return Err(ContractError::InvalidManifest(format!(
                "{context} contains stray brace; use '{{{{secret:key_name}}}}'"
            )));
        }
        sanitized.push_str(before);
        let after_open = &rest[open_idx + 2..];
        let Some(close_idx) = after_open.find("}}") else {
            return Err(ContractError::InvalidManifest(format!(
                "{context} contains unclosed '{{{{'"
            )));
        };
        let inner = after_open[..close_idx].trim();
        let Some(secret_key) = inner.strip_prefix("secret:") else {
            return Err(ContractError::InvalidManifest(format!(
                "{context} only supports '{{{{secret:key_name}}}}' placeholders"
            )));
        };
        validate_webhook_secret_key(secret_key)?;
        sanitized.push_str("secret_placeholder");
        rest = &after_open[close_idx + 2..];
    }
    if rest.contains("}}") {
        return Err(ContractError::InvalidManifest(format!(
            "{context} contains unmatched '}}}}'"
        )));
    }
    if rest.contains('{') || rest.contains('}') {
        return Err(ContractError::InvalidManifest(format!(
            "{context} contains stray brace; use '{{{{secret:key_name}}}}'"
        )));
    }
    sanitized.push_str(rest);
    Ok(sanitized)
}

/// Validate a stored webhook URL template that may reference `{{secret:key_name}}` in path/query/fragment.
/// Placeholders are forbidden in the scheme or host authority portion.
pub fn validate_webhook_url_template(raw_url: &str) -> Result<(), ContractError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err(ContractError::InvalidManifest(
            "webhook URL cannot be empty".into(),
        ));
    }
    if contains_control_chars(trimmed) || trimmed.chars().any(char::is_whitespace) {
        return Err(ContractError::InvalidManifest(
            "webhook URL cannot contain whitespace or control characters".into(),
        ));
    }
    let Some((scheme, after_scheme)) = trimmed.split_once("://") else {
        return Err(ContractError::InvalidManifest(
            "webhook URL must start with https:// (or http://127.0.0.1 / http://localhost)".into(),
        ));
    };
    if scheme.contains('{') || scheme.contains('}') {
        return Err(ContractError::InvalidManifest(
            "webhook URL scheme cannot contain placeholders".into(),
        ));
    }
    let authority_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..authority_end];
    let rest = &after_scheme[authority_end..];
    if authority.contains('{') || authority.contains('}') {
        return Err(ContractError::InvalidManifest(
            "webhook URL host cannot contain secret placeholders".into(),
        ));
    }
    let sanitized_rest = validate_secret_only_template(rest, "webhook URL")?;
    let sanitized_url = format!("{scheme}://{authority}{sanitized_rest}");
    validate_webhook_url(&sanitized_url)
}

/// Validate a custom outbound webhook header name and value template (`{{secret:key_name}}` allowed).
pub fn validate_webhook_header_template(name: &str, raw_value: &str) -> Result<(), ContractError> {
    let clean_name = name.trim();
    if !is_valid_webhook_header_name(clean_name) {
        return Err(ContractError::InvalidManifest(format!(
            "invalid webhook header name '{clean_name}'"
        )));
    }
    if is_forbidden_webhook_header_name(clean_name) {
        return Err(ContractError::InvalidManifest(format!(
            "webhook header '{clean_name}' cannot be overridden"
        )));
    }
    if contains_control_chars(raw_value) {
        return Err(ContractError::InvalidManifest(format!(
            "webhook header '{clean_name}' value cannot contain control characters"
        )));
    }
    let _ = validate_secret_only_template(raw_value, &format!("webhook header '{clean_name}'"))?;
    Ok(())
}

/// Validate an away-from-desk duration threshold in seconds.
pub fn validate_away_threshold_sec(secs: u64, label: &str) -> Result<u64, ContractError> {
    if !(MIN_AWAY_THRESHOLD_SEC..=MAX_AWAY_THRESHOLD_SEC).contains(&secs) {
        return Err(ContractError::InvalidManifest(format!(
            "{label} must be between {MIN_AWAY_THRESHOLD_SEC} and {MAX_AWAY_THRESHOLD_SEC} seconds"
        )));
    }
    Ok(secs)
}

impl WebhookTarget {
    pub fn normalized(mut self) -> Result<Self, ContractError> {
        self.id = self.id.trim().to_string();
        if contains_control_chars(&self.id) || self.id.chars().any(char::is_whitespace) {
            return Err(ContractError::InvalidManifest(
                "webhook target id cannot contain whitespace or control characters".into(),
            ));
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err(ContractError::InvalidManifest(
                "webhook target name cannot be empty".into(),
            ));
        }
        if self.name.chars().count() > 80 {
            return Err(ContractError::InvalidManifest(
                "webhook target name cannot exceed 80 characters".into(),
            ));
        }
        self.url = self.url.trim().to_string();
        validate_webhook_url_template(&self.url)?;

        if self.headers.len() > MAX_WEBHOOK_HEADERS {
            return Err(ContractError::InvalidManifest(format!(
                "webhook target cannot define more than {MAX_WEBHOOK_HEADERS} custom headers"
            )));
        }
        let mut normalized_headers = BTreeMap::new();
        for (raw_name, raw_val) in self.headers {
            let name = raw_name.trim().to_string();
            let val = raw_val.trim().to_string();
            if name.is_empty() && val.is_empty() {
                continue;
            }
            validate_webhook_header_template(&name, &val)?;
            normalized_headers.insert(name, val);
        }
        self.headers = normalized_headers;
        Ok(self)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        let _ = self.clone().normalized()?;
        Ok(())
    }
}
