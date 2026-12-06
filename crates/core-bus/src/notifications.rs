use crate::error::BusError;
use crate::store::StateStore;
use async_trait::async_trait;
use chrono::Timelike;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::runtime::Handle;
use tokio::sync::{broadcast, Notify};
use tracing::warn;
use uuid::Uuid;
use widget_pkg::{
    parse_finite_number, parse_hhmm_minutes, AcpRouteDispatchEvent, AcpRouteStatus,
    AcpRoutingHistoryEntry, BusEvent, ConditionMatchMode, ConditionOperator, NotificationCondition,
    NotificationHistoryEntry, NotificationRule, NotificationSettings, NotificationTriggerEvent,
    RouteToAcpSessionAction, DEFAULT_ACP_PROMPT_TEMPLATE, MAX_ACP_ROUTING_HISTORY,
    MAX_NOTIFICATION_HISTORY,
};

/// Result metadata produced when a rule action successfully routes an event into an ACP session.
#[derive(Debug, Clone, Default)]
pub struct AcpRouteDeliveryOutcome {
    pub target_session_label: Option<String>,
}

/// Async delivery sink allowing `core-bus` to deliver routed rule prompts to ACP sessions
/// without taking a direct crate dependency on `core-protocol`.
#[async_trait]
pub trait AcpRouteDeliverer: Send + Sync {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError>;
}

#[derive(Debug, Clone)]
struct PendingRuleState {
    since_eval_ms: i64,
    wall_deadline_ms: i64,
    last_event: BusEvent,
    dispatched: bool,
}

struct EngineState {
    rules: Vec<NotificationRule>,
    settings: NotificationSettings,
    last_fired_at: HashMap<String, i64>,
    pending: HashMap<String, PendingRuleState>,
}

struct EngineInner {
    store: StateStore,
    state: Mutex<EngineState>,
    trigger_tx: broadcast::Sender<NotificationTriggerEvent>,
    route_dispatch_tx: broadcast::Sender<AcpRouteDispatchEvent>,
    routing_history_tx: broadcast::Sender<AcpRoutingHistoryEntry>,
    pending_notify: Notify,
    timer_started: AtomicBool,
}

#[derive(Clone)]
pub struct NotificationRuleEngine {
    inner: Arc<EngineInner>,
}

impl NotificationRuleEngine {
    pub fn new(store: StateStore) -> Self {
        let rules = store.list_notification_rules().unwrap_or_default();
        let settings = store.load_notification_settings().unwrap_or_default();
        let last_fired_at = store
            .load_notification_rule_last_fired()
            .unwrap_or_default();
        let (trigger_tx, _) = broadcast::channel(128);
        let (route_dispatch_tx, _) = broadcast::channel(256);
        let (routing_history_tx, _) = broadcast::channel(256);

        Self {
            inner: Arc::new(EngineInner {
                store,
                state: Mutex::new(EngineState {
                    rules,
                    settings,
                    last_fired_at,
                    pending: HashMap::new(),
                }),
                trigger_tx,
                route_dispatch_tx,
                routing_history_tx,
                pending_notify: Notify::new(),
                timer_started: AtomicBool::new(false),
            }),
        }
    }

