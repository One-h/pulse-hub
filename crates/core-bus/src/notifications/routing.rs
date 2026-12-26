use super::evaluator::{
    build_redacted_payload_preview, build_synthetic_sample_event, evaluate_conditions,
    interpolate_template, is_in_quiet_hours_for_minute, topic_matches,
};
use super::{EngineState, NotificationRuleEngine, PendingRuleState, ScheduleBaselineProvider};
use crate::error::BusError;
use crate::webhooks::build_webhook_dispatch_summary;
use hub_contracts::bus::BusEvent;
use hub_contracts::notifications::{
    AcpRouteDispatchEvent, AcpRouteStatus, AcpRoutingHistoryEntry, NotificationHistoryEntry,
    NotificationRule, NotificationTriggerEvent, RouteToAcpSessionAction,
    DEFAULT_ACP_PROMPT_TEMPLATE,
};
use hub_contracts::series::MAX_SERIES_BASELINE_CONTEXT_CHARS;
use hub_contracts::webhooks::WebhookDispatchRequest;
use hub_store::StateStore;
use tracing::warn;
use uuid::Uuid;

impl NotificationRuleEngine {
    pub(super) fn evaluate_event_at_internal(
        &self,
        event: &BusEvent,
        clock_ms: i64,
        local_minute_of_day: u16,
    ) -> (Vec<NotificationTriggerEvent>, Vec<AcpRouteDispatchEvent>) {
        if hub_contracts::events::is_hub_notification_topic(&event.topic) {
            return (Vec::new(), Vec::new());
        }

        let eval_ts = if event.ts > 0 { event.ts } else { clock_ms };
        let mut fired_alerts: Vec<(NotificationTriggerEvent, NotificationHistoryEntry)> =
            Vec::new();
        let mut fired_routes: Vec<(AcpRouteDispatchEvent, AcpRoutingHistoryEntry)> = Vec::new();
        let mut skipped_routes: Vec<AcpRoutingHistoryEntry> = Vec::new();
        let mut fired_webhooks: Vec<WebhookDispatchRequest> = Vec::new();
        let mut notify_timer = false;

        let baseline_provider = self.baseline_provider();
        {
            let Ok(mut guard) = self.inner.state.lock() else {
                return (Vec::new(), Vec::new());
            };

            if guard.rules.is_empty() {
                return (Vec::new(), Vec::new());
            }

            let alert_suppressed = guard.settings.notifications_muted
                || is_in_quiet_hours_for_minute(&guard.settings, local_minute_of_day);
            let routing_paused = guard.settings.auto_routing_paused;

            let rules_snapshot = guard.rules.clone();
            for rule in &rules_snapshot {
                if !rule.enabled {
                    guard.pending.remove(&rule.id);
                    continue;
                }
                if !topic_matches(&rule.topic, &event.topic) {
                    continue;
                }

                if !evaluate_conditions(event, rule.match_mode, &rule.conditions) {
                    if guard.pending.remove(&rule.id).is_some() {
                        notify_timer = true;
                    }
                    continue;
                }

                if rule.for_sec > 0 {
                    let for_ms = (rule.for_sec as i64).saturating_mul(1000);
                    let entry =
                        guard
                            .pending
                            .entry(rule.id.clone())
                            .or_insert_with(|| PendingRuleState {
                                since_eval_ms: eval_ts,
                                wall_deadline_ms: clock_ms.saturating_add(for_ms),
                                last_event: event.clone(),
                                dispatched: false,
                            });
                    entry.last_event = event.clone();

                    if eval_ts.saturating_sub(entry.since_eval_ms) < for_ms {
                        notify_timer = true;
                        continue;
                    }

                    if entry.dispatched && rule.cooldown_sec == 0 {
                        entry.since_eval_ms = eval_ts;
                        entry.wall_deadline_ms = clock_ms.saturating_add(for_ms);
                        entry.dispatched = false;
                        notify_timer = true;
                        continue;
                    }
                    entry.dispatched = true;
                    notify_timer = true;
                }

                evaluate_matched_rule_actions(
                    &self.inner.store,
                    baseline_provider.as_deref(),
                    &mut guard,
                    rule,
                    event,
                    eval_ts,
                    alert_suppressed,
                    routing_paused,
                    &mut fired_alerts,
                    &mut fired_routes,
                    &mut skipped_routes,
                    &mut fired_webhooks,
                );
            }
        }

        if notify_timer {
            self.inner.pending_notify.notify_one();
        }

        self.commit_and_broadcast(
            fired_alerts,
            fired_routes,
            skipped_routes,
            fired_webhooks,
            true,
        )
    }

