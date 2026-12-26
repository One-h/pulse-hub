mod format;

pub use format::{build_webhook_dispatch_summary, format_webhook_payload};

use crate::error::BusError;
use crate::privacy::redact_sensitive_string;
use crate::proxy::SecretResolver;
use format::truncate_chars;
use hub_contracts::validation::contains_control_chars;
use hub_contracts::webhooks::{
    validate_webhook_header_template, validate_webhook_secret_key, validate_webhook_url,
    validate_webhook_url_template, WebhookDeliveryEntry, WebhookDeliveryStatus,
    WebhookDispatchRequest, WebhookTarget, WebhookTestSendResult, DEFAULT_WEBHOOK_MAX_RETRIES,
    DEFAULT_WEBHOOK_TIMEOUT_MS, MAX_WEBHOOK_ERROR_PREVIEW_CHARS, MAX_WEBHOOK_RESPONSE_BODY_BYTES,
};
use hub_store::StateStore;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use reqwest::redirect::Policy;
use reqwest::{Client, Response};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::{debug, warn};
use uuid::Uuid;

const DEFAULT_RETRY_BACKOFF_MS: u64 = 400;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct WebhookDeliveryOutcome {
    pub status: WebhookDeliveryStatus,
    pub http_status: Option<u16>,
    pub attempts: u32,
    pub error_message: Option<String>,
    pub delivered_at: i64,
}

#[derive(Clone)]
pub struct WebhookDispatcher {
    store: StateStore,
    secrets: Arc<dyn SecretResolver>,
    client: Client,
    timeout: Duration,
    retry_backoff: Duration,
    max_retries: u32,
}

impl WebhookDispatcher {
    pub fn new(store: StateStore, secrets: Arc<dyn SecretResolver>) -> Result<Self, BusError> {
        let timeout = Duration::from_millis(DEFAULT_WEBHOOK_TIMEOUT_MS);
        let client = Client::builder()
            .timeout(timeout)
            .redirect(Policy::none())
            .build()?;
        Ok(Self {
            store,
            secrets,
            client,
            timeout,
            retry_backoff: Duration::from_millis(DEFAULT_RETRY_BACKOFF_MS),
            max_retries: DEFAULT_WEBHOOK_MAX_RETRIES,
        })
    }

    pub(crate) fn new_infallible(store: StateStore, secrets: Arc<dyn SecretResolver>) -> Self {
        let timeout = Duration::from_millis(DEFAULT_WEBHOOK_TIMEOUT_MS);
        let client = Client::builder()
            .timeout(timeout)
            .redirect(Policy::none())
            .build()
            .unwrap_or_default();
        Self {
            store,
            secrets,
            client,
            timeout,
            retry_backoff: Duration::from_millis(DEFAULT_RETRY_BACKOFF_MS),
            max_retries: DEFAULT_WEBHOOK_MAX_RETRIES,
        }
    }

    pub fn with_policy(
        mut self,
        timeout: Duration,
        retry_backoff: Duration,
        max_retries: u32,
    ) -> Result<Self, BusError> {
        let client = Client::builder()
            .timeout(timeout)
            .redirect(Policy::none())
            .build()?;
        self.client = client;
        self.timeout = timeout;
        self.retry_backoff = retry_backoff;
        self.max_retries = max_retries;
        Ok(self)
    }

