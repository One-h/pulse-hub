use super::super::notifications::interpolate_template;
use crate::privacy::redact_sensitive_string;
use hub_contracts::bus::BusEvent;
use hub_contracts::notifications::NotificationRule;
use hub_contracts::webhooks::{
    WebhookDispatchRequest, WebhookPreset, AWAY_APPROVAL_TIMEOUT_TOPIC,
    AWAY_LONG_TASK_FINISHED_TOPIC,
};
use serde_json::{json, Value};
use url::Url;

const MAX_WEBHOOK_TITLE_CHARS: usize = 120;
const MAX_WEBHOOK_SUMMARY_CHARS: usize = 360;

pub(crate) fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let clean = raw.trim();
    if clean.chars().count() <= max_chars {
        return clean.to_string();
    }
    let prefix: String = clean.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}

pub(crate) fn format_duration_compact(secs: u64) -> String {
    if secs < 60 {
        return format!("{secs}s");
    }
    let mins = secs / 60;
    let rem_secs = secs % 60;
    if mins < 60 {
        return if rem_secs == 0 {
            format!("{mins}m")
        } else {
            format!("{mins}m {rem_secs}s")
        };
    }
    let hours = mins / 60;
    let rem_mins = mins % 60;
    if rem_mins == 0 {
        format!("{hours}h")
    } else {
        format!("{hours}h {rem_mins}m")
    }
}

fn compact_text_message(req: &WebhookDispatchRequest) -> String {
    let prefix = if req.is_test {
        "[Pulse Hub · Test]"
    } else {
        "[Pulse Hub]"
    };
    let mut lines = vec![format!("{prefix} {}", req.title.trim())];
    let summary = req.summary.trim();
    if !summary.is_empty() {
        lines.push(summary.to_string());
    }
    if let Some(dur) = req.duration_sec {
        lines.push(format!("Duration: {}", format_duration_compact(dur)));
    }
    lines.join("\n")
}

fn extract_telegram_chat_id(url_hint: &str) -> Option<String> {
    let parsed = Url::parse(url_hint).ok()?;
    parsed.query_pairs().find_map(|(k, v)| {
        if k == "chat_id" {
            let clean = v.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
        None
    })
}

/// Format a privacy-restrained outbound webhook payload matching the target preset.
pub fn format_webhook_payload(
    preset: WebhookPreset,
    req: &WebhookDispatchRequest,
    url_hint: &str,
) -> Value {
    let text = compact_text_message(req);
    match preset {
        WebhookPreset::GenericJson => {
            let mut obj = json!({
                "source": "pulse-hub",
                "eventType": req.event_type,
                "topic": req.topic,
                "title": req.title,
                "summary": req.summary,
                "isTest": req.is_test,
                "timestamp": req.requested_at,
            });
            if let Some(ref rule_name) = req.rule_name {
                obj["ruleName"] = json!(rule_name);
            }
            if let Some(dur) = req.duration_sec {
                obj["durationSec"] = json!(dur);
            }
            obj
        }
        WebhookPreset::Feishu => json!({
            "msg_type": "text",
            "content": {
                "text": text,
            },
        }),
        WebhookPreset::Slack => json!({
            "text": text,
        }),
        WebhookPreset::Wecom => json!({
            "msgtype": "text",
            "text": {
                "content": text,
            },
        }),
        WebhookPreset::Bark => {
            let mut body_parts = Vec::new();
            let summary = req.summary.trim();
            if !summary.is_empty() {
                body_parts.push(summary.to_string());
            }
            if let Some(dur) = req.duration_sec {
                body_parts.push(format!("Duration: {}", format_duration_compact(dur)));
            }
            let body = if body_parts.is_empty() {
                req.title.clone()
            } else {
                body_parts.join(" · ")
            };
            let title = if req.is_test {
                format!("[Test] {}", req.title)
            } else {
                req.title.clone()
            };
            json!({
                "title": title,
                "body": body,
                "group": "Pulse Hub",
            })
        }
        WebhookPreset::Telegram => {
            let mut obj = json!({
                "text": text,
                "disable_web_page_preview": true,
            });
            if let Some(chat_id) = extract_telegram_chat_id(url_hint) {
                obj["chat_id"] = json!(chat_id);
            }
            obj
        }
    }
}

fn read_short_str(payload: &Value, key: &str, max_chars: usize) -> Option<String> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(&redact_sensitive_string(s, &[]), max_chars))
}