    /// Manually test-fire a saved or draft rule immediately (bypasses `forSec`, `cooldownSec`,
    /// `dedupKey`, global mute, and global pause without mutating real cooldown or dedup state).
    pub fn test_fire_rule(
        &self,
        rule: &NotificationRule,
        sample_event: Option<BusEvent>,
    ) -> Result<NotificationTriggerEvent, BusError> {
        let normalized = rule.clone().normalized()?;
        let now = Self::now_ms();
        let event = sample_event.unwrap_or_else(|| build_synthetic_sample_event(&normalized, now));

        let acp_action = normalized
            .actions
            .route_to_acp_session
            .as_ref()
            .filter(|a| a.enabled && !a.target_session_id.trim().is_empty());

        let has_explicit_alert_action = normalized
            .actions
            .os_notification
            .as_ref()
            .is_some_and(|os| os.enabled)
            || normalized.actions.highlight_widget_id.is_some()
            || normalized.actions.summon_edge.is_some();
        let has_webhook_targets = !normalized.actions.webhook_target_ids.is_empty();

        let (trigger, notif_history) = build_trigger_and_history(&normalized, &event, now, true);
        let mut fired_alerts = Vec::new();
        if has_explicit_alert_action || (acp_action.is_none() && !has_webhook_targets) {
            fired_alerts.push((trigger.clone(), notif_history));
        }

        let mut fired_routes = Vec::new();
        if let Some(acp) = acp_action {
            let baseline_provider = self.baseline_provider();
            fired_routes.push(build_acp_dispatch_and_history(
                &normalized,
                &event,
                acp,
                baseline_provider.as_deref(),
                None,
                now,
                true,
            ));
        }

        let fired_webhooks = build_webhook_dispatches(&normalized, &event, now, true);

        let (mut emitted, _) = self.commit_and_broadcast(
            fired_alerts,
            fired_routes,
            Vec::new(),
            fired_webhooks,
            false,
        );
        Ok(emitted.pop().unwrap_or(trigger))
    }

    /// Flush any pending `forSec` rule whose real wall-clock deadline has elapsed without clearing.
    pub fn flush_due_pending(
        &self,
        now_wall_ms: i64,
        local_minute_of_day: u16,
    ) -> Vec<NotificationTriggerEvent> {
        let mut fired_alerts = Vec::new();
        let mut fired_routes = Vec::new();
        let mut skipped_routes = Vec::new();
        let baseline_provider = self.baseline_provider();
        let mut fired_webhooks = Vec::new();
        {
            let Ok(mut guard) = self.inner.state.lock() else {
                return Vec::new();
            };

            let alert_suppressed = guard.settings.notifications_muted
                || is_in_quiet_hours_for_minute(&guard.settings, local_minute_of_day);
            let routing_paused = guard.settings.auto_routing_paused;

            let due_ids: Vec<String> = guard
                .pending
                .iter()
                .filter(|(_, p)| !p.dispatched && p.wall_deadline_ms <= now_wall_ms)
                .map(|(id, _)| id.clone())
                .collect();

            for id in due_ids {
                let Some(rule) = guard.rules.iter().find(|r| r.id == id).cloned() else {
                    guard.pending.remove(&id);
                    continue;
                };
                if !rule.enabled {
                    guard.pending.remove(&id);
                    continue;
                }
                let Some(pending_entry) = guard.pending.get_mut(&id) else {
                    continue;
                };
                pending_entry.dispatched = true;
                let event = pending_entry.last_event.clone();

                evaluate_matched_rule_actions(
                    &self.inner.store,
                    baseline_provider.as_deref(),
                    &mut guard,
                    &rule,
                    &event,
                    now_wall_ms,
                    alert_suppressed,
                    routing_paused,
                    &mut fired_alerts,
                    &mut fired_routes,
                    &mut skipped_routes,
                    &mut fired_webhooks,
                );
            }
        }

        self.commit_and_broadcast(
            fired_alerts,
            fired_routes,
            skipped_routes,
            fired_webhooks,
            true,
        )
        .0
    }
}

