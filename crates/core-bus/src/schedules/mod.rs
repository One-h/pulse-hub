pub mod cron;

pub use cron::{
    is_same_local_date, next_fire_after_fire_ms, next_fire_at_ms, parse_cron,
    parse_schedule_timezone, CronSpec, ScheduleTimezone, MIN_SCHEDULE_INTERVAL_MS,
};

use crate::error::BusError;
use hub_contracts::bus::BusEvent;
use hub_contracts::schedules::{
    MissedPolicy, ScheduleFireEvent, ScheduleKind, ScheduledTrigger, SCHEDULE_TOPIC_PREFIX,
};
use hub_store::StateStore;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;
use tracing::{debug, info, warn};

/// Maximum overdue window (2 minutes) treated as an on-time fire rather than a sleep-missed window.
pub const DEFAULT_FIRE_GRACE_MS: i64 = 120_000;

/// Maximum sleep chunk (60s) so system sleep/wake clock drift is detected promptly even when the OS
/// monotonic clock pauses during sleep.
pub const CALIBRATION_MAX_SLEEP_MS: u64 = 60_000;

/// Result of flushing due scheduled triggers at a given wall-clock instant.
#[derive(Debug, Default)]
pub struct ScheduledFireBatch {
    pub fired_events: Vec<(ScheduledTrigger, BusEvent)>,
    pub updated_triggers: Vec<ScheduledTrigger>,
}

struct ScheduleState {
    triggers: Vec<ScheduledTrigger>,
}

struct ScheduleEngineInner {
    store: StateStore,
    state: Mutex<ScheduleState>,
    notify: Notify,
    timer_started: AtomicBool,
}

/// Native local wall-clock scheduled trigger engine using a single nearest-deadline Tokio loop.
/// Keeps `core-bus` completely decoupled from `agent-workspace`: due triggers emit `schedule.<id>`
/// events onto `EventBus` and reuse the existing `NotificationRule` + `routeToAcpSession` pipeline.
#[derive(Clone)]
pub struct ScheduleEngine {
    inner: Arc<ScheduleEngineInner>,
}

