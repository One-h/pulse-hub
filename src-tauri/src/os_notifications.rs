use core_bus::{is_in_quiet_hours_for_minute, redact_sensitive_string};
use hub_contracts::acp::AcpSessionStatus;
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::hitl::{HitlAskCard, HitlPresentCard, HitlPresentStatus, HitlUrgency};
use hub_contracts::notifications::NotificationSettings;
use serde_json::Value;
use std::collections::HashMap;

/// Minimum interval (ms) between non-escalating `ui_present` OS notifications for the same `cardId`.
pub const HITL_PRESENT_THROTTLE_MS: i64 = 15_000;
/// Deduplication window (ms) for identical `ui_present` content on the same `cardId`.
pub const HITL_PRESENT_IDENTICAL_DEDUP_MS: i64 = 60_000;
/// Deduplication window (ms) for `ui_ask` by `requestId`.
pub const HITL_ASK_DEDUP_MS: i64 = 600_000;
/// Deduplication window (ms) for ACP `permissionRequired` by `(sessionId, requestId)`.
pub const ACP_PERMISSION_DEDUP_MS: i64 = 600_000;
/// Cooldown (ms) per ACP session for completion / error OS notifications.
pub const ACP_COMPLETE_COOLDOWN_MS: i64 = 10_000;

const MAX_TRACKED_ENTRIES: usize = 512;
const MAX_TITLE_CHARS: usize = 96;
const MAX_BODY_CHARS: usize = 160;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OsNotificationCategory {
    HitlAsk,
    HitlPresent,
    AcpPermission,
    AcpComplete,
    AcpError,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OsNotificationPayload {
    pub title: String,
    pub body: String,
    pub category: OsNotificationCategory,
    pub dedup_key: String,
}

#[derive(Debug, Clone, Copy)]
pub struct OsNotificationEvalContext<'a> {
    pub settings: &'a NotificationSettings,
    pub locale: ResolvedLocale,
    pub now_ms: i64,
    pub local_minute_of_day: u16,
    pub window_hidden: bool,
    pub window_focused: bool,
}

#[derive(Debug, Clone)]
struct PresentCardHistory {
    last_sent_ms: i64,
    last_fingerprint: String,
    last_status: HitlPresentStatus,
}

#[derive(Debug, Default)]
pub struct OsNotificationPolicyState {
    last_sent_by_key: HashMap<String, i64>,
    present_by_card_id: HashMap<String, PresentCardHistory>,
    acp_prev_status: HashMap<String, AcpSessionStatus>,
}

fn is_globally_suppressed(ctx: &OsNotificationEvalContext<'_>) -> bool {
    ctx.settings.notifications_muted
        || is_in_quiet_hours_for_minute(ctx.settings, ctx.local_minute_of_day)
}

fn is_window_inactive(ctx: &OsNotificationEvalContext<'_>) -> bool {
    ctx.window_hidden || !ctx.window_focused
}

fn truncate_clean(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let sanitized = redact_sensitive_string(&collapsed, &[]);
    if sanitized.chars().count() <= max_chars {
        return sanitized;
    }
    let prefix: String = sanitized
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    format!("{prefix}…")
}