#[allow(clippy::too_many_arguments)]
fn evaluate_matched_rule_actions(
    store: &StateStore,
    baseline_provider: Option<&dyn ScheduleBaselineProvider>,
    state: &mut EngineState,
    rule: &NotificationRule,
    event: &BusEvent,
    fire_ts: i64,
    alert_suppressed: bool,
    routing_paused: bool,
    fired_alerts: &mut Vec<(NotificationTriggerEvent, NotificationHistoryEntry)>,
    fired_routes: &mut Vec<(AcpRouteDispatchEvent, AcpRoutingHistoryEntry)>,
    skipped_routes: &mut Vec<AcpRoutingHistoryEntry>,
    fired_webhooks: &mut Vec<WebhookDispatchRequest>,
) {
    let acp_action = rule
        .actions
        .route_to_acp_session
        .as_ref()
        .filter(|a| a.enabled && !a.target_session_id.trim().is_empty());

    let has_webhook_targets = !rule.actions.webhook_target_ids.is_empty();

    let has_explicit_alert_action = rule
        .actions
        .os_notification
        .as_ref()
        .is_some_and(|os| os.enabled)
        || rule.actions.highlight_widget_id.is_some()
        || rule.actions.summon_edge.is_some();

    let is_legacy_alert_rule = acp_action.is_none()
        && !has_webhook_targets
        && rule.actions.os_notification.is_none()
        && rule.actions.highlight_widget_id.is_none()
        && rule.actions.summon_edge.is_none();

    let will_fire_alert = !alert_suppressed && (has_explicit_alert_action || is_legacy_alert_rule);
    let will_fire_webhook = !alert_suppressed && has_webhook_targets;
    let will_fire_acp = !routing_paused && acp_action.is_some();

    if !will_fire_alert && !will_fire_acp && !will_fire_webhook {
        return;
    }

    let active_dedup = rule
        .dedup_key_template
        .as_deref()
        .map(str::trim)
        .filter(|tmpl| !tmpl.is_empty() && rule.dedup_ttl_sec > 0)
        .and_then(|tmpl| {
            let rendered = interpolate_template(tmpl, event).trim().to_string();
            if rendered.is_empty() {
                None
            } else {
                Some(rendered)
            }
        });

    if let Some(ref dedup_key) = active_dedup {
        match store.is_notification_dedup_active(&rule.id, dedup_key, fire_ts) {
            Ok(true) => {
                if let (true, Some(acp)) = (will_fire_acp, acp_action) {
                    skipped_routes.push(build_acp_history_entry(
                        format!("rte-{}", &Uuid::new_v4().simple().to_string()[..12]),
                        rule,
                        event,
                        acp,
                        Some(dedup_key.clone()),
                        truncate_preview(&render_acp_prompt(acp, event), 240),
                        AcpRouteStatus::DedupSkipped,
                        None,
                        fire_ts,
                    ));
                }
                return;
            }
            Ok(false) => {}
            Err(err) => {
                warn!(
                    rule_id = %rule.id,
                    error = %err,
                    "failed to query SQLite dedup window"
                );
            }
        }
    }

    if rule.cooldown_sec > 0 {
        let cooldown_ms = (rule.cooldown_sec as i64).saturating_mul(1000);
        if let Some(&prev_ms) = state.last_fired_at.get(&rule.id) {
            if fire_ts.saturating_sub(prev_ms) < cooldown_ms {
                return;
            }
        }
    }

    state.last_fired_at.insert(rule.id.clone(), fire_ts);
    if let Some(ref dedup_key) = active_dedup {
        let ttl_ms = (rule.dedup_ttl_sec as i64).saturating_mul(1000);
        let expires_at = fire_ts.saturating_add(ttl_ms);
        if let Err(err) =
            store.record_notification_dedup_key(&rule.id, dedup_key, expires_at, fire_ts)
        {
            warn!(
                rule_id = %rule.id,
                error = %err,
                "failed to persist notification dedup key"
            );
        }
    }

    if will_fire_alert {
        fired_alerts.push(build_trigger_and_history(rule, event, fire_ts, false));
    }

    if will_fire_webhook {
        fired_webhooks.extend(build_webhook_dispatches(rule, event, fire_ts, false));
    }

    if let (true, Some(acp)) = (will_fire_acp, acp_action) {
        fired_routes.push(build_acp_dispatch_and_history(
            rule,
            event,
            acp,
            baseline_provider,
            active_dedup,
            fire_ts,
            false,
        ));
    }
}