    pub fn now_ms() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }

    pub fn current_local_minute_of_day() -> u16 {
        let now = chrono::Local::now();
        (now.hour() * 60 + now.minute()) as u16
    }

    /// Start the background `forSec` deadline timer on the provided Tokio runtime handle (at most once).
    pub fn ensure_timer_started(&self, handle: &Handle) {
        if self
            .inner
            .timer_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        let engine = self.clone();
        handle.spawn(async move {
            loop {
                let next_deadline = engine.next_pending_deadline_ms();
                match next_deadline {
                    Some(deadline_ms) => {
                        let now = Self::now_ms();
                        let wait_ms = deadline_ms.saturating_sub(now).max(0) as u64;
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                                engine.flush_due_pending(Self::now_ms(), Self::current_local_minute_of_day());
                            }
                            _ = engine.inner.pending_notify.notified() => {}
                        }
                    }
                    None => {
                        engine.inner.pending_notify.notified().await;
                    }
                }
            }
        });
    }

    pub fn subscribe_triggers(&self) -> broadcast::Receiver<NotificationTriggerEvent> {
        self.inner.trigger_tx.subscribe()
    }

    pub fn subscribe_route_dispatches(&self) -> broadcast::Receiver<AcpRouteDispatchEvent> {
        self.inner.route_dispatch_tx.subscribe()
    }

    pub fn subscribe_routing_updates(&self) -> broadcast::Receiver<AcpRoutingHistoryEntry> {
        self.inner.routing_history_tx.subscribe()
    }

    pub fn list_rules(&self) -> Result<Vec<NotificationRule>, BusError> {
        let guard = self
            .inner
            .state
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        Ok(guard.rules.clone())
    }

    pub fn get_rule(&self, id: &str) -> Result<Option<NotificationRule>, BusError> {
        let guard = self
            .inner
            .state
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        Ok(guard.rules.iter().find(|r| r.id == id).cloned())
    }

    pub fn save_rule(&self, rule: &NotificationRule) -> Result<NotificationRule, BusError> {
        let now = Self::now_ms();
        let saved = self.inner.store.upsert_notification_rule(rule, now)?;
        {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            if let Some(slot) = guard.rules.iter_mut().find(|r| r.id == saved.id) {
                *slot = saved.clone();
            } else {
                guard.rules.push(saved.clone());
            }
            // Clear stale pending evaluation when a rule's definition changes.
            guard.pending.remove(&saved.id);
        }
        self.inner.pending_notify.notify_one();
        Ok(saved)
    }

    pub fn set_rule_enabled(&self, id: &str, enabled: bool) -> Result<bool, BusError> {
        let now = Self::now_ms();
        let updated = self
            .inner
            .store
            .set_notification_rule_enabled(id, enabled, now)?;
        if updated {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            if let Some(slot) = guard.rules.iter_mut().find(|r| r.id == id) {
                slot.enabled = enabled;
                slot.updated_at = now;
            }
            if !enabled {
                guard.pending.remove(id);
            }
        }
        self.inner.pending_notify.notify_one();
        Ok(updated)
    }

    pub fn delete_rule(&self, id: &str) -> Result<bool, BusError> {
        let deleted = self.inner.store.delete_notification_rule(id)?;
        if deleted {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            guard.rules.retain(|r| r.id != id);
            guard.last_fired_at.remove(id);
            guard.pending.remove(id);
        }
        self.inner.pending_notify.notify_one();
        Ok(deleted)
    }

    pub fn get_settings(&self) -> Result<NotificationSettings, BusError> {
        let guard = self
            .inner
            .state
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        Ok(guard.settings.clone())
    }

    pub fn update_settings(
        &self,
        settings: &NotificationSettings,
    ) -> Result<NotificationSettings, BusError> {
        let now = Self::now_ms();
        let saved = self.inner.store.save_notification_settings(settings, now)?;
        {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            guard.settings = saved.clone();
        }
        Ok(saved)
    }

    pub fn list_history(&self, limit: usize) -> Result<Vec<NotificationHistoryEntry>, BusError> {
        self.inner
            .store
            .list_notification_history(limit.clamp(1, MAX_NOTIFICATION_HISTORY))
    }

    pub fn mark_history_read(&self, id: Option<&str>) -> Result<usize, BusError> {
        self.inner
            .store
            .mark_notification_history_read(id.map(str::trim).filter(|s| !s.is_empty()))
    }

    pub fn clear_history(&self) -> Result<usize, BusError> {
        self.inner.store.clear_notification_history()
    }

    pub fn list_acp_routing_history(
        &self,
        limit: usize,
    ) -> Result<Vec<AcpRoutingHistoryEntry>, BusError> {
        self.inner
            .store
            .list_acp_routing_history(limit.clamp(1, MAX_ACP_ROUTING_HISTORY))
    }

    pub fn clear_acp_routing_history(&self) -> Result<usize, BusError> {
        self.inner.store.clear_acp_routing_history()
    }

    pub fn record_acp_routing_outcome(
        &self,
        history_id: &str,
        status: AcpRouteStatus,
        error_message: Option<&str>,
        target_session_label: Option<&str>,
    ) -> Option<AcpRoutingHistoryEntry> {
        match self.inner.store.update_acp_routing_history_status(
            history_id,
            status,
            error_message,
            target_session_label,
        ) {
            Ok(Some(updated)) => {
                let _ = self.inner.routing_history_tx.send(updated.clone());
                Some(updated)
            }
            Ok(None) => None,
            Err(err) => {
                warn!(
                    history_id = %history_id,
                    error = %err,
                    "failed to update ACP routing history status"
                );
                None
            }
        }
    }

    /// Evaluate an incoming `BusEvent` using the system wall clock and local time of day.
    pub fn evaluate_event(&self, event: &BusEvent) -> Vec<NotificationTriggerEvent> {
        self.evaluate_event_at(event, Self::now_ms(), Self::current_local_minute_of_day())
    }

    /// Evaluate an incoming `BusEvent` and return both alert triggers and ACP route dispatches.
    pub fn evaluate_event_full(
        &self,
        event: &BusEvent,
    ) -> (Vec<NotificationTriggerEvent>, Vec<AcpRouteDispatchEvent>) {
        self.evaluate_event_at_internal(event, Self::now_ms(), Self::current_local_minute_of_day())
    }

    /// Deterministic evaluation entry point for tests and controlled replays.
    pub fn evaluate_event_at(
        &self,
        event: &BusEvent,
        clock_ms: i64,
        local_minute_of_day: u16,
    ) -> Vec<NotificationTriggerEvent> {
        self.evaluate_event_at_internal(event, clock_ms, local_minute_of_day)
            .0
    }

    fn evaluate_event_at_internal(
        &self,
        event: &BusEvent,
        clock_ms: i64,
        local_minute_of_day: u16,
    ) -> (Vec<NotificationTriggerEvent>, Vec<AcpRouteDispatchEvent>) {
        if event.topic.starts_with("hub.notification.") {
            return (Vec::new(), Vec::new());
        }

        let eval_ts = if event.ts > 0 { event.ts } else { clock_ms };
        let mut fired_alerts: Vec<(NotificationTriggerEvent, NotificationHistoryEntry)> =
            Vec::new();
        let mut fired_routes: Vec<(AcpRouteDispatchEvent, AcpRoutingHistoryEntry)> = Vec::new();
        let mut skipped_routes: Vec<AcpRoutingHistoryEntry> = Vec::new();
        let mut notify_timer = false;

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
                    &mut guard,
                    rule,
                    event,
                    eval_ts,
                    alert_suppressed,
                    routing_paused,
                    &mut fired_alerts,
                    &mut fired_routes,
                    &mut skipped_routes,
                );
            }
        }

        if notify_timer {
            self.inner.pending_notify.notify_one();
        }

        self.commit_and_broadcast(fired_alerts, fired_routes, skipped_routes, true)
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

        let (trigger, notif_history) = build_trigger_and_history(&normalized, &event, now, true);
        let mut fired_alerts = Vec::new();
        if has_explicit_alert_action || acp_action.is_none() {
            fired_alerts.push((trigger.clone(), notif_history));
        }

        let mut fired_routes = Vec::new();
        if let Some(acp) = acp_action {
            fired_routes.push(build_acp_dispatch_and_history(
                &normalized,
                &event,
                acp,
                None,
                now,
                true,
            ));
        }

        let (mut emitted, _) =
            self.commit_and_broadcast(fired_alerts, fired_routes, Vec::new(), false);
        Ok(emitted.pop().unwrap_or(trigger))
    }

    fn next_pending_deadline_ms(&self) -> Option<i64> {
        let Ok(guard) = self.inner.state.lock() else {
            return None;
        };
        guard
            .pending
            .values()
            .filter(|p| !p.dispatched)
            .map(|p| p.wall_deadline_ms)
            .min()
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
                    &mut guard,
                    &rule,
                    &event,
                    now_wall_ms,
                    alert_suppressed,
                    routing_paused,
                    &mut fired_alerts,
                    &mut fired_routes,
                    &mut skipped_routes,
                );
            }
        }

        self.commit_and_broadcast(fired_alerts, fired_routes, skipped_routes, true)
            .0
    }

    fn commit_and_broadcast(
        &self,
        alert_items: Vec<(NotificationTriggerEvent, NotificationHistoryEntry)>,
        route_items: Vec<(AcpRouteDispatchEvent, AcpRoutingHistoryEntry)>,
        skipped_routes: Vec<AcpRoutingHistoryEntry>,
        persist_last_fired: bool,
    ) -> (Vec<NotificationTriggerEvent>, Vec<AcpRouteDispatchEvent>) {
        if persist_last_fired {
            let mut updated_rules = HashSet::new();
            for (trigger, _) in &alert_items {
                if updated_rules.insert(trigger.rule_id.clone()) {
                    if let Err(err) = self
                        .inner
                        .store
                        .update_notification_rule_last_fired(&trigger.rule_id, trigger.fired_at)
                    {
                        warn!(rule_id = %trigger.rule_id, error = %err, "failed to persist rule last_fired_at");
                    }
                }
            }
            for (dispatch, _) in &route_items {
                if updated_rules.insert(dispatch.rule_id.clone()) {
                    if let Err(err) = self
                        .inner
                        .store
                        .update_notification_rule_last_fired(&dispatch.rule_id, dispatch.routed_at)
                    {
                        warn!(rule_id = %dispatch.rule_id, error = %err, "failed to persist rule last_fired_at");
                    }
                }
            }
        }

        let mut out_triggers = Vec::with_capacity(alert_items.len());
        for (trigger, history) in alert_items {
            if let Err(err) = self.inner.store.append_notification_history(&history) {
                warn!(rule_id = %trigger.rule_id, error = %err, "failed to persist notification history");
            }
            let _ = self.inner.trigger_tx.send(trigger.clone());
            out_triggers.push(trigger);
        }

        for skipped in skipped_routes {
            if let Err(err) = self.inner.store.append_acp_routing_history(&skipped) {
                warn!(rule_id = %skipped.rule_id, error = %err, "failed to persist dedup-skipped ACP routing history");
            }
            let _ = self.inner.routing_history_tx.send(skipped);
        }

        let mut out_dispatches = Vec::with_capacity(route_items.len());
        for (dispatch, history) in route_items {
            if let Err(err) = self.inner.store.append_acp_routing_history(&history) {
                warn!(rule_id = %dispatch.rule_id, error = %err, "failed to persist ACP routing history");
            }
            let _ = self.inner.routing_history_tx.send(history);
            let _ = self.inner.route_dispatch_tx.send(dispatch.clone());
            out_dispatches.push(dispatch);
        }

        (out_triggers, out_dispatches)
    }
}