    /// Deliver a single request to `target`, resolving `{{secret:key_name}}` templates strictly
    /// in Rust memory, re-validating the resolved URL, applying a bounded timeout and retry budget,
    /// truncating response bodies, and redacting all secrets from errors and logs.
    pub async fn deliver_to_target(
        &self,
        target: &WebhookTarget,
        req: &WebhookDispatchRequest,
    ) -> WebhookDeliveryOutcome {
        let fail_now =
            |msg: String, attempts: u32, http_status: Option<u16>| WebhookDeliveryOutcome {
                status: WebhookDeliveryStatus::Failed,
                http_status,
                attempts,
                error_message: Some(truncate_chars(&msg, MAX_WEBHOOK_ERROR_PREVIEW_CHARS)),
                delivered_at: now_ms(),
            };

        let normalized = match target.clone().normalized() {
            Ok(t) => t,
            Err(err) => return fail_now(err.to_string(), 0, None),
        };

        let mut resolved_secrets: Vec<String> = Vec::new();
        let resolved_url = match resolve_secret_placeholders(
            &normalized.url,
            &self.secrets,
            true,
            &mut resolved_secrets,
        ) {
            Ok(url) => url,
            Err(err) => {
                return fail_now(scrub_secrets(&err.to_string(), &resolved_secrets), 0, None);
            }
        };

        if let Err(err) = validate_webhook_url(&resolved_url) {
            return fail_now(scrub_secrets(&err.to_string(), &resolved_secrets), 0, None);
        }

        let mut header_map = HeaderMap::new();
        for (name, val_tmpl) in &normalized.headers {
            if let Err(err) = validate_webhook_header_template(name, val_tmpl) {
                return fail_now(scrub_secrets(&err.to_string(), &resolved_secrets), 0, None);
            }
            let resolved_val = match resolve_secret_placeholders(
                val_tmpl,
                &self.secrets,
                false,
                &mut resolved_secrets,
            ) {
                Ok(v) => v,
                Err(err) => {
                    return fail_now(scrub_secrets(&err.to_string(), &resolved_secrets), 0, None);
                }
            };
            let Ok(h_name) = HeaderName::from_bytes(name.as_bytes()) else {
                return fail_now(format!("invalid webhook header name '{name}'"), 0, None);
            };
            let Ok(h_val) = HeaderValue::from_str(&resolved_val) else {
                return fail_now(
                    format!("webhook header '{name}' contains invalid HTTP header bytes"),
                    0,
                    None,
                );
            };
            header_map.insert(h_name, h_val);
        }
        if !header_map.contains_key(CONTENT_TYPE) {
            header_map.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        }

        let payload = format_webhook_payload(normalized.preset, req, &resolved_url);
        let max_attempts = self.max_retries.saturating_add(1);
        let mut last_http_status = None;
        let mut last_error = None;
        let mut attempts_done = 0u32;

        for attempt in 1..=max_attempts {
            attempts_done = attempt;
            let send_fut = self
                .client
                .post(&resolved_url)
                .headers(header_map.clone())
                .timeout(self.timeout)
                .json(&payload)
                .send();

            match send_fut.await {
                Ok(resp) => {
                    let status_code = resp.status().as_u16();
                    last_http_status = Some(status_code);
                    if (200..300).contains(&status_code) {
                        // Drain only a bounded prefix so we never buffer oversized responses.
                        let _ = read_body_capped(resp, MAX_WEBHOOK_RESPONSE_BODY_BYTES).await;
                        return WebhookDeliveryOutcome {
                            status: WebhookDeliveryStatus::Delivered,
                            http_status: Some(status_code),
                            attempts: attempt,
                            error_message: None,
                            delivered_at: now_ms(),
                        };
                    }
                    let body_preview =
                        read_body_capped(resp, MAX_WEBHOOK_RESPONSE_BODY_BYTES).await;
                    let safe_body = scrub_secrets(&body_preview, &resolved_secrets);
                    let msg = if safe_body.trim().is_empty() {
                        format!("HTTP {status_code}")
                    } else {
                        format!(
                            "HTTP {status_code}: {}",
                            truncate_chars(&safe_body, MAX_WEBHOOK_ERROR_PREVIEW_CHARS)
                        )
                    };
                    last_error = Some(truncate_chars(&msg, MAX_WEBHOOK_ERROR_PREVIEW_CHARS));

                    let retryable = status_code == 429 || (500..600).contains(&status_code);
                    if !retryable || attempt >= max_attempts {
                        break;
                    }
                }
                Err(err) => {
                    let reason = if err.is_timeout() {
                        "request timed out".to_string()
                    } else if err.is_connect() {
                        "connection failed".to_string()
                    } else {
                        let safe_err = err.without_url().to_string();
                        scrub_secrets(&safe_err, &resolved_secrets)
                    };
                    last_error = Some(truncate_chars(&reason, MAX_WEBHOOK_ERROR_PREVIEW_CHARS));
                    if attempt >= max_attempts {
                        break;
                    }
                }
            }

            if !self.retry_backoff.is_zero() {
                tokio::time::sleep(self.retry_backoff).await;
            }
        }

        let final_error = last_error.unwrap_or_else(|| "delivery failed".to_string());
        warn!(
            target_id = %normalized.id,
            preset = normalized.preset.as_str(),
            http_status = ?last_http_status,
            attempts = attempts_done,
            error = %final_error,
            "outbound webhook delivery failed"
        );
        WebhookDeliveryOutcome {
            status: WebhookDeliveryStatus::Failed,
            http_status: last_http_status,
            attempts: attempts_done,
            error_message: Some(final_error),
            delivered_at: now_ms(),
        }
    }