fn read_duration_sec(payload: &Value, key: &str) -> Option<u64> {
    let val = payload.get(key)?;
    val.as_u64().or_else(|| {
        val.as_f64()
            .filter(|n| n.is_finite() && *n >= 0.0)
            .map(|n| n as u64)
    })
}

/// Build a privacy-minimal `(event_type, title, summary, duration_sec)` tuple for outbound delivery.
/// Never forwards raw code snippets, file bodies, tool outputs, or full JSON payloads by default.
pub fn build_webhook_dispatch_summary(
    rule: &NotificationRule,
    event: &BusEvent,
) -> (String, String, String, Option<u64>) {
    let topic = event.topic.as_str();
    if topic == AWAY_LONG_TASK_FINISHED_TOPIC {
        let session_title =
            read_short_str(&event.payload, "title", 48).unwrap_or_else(|| "Agent Task".into());
        let status = read_short_str(&event.payload, "status", 16)
            .unwrap_or_else(|| "done".into())
            .to_ascii_lowercase();
        let duration_sec = read_duration_sec(&event.payload, "durationSec");
        let dur_label = duration_sec
            .map(format_duration_compact)
            .unwrap_or_else(|| "unknown".into());
        let (title, summary) = if status == "error" {
            (
                format!("长任务执行失败 · {session_title}"),
                format!("会话耗时 {dur_label}，执行异常结束。"),
            )
        } else {
            (
                format!("长任务已完成 · {session_title}"),
                format!("会话耗时 {dur_label}，已进入完成状态。"),
            )
        };
        return (
            "long_task_finished".into(),
            truncate_chars(&title, MAX_WEBHOOK_TITLE_CHARS),
            truncate_chars(&summary, MAX_WEBHOOK_SUMMARY_CHARS),
            duration_sec,
        );
    }

    if topic == AWAY_APPROVAL_TIMEOUT_TOPIC {
        let card_title =
            read_short_str(&event.payload, "title", 48).unwrap_or_else(|| "Pending Request".into());
        let kind = read_short_str(&event.payload, "kind", 24).unwrap_or_else(|| "approval".into());
        let wait_sec = read_duration_sec(&event.payload, "waitSec");
        let wait_label = wait_sec
            .map(format_duration_compact)
            .unwrap_or_else(|| "timeout".into());
        let label = if kind == "hitl_ask" {
            "决策请求等待超时"
        } else {
            "权限审批等待超时"
        };
        let title = format!("{label} · {card_title}");
        let summary = format!("已持续等待 {wait_label} 未响应，请回工位处理。");
        return (
            "approval_timeout".into(),
            truncate_chars(&title, MAX_WEBHOOK_TITLE_CHARS),
            truncate_chars(&summary, MAX_WEBHOOK_SUMMARY_CHARS),
            wait_sec,
        );
    }

    let event_type =
        read_short_str(&event.payload, "eventType", 48).unwrap_or_else(|| topic.to_string());
    let os_action = rule.actions.os_notification.as_ref();
    let title = os_action
        .map(|os| interpolate_template(&os.title, event))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| rule.name.clone());
    let summary = os_action
        .map(|os| interpolate_template(&os.body, event))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("规则「{}」在主题 {} 上已触发。", rule.name, topic));
    let duration_sec = read_duration_sec(&event.payload, "durationSec")
        .or_else(|| read_duration_sec(&event.payload, "waitSec"));

    (
        event_type,
        truncate_chars(
            &redact_sensitive_string(&title, &[]),
            MAX_WEBHOOK_TITLE_CHARS,
        ),
        truncate_chars(
            &redact_sensitive_string(&summary, &[]),
            MAX_WEBHOOK_SUMMARY_CHARS,
        ),
        duration_sec,
    )
}