fn extract_block_text(block: &Value) -> Option<String> {
    let obj = block.as_object()?;
    for key in [
        "text",
        "content",
        "message",
        "body",
        "description",
        "title",
        "label",
    ] {
        if let Some(s) = obj.get(key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    if let Some(items) = obj.get("items").and_then(Value::as_array) {
        let mut parts = Vec::new();
        for item in items.iter().take(2) {
            if let Some(obj_item) = item.as_object() {
                let label = obj_item
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let value = obj_item
                    .get("value")
                    .and_then(|v| match v {
                        Value::String(s) => Some(s.trim().to_string()),
                        Value::Number(n) => Some(n.to_string()),
                        Value::Bool(b) => Some(b.to_string()),
                        _ => None,
                    })
                    .unwrap_or_default();
                if !label.is_empty() && !value.is_empty() {
                    parts.push(format!("{label}: {value}"));
                } else if !label.is_empty() {
                    parts.push(label.to_string());
                } else if !value.is_empty() {
                    parts.push(value);
                }
            }
        }
        if !parts.is_empty() {
            return Some(parts.join(" · "));
        }
    }
    None
}

/// Extract a concise, redacted single-line summary from a SchemaCard Rich Block payload.
pub fn summarize_hitl_body(body: &Value) -> Option<String> {
    let obj = body.as_object()?;
    if let Some(subtitle) = obj.get("subtitle").and_then(Value::as_str) {
        let trimmed = subtitle.trim();
        if !trimmed.is_empty() {
            return Some(truncate_clean(trimmed, MAX_BODY_CHARS));
        }
    }
    if let Some(blocks) = obj.get("blocks").and_then(Value::as_array) {
        for block in blocks {
            if let Some(text) = extract_block_text(block) {
                return Some(truncate_clean(&text, MAX_BODY_CHARS));
            }
        }
    }
    if let Some(footer) = obj.get("footer").and_then(Value::as_str) {
        let trimmed = footer.trim();
        if !trimmed.is_empty() {
            return Some(truncate_clean(trimmed, MAX_BODY_CHARS));
        }
    }
    None
}

pub fn default_test_notification_copy(locale: ResolvedLocale) -> (&'static str, &'static str) {
    if locale.is_zh() {
        (
            "Pulse Hub 测试通知",
            "系统桌面通知已就绪，应用在后台或收起时将及时提醒你。",
        )
    } else {
        (
            "Pulse Hub Test Notification",
            "Desktop notifications are working. You'll be alerted when Pulse Hub is hidden or unfocused.",
        )
    }
}

impl OsNotificationPolicyState {
    fn prune_if_needed(&mut self, now_ms: i64) {
        if self.last_sent_by_key.len() > MAX_TRACKED_ENTRIES {
            let cutoff = now_ms.saturating_sub(HITL_ASK_DEDUP_MS);
            self.last_sent_by_key.retain(|_, ts| *ts >= cutoff);
        }
        if self.present_by_card_id.len() > MAX_TRACKED_ENTRIES {
            let cutoff = now_ms.saturating_sub(HITL_PRESENT_IDENTICAL_DEDUP_MS * 2);
            self.present_by_card_id
                .retain(|_, hist| hist.last_sent_ms >= cutoff);
        }
    }

    fn is_within_cooldown(&self, key: &str, now_ms: i64, cooldown_ms: i64) -> bool {
        self.last_sent_by_key
            .get(key)
            .is_some_and(|prev| now_ms.saturating_sub(*prev) < cooldown_ms)
    }

    /// Evaluate whether a newly created `ui_ask` HITL card should dispatch a native OS notification.
    pub fn evaluate_hitl_ask(
        &mut self,
        card: &HitlAskCard,
        ctx: &OsNotificationEvalContext<'_>,
    ) -> Option<OsNotificationPayload> {
        if is_globally_suppressed(ctx) || !ctx.settings.os_notify_on_hitl_ask {
            return None;
        }
        if card.urgency == HitlUrgency::Silent {
            return None;
        }

        let dedup_key = format!("hitl:ask:{}", card.request_id);
        if self.is_within_cooldown(&dedup_key, ctx.now_ms, HITL_ASK_DEDUP_MS) {
            return None;
        }

        self.prune_if_needed(ctx.now_ms);
        self.last_sent_by_key.insert(dedup_key.clone(), ctx.now_ms);

        let agent = card.source_agent.trim();
        let title_raw = if agent.is_empty() {
            card.title.trim().to_string()
        } else {
            format!("[{agent}] {}", card.title.trim())
        };
        let title = truncate_clean(&title_raw, MAX_TITLE_CHARS);
        let fallback_body = if ctx.locale.is_zh() {
            "收到新的决策请求，请打开收件箱确认。"
        } else {
            "A new decision request is waiting in your inbox."
        };
        let body = summarize_hitl_body(&card.body).unwrap_or_else(|| fallback_body.to_string());

        Some(OsNotificationPayload {
            title,
            body,
            category: OsNotificationCategory::HitlAsk,
            dedup_key,
        })
    }

    /// Evaluate whether an upserted `ui_present` HITL card should dispatch a native OS notification.
    /// Fires only when `urgency == attention` OR (`status == error` && `urgency != silent`),
    /// with per-`cardId` deduplication and progress-update throttling.
    pub fn evaluate_hitl_present(
        &mut self,
        card: &HitlPresentCard,
        ctx: &OsNotificationEvalContext<'_>,
    ) -> Option<OsNotificationPayload> {
        if is_globally_suppressed(ctx) || !ctx.settings.os_notify_on_hitl_ask {
            return None;
        }
        if card.urgency == HitlUrgency::Silent {
            return None;
        }
        let qualifies =
            card.urgency == HitlUrgency::Attention || card.status == HitlPresentStatus::Error;
        if !qualifies {
            return None;
        }

        let body_summary = summarize_hitl_body(&card.body).unwrap_or_else(|| {
            match (ctx.locale.is_zh(), card.status) {
                (true, HitlPresentStatus::Error) => "任务状态异常，请打开收件箱查看详情。".into(),
                (false, HitlPresentStatus::Error) => {
                    "An item reported an error. Open your inbox for details.".into()
                }
                (true, _) => "收到一条需要关注的状态卡片，请查看收件箱。".into(),
                (false, _) => "An attention card is waiting in your inbox.".into(),
            }
        });

        let fingerprint = format!(
            "{:?}|{:?}|{}|{}",
            card.status,
            card.urgency,
            card.title.trim(),
            body_summary
        );

        if let Some(prev) = self.present_by_card_id.get(&card.card_id) {
            let elapsed = ctx.now_ms.saturating_sub(prev.last_sent_ms);
            let escalated_to_error = card.status == HitlPresentStatus::Error
                && prev.last_status != HitlPresentStatus::Error;
            if !escalated_to_error {
                if prev.last_fingerprint == fingerprint && elapsed < HITL_PRESENT_IDENTICAL_DEDUP_MS
                {
                    return None;
                }
                if elapsed < HITL_PRESENT_THROTTLE_MS {
                    return None;
                }
            }
        }

        self.prune_if_needed(ctx.now_ms);
        self.present_by_card_id.insert(
            card.card_id.clone(),
            PresentCardHistory {
                last_sent_ms: ctx.now_ms,
                last_fingerprint: fingerprint,
                last_status: card.status,
            },
        );

        let agent = card.source_agent.trim();
        let error_prefix = if card.status == HitlPresentStatus::Error {
            if ctx.locale.is_zh() {
                "异常 · "
            } else {
                "Error · "
            }
        } else {
            ""
        };
        let title_raw = if agent.is_empty() {
            format!("{error_prefix}{}", card.title.trim())
        } else {
            format!("{error_prefix}[{agent}] {}", card.title.trim())
        };
        let title = truncate_clean(&title_raw, MAX_TITLE_CHARS);

        Some(OsNotificationPayload {
            title,
            body: body_summary,
            category: OsNotificationCategory::HitlPresent,
            dedup_key: format!("hitl:present:{}", card.card_id),
        })
    }

    /// Evaluate whether an ACP `permissionRequired` event should dispatch a native OS notification.
    pub fn evaluate_acp_permission(
        &mut self,
        session_id: &str,
        session_title: &str,
        request_id: &str,
        action_title: &str,
        tool_kind: Option<&str>,
        ctx: &OsNotificationEvalContext<'_>,
    ) -> Option<OsNotificationPayload> {
        if is_globally_suppressed(ctx) || !ctx.settings.os_notify_on_acp_permission {
            return None;
        }

        let dedup_key = format!("acp:perm:{session_id}:{request_id}");
        if self.is_within_cooldown(&dedup_key, ctx.now_ms, ACP_PERMISSION_DEDUP_MS) {
            return None;
        }

        self.prune_if_needed(ctx.now_ms);
        self.last_sent_by_key.insert(dedup_key.clone(), ctx.now_ms);

        let card_label = {
            let trimmed = session_title.trim();
            if trimmed.is_empty() {
                session_id
            } else {
                trimmed
            }
        };
        let op_label = {
            let trimmed = action_title.trim();
            if !trimmed.is_empty() {
                trimmed.to_string()
            } else if let Some(kind) = tool_kind.map(str::trim).filter(|s| !s.is_empty()) {
                kind.to_string()
            } else if ctx.locale.is_zh() {
                "工具调用".to_string()
            } else {
                "Tool call".to_string()
            }
        };

        let (title_raw, body_raw) = if ctx.locale.is_zh() {
            (
                format!("权限审批 · {card_label}"),
                format!("待审批操作：{op_label}"),
            )
        } else {
            (
                format!("Permission Required · {card_label}"),
                format!("Action awaiting approval: {op_label}"),
            )
        };

        Some(OsNotificationPayload {
            title: truncate_clean(&title_raw, MAX_TITLE_CHARS),
            body: truncate_clean(&body_raw, MAX_BODY_CHARS),
            category: OsNotificationCategory::AcpPermission,
            dedup_key,
        })
    }

    /// Evaluate whether an ACP session status change into `Done` or `Error` should dispatch
    /// a native OS notification. Always records the latest session status first so future
    /// transitions remain accurate even when suppressed.
    pub fn evaluate_acp_status_change(
        &mut self,
        session_id: &str,
        session_title: &str,
        next_status: AcpSessionStatus,
        error_message: Option<&str>,
        ctx: &OsNotificationEvalContext<'_>,
    ) -> Option<OsNotificationPayload> {
        let prev_status = self
            .acp_prev_status
            .insert(session_id.to_string(), next_status);

        if is_globally_suppressed(ctx) || !ctx.settings.os_notify_on_acp_complete {
            return None;
        }

        let category = match next_status {
            AcpSessionStatus::Done => {
                if !matches!(
                    prev_status,
                    Some(AcpSessionStatus::Running | AcpSessionStatus::Waiting)
                ) {
                    return None;
                }
                OsNotificationCategory::AcpComplete
            }
            AcpSessionStatus::Error => {
                if prev_status == Some(AcpSessionStatus::Error) {
                    return None;
                }
                OsNotificationCategory::AcpError
            }
            _ => return None,
        };

        if ctx.settings.os_notify_only_when_unfocused && !is_window_inactive(ctx) {
            return None;
        }

        let kind_key = match category {
            OsNotificationCategory::AcpError => "error",
            _ => "done",
        };
        let dedup_key = format!("acp:{kind_key}:{session_id}");
        if self.is_within_cooldown(&dedup_key, ctx.now_ms, ACP_COMPLETE_COOLDOWN_MS) {
            return None;
        }

        self.prune_if_needed(ctx.now_ms);
        self.last_sent_by_key.insert(dedup_key.clone(), ctx.now_ms);

        let card_label = {
            let trimmed = session_title.trim();
            if trimmed.is_empty() {
                session_id
            } else {
                trimmed
            }
        };

        let (title_raw, body_raw) = match (category, ctx.locale.is_zh()) {
            (OsNotificationCategory::AcpError, true) => {
                let first_line = error_message
                    .and_then(|m| m.lines().map(str::trim).find(|l| !l.is_empty()))
                    .unwrap_or("任务执行中断，请查看会话详情。");
                (format!("会话出错 · {card_label}"), first_line.to_string())
            }
            (OsNotificationCategory::AcpError, false) => {
                let first_line = error_message
                    .and_then(|m| m.lines().map(str::trim).find(|l| !l.is_empty()))
                    .unwrap_or("Execution interrupted. Open Pulse Hub to inspect details.");
                (
                    format!("Session Error · {card_label}"),
                    first_line.to_string(),
                )
            }
            (_, true) => (
                format!("任务已完成 · {card_label}"),
                "AI 助手已完成当前任务，点击查看结果。".to_string(),
            ),
            (_, false) => (
                format!("Task Completed · {card_label}"),
                "The AI assistant finished the current turn. Open Pulse Hub to review.".to_string(),
            ),
        };

        Some(OsNotificationPayload {
            title: truncate_clean(&title_raw, MAX_TITLE_CHARS),
            body: truncate_clean(&body_raw, MAX_BODY_CHARS),
            category,
            dedup_key,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hub_contracts::hitl::HitlResponseSpec;
    use hub_contracts::notifications::QuietHoursConfig;
    use serde_json::json;

    fn make_ctx<'a>(
        settings: &'a NotificationSettings,
        now_ms: i64,
        minute_of_day: u16,
        window_hidden: bool,
        window_focused: bool,
    ) -> OsNotificationEvalContext<'a> {
        OsNotificationEvalContext {
            settings,
            locale: ResolvedLocale::ZhCn,
            now_ms,
            local_minute_of_day: minute_of_day,
            window_hidden,
            window_focused,
        }
    }

    fn sample_ask_card(id: &str, urgency: HitlUrgency) -> HitlAskCard {
        HitlAskCard {
            request_id: id.into(),
            title: "部署生产环境确认".into(),
            source_agent: "claude-code".into(),
            urgency,
            timeout_sec: 300.0,
            body: json!({
                "subtitle": "即将发布 v2.4.0 到生产集群",
                "blocks": [{ "type": "markdown", "text": "详情内容" }]
            }),
            response: HitlResponseSpec::default(),
            created_at: 1_000,
            expires_at: 301_000,
        }
    }

    fn sample_present_card(
        card_id: &str,
        urgency: HitlUrgency,
        status: HitlPresentStatus,
        subtitle: &str,
    ) -> HitlPresentCard {
        HitlPresentCard {
            card_id: card_id.into(),
            title: "CI 流水线状态".into(),
            source_agent: "codex".into(),
            status,
            urgency,
            dismissible: true,
            body: json!({ "subtitle": subtitle, "blocks": [] }),
            created_at: 1_000,
            updated_at: 1_000,
        }
    }

    #[test]
    fn hitl_ask_notifies_for_normal_and_attention_but_skips_silent_and_muted_and_quiet_hours() {
        let mut state = OsNotificationPolicyState::default();
        let settings = NotificationSettings::default();

        // Silent urgency -> suppressed
        let silent = sample_ask_card("ask-silent", HitlUrgency::Silent);
        assert!(state
            .evaluate_hitl_ask(&silent, &make_ctx(&settings, 10_000, 600, false, true))
            .is_none());

        // Normal urgency -> fires with agent + title + body summary
        let normal = sample_ask_card("ask-1", HitlUrgency::Normal);
        let payload = state
            .evaluate_hitl_ask(&normal, &make_ctx(&settings, 10_000, 600, false, true))
            .expect("normal ui_ask should notify");
        assert_eq!(payload.category, OsNotificationCategory::HitlAsk);
        assert!(payload.title.contains("claude-code"));
        assert!(payload.title.contains("部署生产环境确认"));
        assert!(payload.body.contains("v2.4.0"));

        // Same requestId deduplicated
        assert!(state
            .evaluate_hitl_ask(&normal, &make_ctx(&settings, 12_000, 600, false, true))
            .is_none());

        // Global mute suppresses new ask
        let muted = NotificationSettings {
            notifications_muted: true,
            ..NotificationSettings::default()
        };
        let ask2 = sample_ask_card("ask-2", HitlUrgency::Attention);
        assert!(state
            .evaluate_hitl_ask(&ask2, &make_ctx(&muted, 20_000, 600, true, false))
            .is_none());

        // Quiet hours (23:00-08:00) suppresses at 23:30 (minute 1410) and 01:00 (minute 60)
        let quiet = NotificationSettings {
            quiet_hours: Some(QuietHoursConfig {
                enabled: true,
                start_hhmm: "23:00".into(),
                end_hhmm: "08:00".into(),
            }),
            ..NotificationSettings::default()
        };
        assert!(state
            .evaluate_hitl_ask(&ask2, &make_ctx(&quiet, 25_000, 23 * 60 + 30, true, false))
            .is_none());
        assert!(state
            .evaluate_hitl_ask(&ask2, &make_ctx(&quiet, 26_000, 60, true, false))
            .is_none());

        // Outside quiet hours (09:00 = 540) -> fires
        assert!(state
            .evaluate_hitl_ask(&ask2, &make_ctx(&quiet, 27_000, 9 * 60, true, false))
            .is_some());

        // Switch disabled -> suppressed
        let disabled = NotificationSettings {
            os_notify_on_hitl_ask: false,
            ..NotificationSettings::default()
        };
        let ask3 = sample_ask_card("ask-3", HitlUrgency::Attention);
        assert!(state
            .evaluate_hitl_ask(&ask3, &make_ctx(&disabled, 30_000, 600, true, false))
            .is_none());
    }

    #[test]
    fn hitl_present_only_notifies_attention_or_non_silent_error_and_throttles_same_card_id() {
        let mut state = OsNotificationPolicyState::default();
        let settings = NotificationSettings::default();

        // Normal running progress -> suppressed
        let normal_prog = sample_present_card(
            "build-1",
            HitlUrgency::Normal,
            HitlPresentStatus::Running,
            "Compiling 20%",
        );
        assert!(state
            .evaluate_hitl_present(&normal_prog, &make_ctx(&settings, 1_000, 600, true, false))
            .is_none());

        // Silent error -> suppressed
        let silent_err = sample_present_card(
            "build-1",
            HitlUrgency::Silent,
            HitlPresentStatus::Error,
            "Silent failure",
        );
        assert!(state
            .evaluate_hitl_present(&silent_err, &make_ctx(&settings, 2_000, 600, true, false))
            .is_none());

        // Attention card -> fires
        let attn1 = sample_present_card(
            "build-1",
            HitlUrgency::Attention,
            HitlPresentStatus::Running,
            "Step 1/5",
        );
        let first = state
            .evaluate_hitl_present(&attn1, &make_ctx(&settings, 10_000, 600, true, false))
            .expect("attention present should notify");
        assert_eq!(first.category, OsNotificationCategory::HitlPresent);
        assert!(first.title.contains("codex"));
        assert!(first.body.contains("Step 1/5"));

        // Rapid update on same cardId within 15s throttle -> suppressed
        let attn2 = sample_present_card(
            "build-1",
            HitlUrgency::Attention,
            HitlPresentStatus::Running,
            "Step 2/5",
        );
        assert!(state
            .evaluate_hitl_present(&attn2, &make_ctx(&settings, 14_000, 600, true, false))
            .is_none());

        // Identical content on same cardId after 20s (still within 60s identical dedup) -> suppressed
        assert!(state
            .evaluate_hitl_present(&attn1, &make_ctx(&settings, 30_000, 600, true, false))
            .is_none());

        // Different content after 15s throttle -> fires
        assert!(state
            .evaluate_hitl_present(&attn2, &make_ctx(&settings, 30_000, 600, true, false))
            .is_some());

        // Escalation to Error bypasses rapid progress throttle immediately
        let escalated = sample_present_card(
            "build-1",
            HitlUrgency::Normal,
            HitlPresentStatus::Error,
            "Unit test failed",
        );
        let err_payload = state
            .evaluate_hitl_present(&escalated, &make_ctx(&settings, 32_000, 600, true, false))
            .expect("escalation to error should fire immediately");
        assert!(err_payload.title.contains("异常"));
        assert!(err_payload.body.contains("Unit test failed"));

        // Repeated error on same cardId within throttle window -> suppressed
        assert!(state
            .evaluate_hitl_present(&escalated, &make_ctx(&settings, 35_000, 600, true, false))
            .is_none());

        // Independent cardId notifies without interference
        let other = sample_present_card(
            "build-2",
            HitlUrgency::Attention,
            HitlPresentStatus::Success,
            "Release ready",
        );
        assert!(state
            .evaluate_hitl_present(&other, &make_ctx(&settings, 35_000, 600, true, false))
            .is_some());
    }

    #[test]
    fn acp_permission_notifies_even_when_focused_and_dedups_by_request_id() {
        let mut state = OsNotificationPolicyState::default();
        let settings = NotificationSettings::default();

        let payload = state
            .evaluate_acp_permission(
                "sess-1",
                "PR Reviewer",
                "req-42",
                "Run shell command: cargo test",
                Some("shell"),
                &make_ctx(&settings, 10_000, 600, false, true),
            )
            .expect("permission request should notify even when focused");
        assert_eq!(payload.category, OsNotificationCategory::AcpPermission);
        assert!(payload.title.contains("PR Reviewer"));
        assert!(payload.body.contains("cargo test"));

        // Duplicate requestId suppressed
        assert!(state
            .evaluate_acp_permission(
                "sess-1",
                "PR Reviewer",
                "req-42",
                "Run shell command: cargo test",
                Some("shell"),
                &make_ctx(&settings, 11_000, 600, true, false),
            )
            .is_none());

        // Disabled setting suppresses
        let disabled = NotificationSettings {
            os_notify_on_acp_permission: false,
            ..NotificationSettings::default()
        };
        assert!(state
            .evaluate_acp_permission(
                "sess-1",
                "PR Reviewer",
                "req-43",
                "Edit file",
                None,
                &make_ctx(&disabled, 12_000, 600, true, false),
            )
            .is_none());
    }

    #[test]
    fn acp_complete_and_error_respect_focus_filter_transitions_and_cooldown() {
        let mut state = OsNotificationPolicyState::default();
        let settings = NotificationSettings::default();

        // Hydrating Done without prior Running does not fire
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Done,
                None,
                &make_ctx(&settings, 1_000, 600, true, false),
            )
            .is_none());

        // Running -> Done while window is visible AND focused -> suppressed by osNotifyOnlyWhenUnfocused
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Running,
                None,
                &make_ctx(&settings, 2_000, 600, false, true),
            )
            .is_none());
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Done,
                None,
                &make_ctx(&settings, 5_000, 600, false, true),
            )
            .is_none());

        // Running -> Done while window is unfocused -> fires!
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Running,
                None,
                &make_ctx(&settings, 6_000, 600, false, false),
            )
            .is_none());
        let done_payload = state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Done,
                None,
                &make_ctx(&settings, 10_000, 600, false, false),
            )
            .expect("unfocused completion should notify");
        assert_eq!(done_payload.category, OsNotificationCategory::AcpComplete);
        assert!(done_payload.title.contains("Worker A"));

        // Rapid second completion on same session within 10s cooldown -> suppressed
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Running,
                None,
                &make_ctx(&settings, 11_000, 600, true, false),
            )
            .is_none());
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Done,
                None,
                &make_ctx(&settings, 15_000, 600, true, false),
            )
            .is_none());

        // Manual cancel (Running -> Idle) never notifies
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Running,
                None,
                &make_ctx(&settings, 30_000, 600, true, false),
            )
            .is_none());
        assert!(state
            .evaluate_acp_status_change(
                "sess-a",
                "Worker A",
                AcpSessionStatus::Idle,
                None,
                &make_ctx(&settings, 31_000, 600, true, false),
            )
            .is_none());

        // Error while hidden -> fires and redacts secrets in error text
        let err_payload = state
            .evaluate_acp_status_change(
                "sess-b",
                "Worker B",
                AcpSessionStatus::Error,
                Some("Request failed with Bearer secret_token_12345"),
                &make_ctx(&settings, 32_000, 600, true, false),
            )
            .expect("error while hidden should notify");
        assert_eq!(err_payload.category, OsNotificationCategory::AcpError);
        assert!(err_payload.title.contains("Worker B"));
        assert!(!err_payload.body.contains("secret_token_12345"));

        // Disabling osNotifyOnlyWhenUnfocused allows focused completion notification
        let always_notify = NotificationSettings {
            os_notify_only_when_unfocused: false,
            ..NotificationSettings::default()
        };
        assert!(state
            .evaluate_acp_status_change(
                "sess-c",
                "Worker C",
                AcpSessionStatus::Running,
                None,
                &make_ctx(&always_notify, 40_000, 600, false, true),
            )
            .is_none());
        let focused_done = state
            .evaluate_acp_status_change(
                "sess-c",
                "Worker C",
                AcpSessionStatus::Done,
                None,
                &make_ctx(&always_notify, 45_000, 600, false, true),
            )
            .expect("focused completion should notify when unfocused-only is disabled");
        assert_eq!(focused_done.category, OsNotificationCategory::AcpComplete);
    }

    #[test]
    fn english_locale_formats_concise_messages() {
        let mut state = OsNotificationPolicyState::default();
        let settings = NotificationSettings::default();
        let ctx = OsNotificationEvalContext {
            settings: &settings,
            locale: ResolvedLocale::EnUs,
            now_ms: 10_000,
            local_minute_of_day: 600,
            window_hidden: true,
            window_focused: false,
        };
        let payload = state
            .evaluate_acp_permission("s1", "Docs Helper", "r1", "Write README.md", None, &ctx)
            .expect("en-US permission notification");
        assert!(payload
            .title
            .starts_with("Permission Required · Docs Helper"));
        assert!(payload.body.contains("Write README.md"));
    }
}