    /// Execute a queued rule-triggered webhook dispatch and persist its redacted audit record.
    pub async fn execute_dispatch(
        &self,
        req: &WebhookDispatchRequest,
    ) -> Option<WebhookDeliveryEntry> {
        let target = match self.store.get_webhook_target(&req.target_id) {
            Ok(Some(t)) => t,
            Ok(None) => {
                debug!(target_id = %req.target_id, "skipping webhook dispatch for deleted target");
                return None;
            }
            Err(err) => {
                warn!(target_id = %req.target_id, error = %err, "failed to load webhook target");
                return None;
            }
        };

        if !req.is_test && !target.enabled {
            debug!(target_id = %target.id, "skipping webhook dispatch for disabled target");
            return None;
        }

        let outcome = self.deliver_to_target(&target, req).await;
        let entry = WebhookDeliveryEntry {
            id: req.delivery_id.clone(),
            target_id: target.id.clone(),
            target_name: target.name.clone(),
            preset: target.preset,
            rule_id: req.rule_id.clone(),
            rule_name: req.rule_name.clone(),
            topic: req.topic.clone(),
            event_type: req.event_type.clone(),
            title: req.title.clone(),
            summary: req.summary.clone(),
            duration_sec: req.duration_sec,
            status: outcome.status,
            http_status: outcome.http_status,
            attempts: outcome.attempts,
            error_message: outcome.error_message.clone(),
            is_test: req.is_test,
            delivered_at: outcome.delivered_at,
        };

        if let Err(err) = self.store.append_webhook_delivery(&entry) {
            warn!(target_id = %target.id, error = %err, "failed to append webhook delivery log");
        }
        if let Err(err) = self.store.update_webhook_target_delivery_status(
            &target.id,
            outcome.status,
            outcome.http_status,
            outcome.error_message.as_deref(),
            outcome.delivered_at,
        ) {
            warn!(target_id = %target.id, error = %err, "failed to update webhook target delivery status");
        }

        Some(entry)
    }