#[allow(clippy::too_many_arguments)]
fn evaluate_matched_rule_actions(
    store: &StateStore,
    state: &mut EngineState,
    rule: &NotificationRule,
    event: &BusEvent,
    fire_ts: i64,
    alert_suppressed: bool,
    routing_paused: bool,
    fired_alerts: &mut Vec<(NotificationTriggerEvent, NotificationHistoryEntry)>,
    fired_routes: &mut Vec<(AcpRouteDispatchEvent, AcpRoutingHistoryEntry)>,
    skipped_routes: &mut Vec<AcpRoutingHistoryEntry>,
) {
    let acp_action = rule
        .actions
        .route_to_acp_session
        .as_ref()
        .filter(|a| a.enabled && !a.target_session_id.trim().is_empty());

    let has_explicit_alert_action = rule
        .actions
        .os_notification
        .as_ref()
        .is_some_and(|os| os.enabled)
        || rule.actions.highlight_widget_id.is_some()
        || rule.actions.summon_edge.is_some();

    let is_legacy_alert_rule = acp_action.is_none()
        && rule.actions.os_notification.is_none()
        && rule.actions.highlight_widget_id.is_none()
        && rule.actions.summon_edge.is_none();

    let will_fire_alert = !alert_suppressed && (has_explicit_alert_action || is_legacy_alert_rule);
    let will_fire_acp = !routing_paused && acp_action.is_some();

    if !will_fire_alert && !will_fire_acp {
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

    if let (true, Some(acp)) = (will_fire_acp, acp_action) {
        fired_routes.push(build_acp_dispatch_and_history(
            rule,
            event,
            acp,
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

fn build_acp_dispatch_and_history(
    rule: &NotificationRule,
    event: &BusEvent,
    acp: &RouteToAcpSessionAction,
    dedup_key: Option<String>,
    routed_at: i64,
    is_test: bool,
) -> (AcpRouteDispatchEvent, AcpRoutingHistoryEntry) {
    let history_id = format!("rte-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let rendered_prompt = render_acp_prompt(acp, event);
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
            let rendered_os = widget_pkg::OsNotificationAction {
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

/// Deterministic wildcard topic matching (`alerts.*`, `*.failed`, `*`, exact).
/// Internal `hub.*` lifecycle topics are excluded from catch-all wildcards unless explicitly targeted.
pub fn topic_matches(pattern: &str, topic: &str) -> bool {
    let p = pattern.trim();
    let t = topic.trim();
    if p.is_empty() || t.is_empty() {
        return false;
    }
    if t.starts_with("hub.notification.") {
        return false;
    }
    if t.starts_with("hub.") && !p.starts_with("hub.") {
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