fn render_acp_prompt(acp: &RouteToAcpSessionAction, event: &BusEvent) -> String {
    let tmpl = if acp.prompt_template.trim().is_empty() {
        DEFAULT_ACP_PROMPT_TEMPLATE
    } else {
        acp.prompt_template.as_str()
    };
    let rendered = interpolate_template(tmpl, event);
    if rendered.trim().is_empty() {
        interpolate_template(DEFAULT_ACP_PROMPT_TEMPLATE, event)
    } else {
        rendered
    }
}

fn truncate_preview(raw: &str, max_chars: usize) -> String {
    let clean = raw.trim();
    if clean.chars().count() <= max_chars {
        return clean.to_string();
    }
    let prefix: String = clean.chars().take(max_chars).collect();
    format!("{prefix}...")
}

fn resolve_source_widget_id(rule: &NotificationRule, event: &BusEvent) -> Option<String> {
    if let Some(ref explicit) = rule.source_widget_id {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let src = event.source.trim();
    for prefix in ["widget:", "action:"] {
        if let Some(rest) = src.strip_prefix(prefix) {
            let candidate = rest.trim();
            if !candidate.is_empty() {
                let first = candidate.split(':').next().unwrap_or("").trim();
                if !first.is_empty() {
                    return Some(first.to_string());
                }
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn build_acp_history_entry(
    id: String,
    rule: &NotificationRule,
    event: &BusEvent,
    acp: &RouteToAcpSessionAction,
    dedup_key: Option<String>,
    rendered_prompt_preview: String,
    status: AcpRouteStatus,
    error_message: Option<String>,
    routed_at: i64,
) -> AcpRoutingHistoryEntry {
    AcpRoutingHistoryEntry {
        id,
        rule_id: rule.id.clone(),
        rule_name: rule.name.clone(),
        topic: event.topic.clone(),
        source_widget_id: resolve_source_widget_id(rule, event),
        target_session_id: acp.target_session_id.trim().to_string(),
        target_session_label: None,
        dedup_key,
        rendered_prompt_preview,
        status,
        error_message,
        routed_at,
    }
}

fn resolve_schedule_id_for_event(event: &BusEvent) -> Option<String> {
    if let Some(rest) = event.source.trim().strip_prefix("schedule:") {
        let id = rest.trim();
        if !id.is_empty() {
            return Some(id.to_string());
        }
    }
    event
        .payload
        .get("triggerId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn truncate_baseline_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let marker = "\n...[truncated]";
    let budget = max_chars.saturating_sub(marker.chars().count());
    let prefix: String = trimmed.chars().take(budget).collect();
    format!("{prefix}{marker}")
}

fn render_acp_prompt_with_baseline(
    acp: &RouteToAcpSessionAction,
    event: &BusEvent,
    baseline_provider: Option<&dyn ScheduleBaselineProvider>,
) -> String {
    let base = render_acp_prompt(acp, event);
    if !acp.include_previous_baseline {
        return base;
    }
    let Some(provider) = baseline_provider else {
        return base;
    };
    let explicit_series_key = acp
        .baseline_series_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let schedule_id = resolve_schedule_id_for_event(event).unwrap_or_default();
    if schedule_id.is_empty() && explicit_series_key.is_none() {
        return base;
    }
    let Some(raw_baseline) = provider.load_baseline_context(
        &schedule_id,
        explicit_series_key,
        MAX_SERIES_BASELINE_CONTEXT_CHARS,
    ) else {
        return base;
    };
    let bounded = truncate_baseline_chars(&raw_baseline, MAX_SERIES_BASELINE_CONTEXT_CHARS);
    if bounded.is_empty() {
        return base;
    }
    format!("{base}\n\n{bounded}")
}

fn build_acp_dispatch_and_history(
    rule: &NotificationRule,
    event: &BusEvent,
    acp: &RouteToAcpSessionAction,
    baseline_provider: Option<&dyn ScheduleBaselineProvider>,
    dedup_key: Option<String>,
    routed_at: i64,
    is_test: bool,
) -> (AcpRouteDispatchEvent, AcpRoutingHistoryEntry) {
    let history_id = format!("rte-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let rendered_prompt = render_acp_prompt_with_baseline(acp, event, baseline_provider);
    let source_widget_id = resolve_source_widget_id(rule, event);
    let target_session_id = acp.target_session_id.trim().to_string();
    let history = build_acp_history_entry(
        history_id.clone(),
        rule,
        event,
        acp,
        dedup_key.clone(),
        truncate_preview(&rendered_prompt, 240),
        AcpRouteStatus::Pending,
        None,
        routed_at,
    );
    let dispatch = AcpRouteDispatchEvent {
        history_id,
        rule_id: rule.id.clone(),
        rule_name: rule.name.clone(),
        topic: event.topic.clone(),
        source_widget_id,
        target_session_id,
        dedup_key,
        rendered_prompt,
        is_test,
        routed_at,
    };
    (dispatch, history)
}

fn build_trigger_and_history(
    rule: &NotificationRule,
    event: &BusEvent,
    fired_at: i64,
    is_test: bool,
) -> (NotificationTriggerEvent, NotificationHistoryEntry) {
    let history_id = format!("ntf-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let (title, body, os_action) = match &rule.actions.os_notification {
        Some(os) => {
            let rendered_title = interpolate_template(&os.title, event);
            let rendered_body = interpolate_template(&os.body, event);
            let final_title = if rendered_title.trim().is_empty() {
                rule.name.clone()
            } else {
                rendered_title
            };
            let rendered_os = hub_contracts::notifications::OsNotificationAction {
                enabled: os.enabled,
                title: final_title.clone(),
                body: rendered_body.clone(),
            };
            (final_title, rendered_body, Some(rendered_os))
        }
        None => (
            rule.name.clone(),
            format!("主题 {} 满足规则条件", event.topic),
            None,
        ),
    };

    let payload_preview = build_redacted_payload_preview(&event.payload);
    let trigger = NotificationTriggerEvent {
        history_id: history_id.clone(),
        rule_id: rule.id.clone(),
        rule_name: rule.name.clone(),
        topic: event.topic.clone(),
        title: title.clone(),
        body: body.clone(),
        os_notification: os_action,
        highlight_widget_id: rule.actions.highlight_widget_id.clone(),
        summon_edge: rule.actions.summon_edge,
        payload_preview: payload_preview.clone(),
        is_test,
        fired_at,
    };
    let history = NotificationHistoryEntry {
        id: history_id,
        rule_id: rule.id.clone(),
        rule_name: rule.name.clone(),
        topic: event.topic.clone(),
        title,
        body,
        highlight_widget_id: rule.actions.highlight_widget_id.clone(),
        summon_edge: rule.actions.summon_edge,
        payload_preview,
        read: false,
        is_test,
        fired_at,
    };
    (trigger, history)
}

fn build_webhook_dispatches(
    rule: &NotificationRule,
    event: &BusEvent,
    requested_at: i64,
    is_test: bool,
) -> Vec<WebhookDispatchRequest> {
    if rule.actions.webhook_target_ids.is_empty() {
        return Vec::new();
    }
    let (event_type, title, summary, duration_sec) = build_webhook_dispatch_summary(rule, event);
    rule.actions
        .webhook_target_ids
        .iter()
        .map(|tid| tid.trim())
        .filter(|tid| !tid.is_empty())
        .map(|target_id| WebhookDispatchRequest {
            delivery_id: format!("whd-{}", &Uuid::new_v4().simple().to_string()[..12]),
            target_id: target_id.to_string(),
            rule_id: (!rule.id.is_empty()).then(|| rule.id.clone()),
            rule_name: Some(rule.name.clone()),
            topic: event.topic.clone(),
            event_type: event_type.clone(),
            title: title.clone(),
            summary: summary.clone(),
            duration_sec,
            is_test,
            requested_at,
        })
        .collect()
}