    /// Synchronously send a test ping to `target` (works even when `target.enabled` is false so
    /// users can verify configuration before enabling). Persists audit history when `target.id` is saved.
    pub async fn send_test(&self, target: &WebhookTarget) -> WebhookTestSendResult {
        let now = now_ms();
        let delivery_id = format!("whd-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let req = WebhookDispatchRequest {
            delivery_id: delivery_id.clone(),
            target_id: target.id.clone(),
            rule_id: None,
            rule_name: None,
            topic: "webhook.test".into(),
            event_type: "webhook_test".into(),
            title: "Pulse Hub Webhook 测试".into(),
            summary: "出站提醒通道连接正常，后续长任务完成、审批超时与告警将按规则送达。".into(),
            duration_sec: None,
            is_test: true,
            requested_at: now,
        };
        let outcome = self.deliver_to_target(target, &req).await;
        let saved_target = !target.id.trim().is_empty()
            && self
                .store
                .get_webhook_target(&target.id)
                .ok()
                .flatten()
                .is_some();
        if saved_target {
            let entry = WebhookDeliveryEntry {
                id: delivery_id,
                target_id: target.id.clone(),
                target_name: target.name.clone(),
                preset: target.preset,
                rule_id: None,
                rule_name: None,
                topic: req.topic,
                event_type: req.event_type,
                title: req.title,
                summary: req.summary,
                duration_sec: None,
                status: outcome.status,
                http_status: outcome.http_status,
                attempts: outcome.attempts,
                error_message: outcome.error_message.clone(),
                is_test: true,
                delivered_at: outcome.delivered_at,
            };
            let _ = self.store.append_webhook_delivery(&entry);
            let _ = self.store.update_webhook_target_delivery_status(
                &target.id,
                outcome.status,
                outcome.http_status,
                outcome.error_message.as_deref(),
                outcome.delivered_at,
            );
        }

        WebhookTestSendResult {
            target_id: target.id.clone(),
            target_name: target.name.clone(),
            delivered: outcome.status == WebhookDeliveryStatus::Delivered,
            http_status: outcome.http_status,
            attempts: outcome.attempts,
            error_message: outcome.error_message,
            delivered_at: outcome.delivered_at,
        }
    }
}

fn resolve_secret_placeholders(
    template: &str,
    secrets: &Arc<dyn SecretResolver>,
    is_url: bool,
    collected_plaintexts: &mut Vec<String>,
) -> Result<String, BusError> {
    if is_url {
        validate_webhook_url_template(template)?;
    }
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open_idx) = rest.find("{{") {
        out.push_str(&rest[..open_idx]);
        let after_open = &rest[open_idx + 2..];
        let Some(close_idx) = after_open.find("}}") else {
            return Err(BusError::InvalidConfig(
                "unclosed secret placeholder in webhook config".into(),
            ));
        };
        let inner = after_open[..close_idx].trim();
        let Some(key_name) = inner.strip_prefix("secret:") else {
            return Err(BusError::InvalidConfig(
                "webhook config only supports {{secret:key_name}} placeholders".into(),
            ));
        };
        let clean_key = key_name.trim();
        validate_webhook_secret_key(clean_key)?;
        let secret = secrets
            .get_secret(clean_key)?
            .ok_or_else(|| BusError::SecretNotFound(clean_key.to_string()))?;
        if contains_control_chars(&secret) || (is_url && secret.chars().any(char::is_whitespace)) {
            return Err(BusError::InvalidConfig(format!(
                "secret '{clean_key}' contains invalid characters for webhook request"
            )));
        }
        if !secret.is_empty() && !collected_plaintexts.contains(&secret) {
            collected_plaintexts.push(secret.clone());
        }
        out.push_str(&secret);
        rest = &after_open[close_idx + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

fn scrub_secrets(raw: &str, secrets: &[String]) -> String {
    let mut scrubbed = raw.to_string();
    for secret in secrets {
        if secret.len() >= 3 && scrubbed.contains(secret.as_str()) {
            scrubbed = scrubbed.replace(secret.as_str(), "[REDACTED]");
        }
    }
    redact_sensitive_string(&scrubbed, secrets)
}

async fn read_body_capped(mut resp: Response, max_bytes: usize) -> String {
    let mut buf = Vec::new();
    while let Ok(Some(chunk)) = resp.chunk().await {
        let remaining = max_bytes.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        if chunk.len() <= remaining {
            buf.extend_from_slice(&chunk);
        } else {
            buf.extend_from_slice(&chunk[..remaining]);
            break;
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}