impl ScheduleEngine {
    pub fn new(store: StateStore) -> Self {
        let now_ms = Self::now_ms();
        let mut triggers = store.list_scheduled_triggers().unwrap_or_default();

        // Populate missing `next_fire_at` for enabled triggers loaded from storage without firing.
        for trigger in &mut triggers {
            if trigger.enabled && trigger.next_fire_at.is_none() {
                if let Ok(next_ms) = next_fire_at_ms(trigger, now_ms) {
                    trigger.next_fire_at = next_ms;
                    if let Err(err) = store.update_scheduled_trigger_runtime(
                        &trigger.id,
                        trigger.last_fired_at,
                        trigger.next_fire_at,
                        now_ms,
                    ) {
                        warn!(
                            trigger_id = %trigger.id,
                            error = %err,
                            "failed to persist hydrated scheduled trigger next_fire_at"
                        );
                    }
                }
            }
        }

        Self {
            inner: Arc::new(ScheduleEngineInner {
                store,
                state: Mutex::new(ScheduleState { triggers }),
                notify: Notify::new(),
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

    pub(crate) fn claim_timer_start(&self) -> bool {
        self.inner
            .timer_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub(crate) fn notify_handle(&self) -> &Notify {
        &self.inner.notify
    }

    /// Wake the background scheduler loop after window restore / wake signals.
    pub fn notify_wake(&self) {
        self.inner.notify.notify_one();
    }

    pub fn list_triggers(&self) -> Result<Vec<ScheduledTrigger>, BusError> {
        let guard = self
            .inner
            .state
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        Ok(guard.triggers.clone())
    }

    pub fn get_trigger(&self, id: &str) -> Result<Option<ScheduledTrigger>, BusError> {
        let guard = self
            .inner
            .state
            .lock()
            .map_err(|_| BusError::LockPoisoned)?;
        Ok(guard.triggers.iter().find(|t| t.id == id).cloned())
    }

    pub fn save_trigger(
        &self,
        trigger: &ScheduledTrigger,
        now_ms: i64,
    ) -> Result<ScheduledTrigger, BusError> {
        let mut candidate = trigger.clone().normalized()?;
        // Validate timezone and expression eagerly so errors never hit storage.
        let _ = parse_schedule_timezone(&candidate.timezone)?;
        if candidate.schedule_kind == ScheduleKind::Cron {
            let _ = parse_cron(&candidate.schedule_expr)?;
        }

        // Preserve existing last_fired_at when editing an existing trigger unless explicitly supplied.
        if !candidate.id.is_empty() && candidate.last_fired_at.is_none() {
            if let Some(prev) = self.inner.store.get_scheduled_trigger(&candidate.id)? {
                candidate.last_fired_at = prev.last_fired_at;
            }
        }

        candidate.next_fire_at = if candidate.enabled {
            let next = next_fire_at_ms(&candidate, now_ms)?;
            if next.is_none() {
                return Err(BusError::InvalidInput(format!(
                    "schedule expression '{}' does not produce any future fire time",
                    candidate.schedule_expr
                )));
            }
            next
        } else {
            None
        };

        let saved = self
            .inner
            .store
            .upsert_scheduled_trigger(&candidate, now_ms)?;
        {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            if let Some(slot) = guard.triggers.iter_mut().find(|t| t.id == saved.id) {
                *slot = saved.clone();
            } else {
                guard.triggers.push(saved.clone());
            }
        }
        self.inner.notify.notify_one();
        Ok(saved)
    }

    pub fn set_trigger_enabled(
        &self,
        id: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<Option<ScheduledTrigger>, BusError> {
        let Some(mut trigger) = self.inner.store.get_scheduled_trigger(id)? else {
            return Ok(None);
        };
        trigger.enabled = enabled;
        trigger.next_fire_at = if enabled {
            next_fire_at_ms(&trigger, now_ms)?
        } else {
            None
        };
        trigger.updated_at = now_ms;

        let updated = self.inner.store.set_scheduled_trigger_enabled(
            id,
            enabled,
            trigger.next_fire_at,
            now_ms,
        )?;
        if !updated {
            return Ok(None);
        }

        {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            if let Some(slot) = guard.triggers.iter_mut().find(|t| t.id == id) {
                *slot = trigger.clone();
            } else {
                guard.triggers.push(trigger.clone());
            }
        }
        self.inner.notify.notify_one();
        Ok(Some(trigger))
    }

    pub fn delete_trigger(&self, id: &str) -> Result<bool, BusError> {
        let deleted = self.inner.store.delete_scheduled_trigger(id)?;
        if deleted {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            guard.triggers.retain(|t| t.id != id);
        }
        self.inner.notify.notify_one();
        Ok(deleted)
    }

    /// Record `last_fired_at` for a manual test fire without advancing `next_fire_at`.
    pub fn record_test_fire_timestamp(
        &self,
        id: &str,
        fired_at_ms: i64,
    ) -> Result<Option<ScheduledTrigger>, BusError> {
        let Some(mut trigger) = self.inner.store.get_scheduled_trigger(id)? else {
            return Ok(None);
        };
        trigger.last_fired_at = Some(fired_at_ms);
        trigger.updated_at = fired_at_ms;
        let _ = self.inner.store.update_scheduled_trigger_runtime(
            id,
            trigger.last_fired_at,
            trigger.next_fire_at,
            fired_at_ms,
        )?;
        {
            let mut guard = self
                .inner
                .state
                .lock()
                .map_err(|_| BusError::LockPoisoned)?;
            if let Some(slot) = guard.triggers.iter_mut().find(|t| t.id == id) {
                slot.last_fired_at = Some(fired_at_ms);
                slot.updated_at = fired_at_ms;
            }
        }
        Ok(Some(trigger))
    }

    pub fn next_deadline_ms(&self) -> Option<i64> {
        let Ok(guard) = self.inner.state.lock() else {
            return None;
        };
        guard
            .triggers
            .iter()
            .filter(|t| t.enabled)
            .filter_map(|t| t.next_fire_at)
            .min()
    }

    /// Build a `BusEvent` for a scheduled trigger fire (automatic or manual test fire).
    pub fn make_fire_bus_event(
        trigger: &ScheduledTrigger,
        scheduled_at_ms: i64,
        fired_at_ms: i64,
        is_test: bool,
    ) -> BusEvent {
        let topic = if trigger.topic.trim().is_empty() {
            format!("{SCHEDULE_TOPIC_PREFIX}{}", trigger.id)
        } else {
            trigger.topic.trim().to_string()
        };
        let fire_payload = ScheduleFireEvent {
            trigger_id: trigger.id.clone(),
            name: trigger.name.clone(),
            scheduled_at: scheduled_at_ms,
            fired_at: fired_at_ms,
            is_test,
            payload: trigger.payload_json.clone(),
        };
        let payload = serde_json::to_value(fire_payload)
            .unwrap_or_else(|_| serde_json::Value::Object(Default::default()));
        BusEvent {
            topic,
            payload,
            ts: fired_at_ms,
            source: format!("schedule:{}", trigger.id),
        }
    }

    /// Deterministic flush entry point used by both the background Tokio loop and sleep/wake tests.
    /// Enforces `missed_policy` (`skip` drops missed windows, `fire_once_on_wake` catches up at most once)
    /// and advances `next_fire_at` strictly past `now_ms` with >= 60s spacing after any fire.
    pub fn flush_due_at(&self, now_ms: i64, grace_ms: i64) -> ScheduledFireBatch {
        let mut batch = ScheduledFireBatch::default();

        let pending_updates: Vec<(ScheduledTrigger, Option<BusEvent>)> = {
            let Ok(mut guard) = self.inner.state.lock() else {
                return batch;
            };
            let mut out = Vec::new();
            for trigger in &mut guard.triggers {
                if !trigger.enabled {
                    continue;
                }
                let Some(due_ms) = trigger.next_fire_at else {
                    if let Ok(next_ms) = next_fire_at_ms(trigger, now_ms) {
                        trigger.next_fire_at = next_ms;
                        trigger.updated_at = now_ms;
                        out.push((trigger.clone(), None));
                    }
                    continue;
                };
                if due_ms > now_ms {
                    continue;
                }

                let tz = match parse_schedule_timezone(&trigger.timezone) {
                    Ok(tz) => tz,
                    Err(err) => {
                        warn!(
                            trigger_id = %trigger.id,
                            timezone = %trigger.timezone,
                            error = %err,
                            "skipping trigger with invalid timezone"
                        );
                        continue;
                    }
                };

                let already_fired_today = trigger.schedule_kind == ScheduleKind::OnWakeOnceDaily
                    && trigger
                        .last_fired_at
                        .is_some_and(|last_ms| is_same_local_date(last_ms, now_ms, tz));
                let overdue_ms = now_ms.saturating_sub(due_ms);
                let is_missed = overdue_ms > grace_ms;
                let should_fire = !already_fired_today
                    && (!is_missed || trigger.missed_policy == MissedPolicy::FireOnceOnWake);

                let event = if should_fire {
                    let evt = Self::make_fire_bus_event(trigger, due_ms, now_ms, false);
                    trigger.last_fired_at = Some(now_ms);
                    trigger.next_fire_at = next_fire_after_fire_ms(trigger, now_ms).ok().flatten();
                    trigger.updated_at = now_ms;
                    if is_missed {
                        info!(
                            trigger_id = %trigger.id,
                            overdue_ms,
                            next_fire_at = ?trigger.next_fire_at,
                            "catch-up firing missed scheduled trigger once on wake"
                        );
                    }
                    Some(evt)
                } else {
                    trigger.next_fire_at = next_fire_at_ms(trigger, now_ms).ok().flatten();
                    trigger.updated_at = now_ms;
                    debug!(
                        trigger_id = %trigger.id,
                        overdue_ms,
                        already_fired_today,
                        missed_policy = trigger.missed_policy.as_str(),
                        next_fire_at = ?trigger.next_fire_at,
                        "skipped missed scheduled trigger window"
                    );
                    None
                };
                out.push((trigger.clone(), event));
            }
            out
        };

        for (trigger, maybe_evt) in pending_updates {
            if let Err(err) = self.inner.store.update_scheduled_trigger_runtime(
                &trigger.id,
                trigger.last_fired_at,
                trigger.next_fire_at,
                now_ms,
            ) {
                warn!(
                    trigger_id = %trigger.id,
                    error = %err,
                    "failed to persist scheduled trigger runtime state"
                );
            }
            batch.updated_triggers.push(trigger.clone());
            if let Some(evt) = maybe_evt {
                batch.fired_events.push((trigger, evt));
            }
        }

        batch
    }
}
