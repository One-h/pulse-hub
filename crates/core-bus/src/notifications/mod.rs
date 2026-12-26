mod evaluator;
mod routing;

pub use evaluator::{
    build_redacted_payload_preview, build_synthetic_sample_event, evaluate_condition,
    evaluate_conditions, extract_json_path, interpolate_template, is_in_quiet_hours_for_minute,
    topic_matches,
};

use crate::error::BusError;
use async_trait::async_trait;
use chrono::Timelike;
use hub_contracts::bus::BusEvent;
use hub_contracts::notifications::{
    AcpRouteDispatchEvent, AcpRouteStatus, AcpRoutingHistoryEntry, NotificationHistoryEntry,
    NotificationRule, NotificationSettings, NotificationTriggerEvent, MAX_ACP_ROUTING_HISTORY,
    MAX_NOTIFICATION_HISTORY,
};
use hub_contracts::webhooks::{WebhookDeliveryEntry, WebhookDispatchRequest};
use hub_store::StateStore;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::runtime::Handle;
use tokio::sync::{broadcast, Notify};
use tracing::warn;

/// Result metadata produced when a rule action successfully routes an event into an ACP session.
#[derive(Debug, Clone, Default)]
pub struct AcpRouteDeliveryOutcome {
    pub target_session_label: Option<String>,
}

/// Async delivery sink allowing `core-bus` to deliver routed rule prompts to ACP sessions
/// without taking a direct crate dependency on `agent-workspace`.
#[async_trait]
pub trait AcpRouteDeliverer: Send + Sync {
    async fn deliver_routed_prompt(
        &self,
        dispatch: &AcpRouteDispatchEvent,
    ) -> Result<AcpRouteDeliveryOutcome, BusError>;
}

/// Read-only context provider allowing `core-bus` to attach a bounded `[Previous Baseline]`
/// snapshot to scheduled `routeToAcpSession` prompts without depending on `agent-workspace`.
pub trait ScheduleBaselineProvider: Send + Sync {
    fn load_baseline_context(
        &self,
        schedule_id: &str,
        series_key: Option<&str>,
        max_chars: usize,
    ) -> Option<String>;
}

#[derive(Debug, Clone)]
pub(super) struct PendingRuleState {
    pub(super) since_eval_ms: i64,
    pub(super) wall_deadline_ms: i64,
    pub(super) last_event: BusEvent,
    pub(super) dispatched: bool,
}

pub(super) struct EngineState {
    pub(super) rules: Vec<NotificationRule>,
    pub(super) settings: NotificationSettings,
    pub(super) last_fired_at: HashMap<String, i64>,
    pub(super) pending: HashMap<String, PendingRuleState>,
}

pub(super) struct EngineInner {
    pub(super) store: StateStore,
    pub(super) state: Mutex<EngineState>,
    pub(super) trigger_tx: broadcast::Sender<NotificationTriggerEvent>,
    pub(super) route_dispatch_tx: broadcast::Sender<AcpRouteDispatchEvent>,
    pub(super) routing_history_tx: broadcast::Sender<AcpRoutingHistoryEntry>,
    pub(super) baseline_provider: RwLock<Option<Arc<dyn ScheduleBaselineProvider>>>,
    pub(super) webhook_dispatch_tx: broadcast::Sender<WebhookDispatchRequest>,
    pub(super) webhook_delivery_tx: broadcast::Sender<WebhookDeliveryEntry>,
    pub(super) pending_notify: Notify,
    pub(super) timer_started: AtomicBool,
}

#[derive(Clone)]
pub struct NotificationRuleEngine {
    pub(super) inner: Arc<EngineInner>,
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
        let (webhook_dispatch_tx, _) = broadcast::channel(256);
        let (webhook_delivery_tx, _) = broadcast::channel(256);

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
                baseline_provider: RwLock::new(None),
                webhook_dispatch_tx,
                webhook_delivery_tx,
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

    pub fn set_baseline_provider(&self, provider: Arc<dyn ScheduleBaselineProvider>) {
        if let Ok(mut guard) = self.inner.baseline_provider.write() {
            *guard = Some(provider);
        }
    }

    pub(super) fn baseline_provider(&self) -> Option<Arc<dyn ScheduleBaselineProvider>> {
        self.inner
            .baseline_provider
            .read()
            .ok()
            .and_then(|g| g.clone())
    }

    pub fn subscribe_webhook_dispatches(&self) -> broadcast::Receiver<WebhookDispatchRequest> {
        self.inner.webhook_dispatch_tx.subscribe()
    }

    pub fn subscribe_webhook_deliveries(&self) -> broadcast::Receiver<WebhookDeliveryEntry> {
        self.inner.webhook_delivery_tx.subscribe()
    }

    pub fn emit_webhook_delivery_update(&self, entry: WebhookDeliveryEntry) {
        let _ = self.inner.webhook_delivery_tx.send(entry);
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
        Ok(self
            .inner
            .store
            .list_notification_history(limit.clamp(1, MAX_NOTIFICATION_HISTORY))?)
    }

    pub fn mark_history_read(&self, id: Option<&str>) -> Result<usize, BusError> {
        Ok(self
            .inner
            .store
            .mark_notification_history_read(id.map(str::trim).filter(|s| !s.is_empty()))?)
    }

    pub fn clear_history(&self) -> Result<usize, BusError> {
        Ok(self.inner.store.clear_notification_history()?)
    }

    pub fn list_acp_routing_history(
        &self,
        limit: usize,
    ) -> Result<Vec<AcpRoutingHistoryEntry>, BusError> {
        Ok(self
            .inner
            .store
            .list_acp_routing_history(limit.clamp(1, MAX_ACP_ROUTING_HISTORY))?)
    }

    pub fn clear_acp_routing_history(&self) -> Result<usize, BusError> {
        Ok(self.inner.store.clear_acp_routing_history()?)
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

    pub(super) fn commit_and_broadcast(
        &self,
        alert_items: Vec<(NotificationTriggerEvent, NotificationHistoryEntry)>,
        route_items: Vec<(AcpRouteDispatchEvent, AcpRoutingHistoryEntry)>,
        skipped_routes: Vec<AcpRoutingHistoryEntry>,
        webhook_items: Vec<WebhookDispatchRequest>,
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
            for wh in &webhook_items {
                if let Some(ref rid) = wh.rule_id {
                    if updated_rules.insert(rid.clone()) {
                        if let Err(err) = self
                            .inner
                            .store
                            .update_notification_rule_last_fired(rid, wh.requested_at)
                        {
                            warn!(rule_id = %rid, error = %err, "failed to persist rule last_fired_at");
                        }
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

        for wh in webhook_items {
            let _ = self.inner.webhook_dispatch_tx.send(wh);
        }

        (out_triggers, out_dispatches)
    }
}
