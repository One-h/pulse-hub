pub mod router;

pub use router::{build_hitl_router, HitlRouterState};

use core_bus::{BusError, EventBus};
use hub_contracts::bus::BusEvent;
use hub_contracts::events::HubEvent;
use hub_contracts::hitl::{
    HitlAskCard, HitlAskRequest, HitlAskResult, HitlAskStatus, HitlAskSubmission, HitlClearResult,
    HitlInboxSnapshot, HitlPresentCard, HitlPresentRequest, HitlPresentStatus, HitlUrgency,
};
use hub_contracts::ContractError;
use hub_store::{StateStore, StoreError};
use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use thiserror::Error;
use tokio::sync::{broadcast, oneshot};
use uuid::Uuid;
use widget_pkg::WidgetPkgError;

#[derive(Debug, Error)]
pub enum HitlError {
    #[error("HITL request '{0}' not found or already resolved")]
    NotFound(String),
    #[error("HITL operation conflict: {0}")]
    Conflict(String),
    #[error("validation error: {0}")]
    Validation(#[from] WidgetPkgError),
    #[error("storage error: {0}")]
    Store(#[from] StoreError),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("bus error: {0}")]
    Bus(#[from] BusError),
    #[error("lock poisoned")]
    LockPoisoned,
}

impl From<ContractError> for HitlError {
    fn from(err: ContractError) -> Self {
        Self::Validation(err.into())
    }
}

#[derive(Debug, Clone)]
pub enum HitlEvent {
    AskCreated(HitlAskCard),
    PresentUpserted(HitlPresentCard),
}

struct PendingAskEntry {
    card: HitlAskCard,
    tx: oneshot::Sender<HitlAskResult>,
}

struct HitlInner {
    pending_asks: HashMap<String, PendingAskEntry>,
    ephemeral_cards: HashMap<String, HitlPresentCard>,
}

/// Coordinates blocking `ui_ask` HITL requests (via independent oneshot channels) and
/// non-blocking `ui_present` ephemeral cards, backed by SQLite audit logging.
pub struct HitlCoordinator {
    store: StateStore,
    event_tx: broadcast::Sender<BusEvent>,
    hitl_event_tx: broadcast::Sender<HitlEvent>,
    inner: StdMutex<HitlInner>,
    bus: Option<EventBus>,
}

struct PendingAskGuard {
    coordinator: Arc<HitlCoordinator>,
    request_id: String,
    active: bool,
}

impl Drop for PendingAskGuard {
    fn drop(&mut self) {
        if self.active {
            self.coordinator.cancel_ask_on_drop(&self.request_id);
        }
    }
}

fn now_epoch_ms() -> i64 {
    EventBus::now_ms()
}

/// Format an epoch millisecond timestamp as RFC3339 / ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
pub fn format_utc_timestamp_iso(epoch_ms: i64) -> String {
    let clamped_ms = epoch_ms.max(0) as u64;
    let total_secs = clamped_ms / 1000;
    let millis = clamped_ms % 1000;
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant civil-from-days algorithm (days since 1970-01-01)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn urgency_rank(urgency: HitlUrgency) -> u8 {
    match urgency {
        HitlUrgency::Attention => 0,
        HitlUrgency::Normal => 1,
        HitlUrgency::Silent => 2,
    }
}

fn build_snapshot(inner: &HitlInner) -> HitlInboxSnapshot {
    let mut pending_asks: Vec<HitlAskCard> = inner
        .pending_asks
        .values()
        .map(|entry| entry.card.clone())
        .collect();
    pending_asks.sort_by(|a, b| {
        urgency_rank(a.urgency)
            .cmp(&urgency_rank(b.urgency))
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.request_id.cmp(&b.request_id))
    });

    let mut ephemeral_cards: Vec<HitlPresentCard> =
        inner.ephemeral_cards.values().cloned().collect();
    ephemeral_cards.sort_by(|a, b| {
        let a_running = a.status == HitlPresentStatus::Running;
        let b_running = b.status == HitlPresentStatus::Running;
        b_running
            .cmp(&a_running)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| a.card_id.cmp(&b.card_id))
    });

    let pending_ask_count = pending_asks.len();
    let total_count = pending_ask_count + ephemeral_cards.len();
    let has_attention = pending_asks
        .iter()
        .any(|c| c.urgency == HitlUrgency::Attention)
        || ephemeral_cards
            .iter()
            .any(|c| c.status == HitlPresentStatus::Running && c.urgency == HitlUrgency::Attention);

    HitlInboxSnapshot {
        pending_asks,
        ephemeral_cards,
        pending_ask_count,
        total_count,
        has_attention,
    }
}

impl HitlCoordinator {
    pub fn new(store: StateStore, event_tx: broadcast::Sender<BusEvent>) -> Self {
        let now = now_epoch_ms();
        let _ = store.cancel_orphaned_hitl_asks(now);
        let active_cards = store.list_active_hitl_present_cards().unwrap_or_default();
        let mut ephemeral_cards = HashMap::with_capacity(active_cards.len());
        for mut card in active_cards {
            let mut changed = false;
            if card.status == HitlPresentStatus::Running {
                card.status = HitlPresentStatus::Warning;
                card.dismissible = true;
                card.updated_at = now;
                changed = true;
            } else if !card.dismissible {
                card.dismissible = true;
                card.updated_at = now;
                changed = true;
            }
            if changed {
                let _ = store.upsert_hitl_present_card(&card);
            }
            ephemeral_cards.insert(card.card_id.clone(), card);
        }

        let (hitl_event_tx, _) = broadcast::channel(128);

        Self {
            store,
            event_tx,
            hitl_event_tx,
            inner: StdMutex::new(HitlInner {
                pending_asks: HashMap::new(),
                ephemeral_cards,
            }),
            bus: None,
        }
    }

    /// Attach an `EventBus` so pending `ui_ask` requests can emit away-from-desk wait-timeout alerts.
    pub fn with_event_bus(mut self, bus: EventBus) -> Self {
        self.bus = Some(bus);
        self
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<HitlEvent> {
        self.hitl_event_tx.subscribe()
    }

    pub fn snapshot(&self) -> HitlInboxSnapshot {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        build_snapshot(&guard)
    }

    /// Initial `hub.hitl.updated` sync events sent when a WebSocket client connects.
    pub fn initial_ws_sync_events(&self) -> Vec<BusEvent> {
        let initial_hitl = self.snapshot();
        if initial_hitl.total_count > 0 {
            vec![HubEvent::HitlUpdated(initial_hitl).into_bus_event(now_epoch_ms(), "hitl:sync")]
        } else {
            Vec::new()
        }
    }

    fn publish_snapshot(&self, snapshot: &HitlInboxSnapshot, source: &str) {
        let _ = self
            .event_tx
            .send(HubEvent::HitlUpdated(snapshot.clone()).into_bus_event(now_epoch_ms(), source));
    }

    pub async fn ask(self: &Arc<Self>, req: HitlAskRequest) -> Result<HitlAskResult, HitlError> {
        let normalized = req.normalized()?;
        let request_id = format!("ask-{}", Uuid::new_v4());
        let created_at = now_epoch_ms();
        let timeout_dur = Duration::from_secs_f64(normalized.timeout_sec);
        let expires_at = created_at + timeout_dur.as_millis() as i64;

        let card = HitlAskCard {
            request_id: request_id.clone(),
            title: normalized.title.clone(),
            source_agent: normalized.source_agent.clone(),
            urgency: normalized.urgency,
            timeout_sec: normalized.timeout_sec,
            body: normalized.body.clone(),
            response: normalized.response.clone(),
            created_at,
            expires_at,
        };
        let req_json = serde_json::to_value(&normalized)?;

        let (tx, mut rx) = oneshot::channel();
        let snapshot = {
            let mut guard = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
            self.store.insert_hitl_ask(&card, &req_json)?;
            guard.pending_asks.insert(
                request_id.clone(),
                PendingAskEntry {
                    card: card.clone(),
                    tx,
                },
            );
            build_snapshot(&guard)
        };
        self.publish_snapshot(&snapshot, "hitl:ask");
        let _ = self.hitl_event_tx.send(HitlEvent::AskCreated(card.clone()));

        let mut guard = PendingAskGuard {
            coordinator: Arc::clone(self),
            request_id: request_id.clone(),
            active: true,
        };

        let alert_threshold_sec = self
            .bus
            .as_ref()
            .and_then(|bus| bus.notifications().get_settings().ok())
            .filter(|s| s.away_approval_timeout_enabled)
            .map(|s| s.away_approval_timeout_threshold_sec.max(1));
        let ask_sleep = tokio::time::sleep(timeout_dur);
        tokio::pin!(ask_sleep);
        let mut alert_emitted = alert_threshold_sec.is_none();
        let alert_dur = Duration::from_secs(alert_threshold_sec.unwrap_or(1));
        let alert_sleep = tokio::time::sleep(alert_dur);
        tokio::pin!(alert_sleep);

        let wait_outcome = loop {
            tokio::select! {
                res = &mut rx => break Ok(res),
                _ = &mut ask_sleep => break Err(()),
                _ = &mut alert_sleep, if !alert_emitted => {
                    alert_emitted = true;
                    if let Some(ref bus) = self.bus {
                        let still_pending = self
                            .inner
                            .lock()
                            .ok()
                            .is_some_and(|inner| inner.pending_asks.contains_key(&request_id));
                        let still_enabled = bus
                            .notifications()
                            .get_settings()
                            .map(|s| s.away_approval_timeout_enabled)
                            .unwrap_or(true);
                        if still_pending && still_enabled {
                            let clean_title: String = normalized.title.trim().chars().take(48).collect();
                            bus.publish(
                                hub_contracts::webhooks::AWAY_APPROVAL_TIMEOUT_TOPIC,
                                serde_json::json!({
                                    "eventType": "approval_timeout",
                                    "kind": "hitl_ask",
                                    "requestId": request_id,
                                    "sourceAgent": normalized.source_agent,
                                    "title": clean_title,
                                    "waitSec": alert_threshold_sec.unwrap_or(0),
                                    "timedOutAt": now_epoch_ms(),
                                }),
                                format!("hitl:{request_id}"),
                            );
                        }
                    }
                }
            }
        };

        match wait_outcome {
            Ok(Ok(result)) => {
                guard.active = false;
                Ok(result)
            }
            Ok(Err(_closed)) => {
                guard.active = false;
                Ok(HitlAskResult {
                    request_id,
                    status: HitlAskStatus::Dismissed,
                    choice: None,
                    values: HashMap::new(),
                    comment: None,
                    answered_at: format_utc_timestamp_iso(now_epoch_ms()),
                })
            }
            Err(_elapsed) => {
                let timeout_now = now_epoch_ms();
                let maybe_snapshot = {
                    let mut inner = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
                    if inner.pending_asks.remove(&request_id).is_some() {
                        Some(build_snapshot(&inner))
                    } else {
                        None
                    }
                };

                guard.active = false;

                if let Some(snap) = maybe_snapshot {
                    let result = HitlAskResult {
                        request_id: request_id.clone(),
                        status: HitlAskStatus::Timeout,
                        choice: None,
                        values: HashMap::new(),
                        comment: None,
                        answered_at: format_utc_timestamp_iso(timeout_now),
                    };
                    let _ = self.store.resolve_hitl_ask(
                        &request_id,
                        "timeout",
                        Some(&result),
                        timeout_now,
                    );
                    self.publish_snapshot(&snap, "hitl:timeout");
                    Ok(result)
                } else if let Ok(result) = rx.try_recv() {
                    Ok(result)
                } else {
                    Ok(HitlAskResult {
                        request_id,
                        status: HitlAskStatus::Timeout,
                        choice: None,
                        values: HashMap::new(),
                        comment: None,
                        answered_at: format_utc_timestamp_iso(timeout_now),
                    })
                }
            }
        }
    }

    fn cancel_ask_on_drop(&self, request_id: &str) {
        let now = now_epoch_ms();
        let maybe_snapshot = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner.pending_asks.remove(request_id).is_some() {
                Some(build_snapshot(&inner))
            } else {
                None
            }
        };

        if let Some(snap) = maybe_snapshot {
            let _ = self
                .store
                .resolve_hitl_ask(request_id, "cancelled", None, now);
            self.publish_snapshot(&snap, "hitl:cancelled");
        }
    }

    pub fn submit_ask_response(
        &self,
        submission: HitlAskSubmission,
    ) -> Result<HitlAskResult, HitlError> {
        let now = now_epoch_ms();
        let (result, tx, snap) = {
            let mut inner = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
            let Some(entry) = inner.pending_asks.get(&submission.request_id) else {
                return Err(HitlError::NotFound(submission.request_id));
            };

            let result = submission.validate_against(&entry.card, format_utc_timestamp_iso(now))?;
            let status_str = match result.status {
                HitlAskStatus::Answered => "answered",
                HitlAskStatus::Dismissed => "dismissed",
                HitlAskStatus::Timeout => "timeout",
            };

            self.store
                .resolve_hitl_ask(&result.request_id, status_str, Some(&result), now)?;

            let removed = inner
                .pending_asks
                .remove(&result.request_id)
                .ok_or_else(|| HitlError::NotFound(result.request_id.clone()))?;
            let snap = build_snapshot(&inner);
            (result, removed.tx, snap)
        };

        let _ = tx.send(result.clone());
        self.publish_snapshot(&snap, "hitl:respond");
        Ok(result)
    }

    pub fn present(&self, req: HitlPresentRequest) -> Result<HitlPresentCard, HitlError> {
        let normalized = req.normalized(|| format!("present-{}", Uuid::new_v4()))?;
        let now = now_epoch_ms();

        let (card, snap) = {
            let mut inner = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
            let created_at = inner
                .ephemeral_cards
                .get(&normalized.card_id)
                .map(|existing| existing.created_at)
                .unwrap_or(now);

            let card = HitlPresentCard {
                card_id: normalized.card_id,
                title: normalized.title,
                source_agent: normalized.source_agent,
                status: normalized.status,
                urgency: normalized.urgency,
                dismissible: normalized.dismissible
                    || normalized.status != HitlPresentStatus::Running,
                body: normalized.body,
                created_at,
                updated_at: now,
            };

            self.store.upsert_hitl_present_card(&card)?;
            inner
                .ephemeral_cards
                .insert(card.card_id.clone(), card.clone());
            let snap = build_snapshot(&inner);
            (card, snap)
        };

        self.publish_snapshot(&snap, "hitl:present");
        let _ = self
            .hitl_event_tx
            .send(HitlEvent::PresentUpserted(card.clone()));
        Ok(card)
    }

    pub fn dismiss_present(&self, card_id: &str) -> Result<bool, HitlError> {
        let now = now_epoch_ms();
        let (dismissed, maybe_snap) = {
            let mut inner = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
            let Some(existing) = inner.ephemeral_cards.get(card_id) else {
                return Ok(false);
            };
            if existing.status == HitlPresentStatus::Running && !existing.dismissible {
                return Err(HitlError::Conflict(format!(
                    "card '{card_id}' is marked dismissible=false"
                )));
            }
            inner.ephemeral_cards.remove(card_id);
            let _ = self.store.dismiss_hitl_present_card(card_id, now)?;
            (true, Some(build_snapshot(&inner)))
        };

        if let Some(snap) = maybe_snap {
            self.publish_snapshot(&snap, "hitl:dismiss");
        }
        Ok(dismissed)
    }

    /// Clear all finished (`status != Running`) ephemeral present cards from memory and SQLite.
    pub fn clear_completed_present_cards(&self) -> Result<HitlClearResult, HitlError> {
        let now = now_epoch_ms();
        let (cleared_count, snapshot) = {
            let mut inner = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
            let before = inner.ephemeral_cards.len();
            inner
                .ephemeral_cards
                .retain(|_, card| card.status == HitlPresentStatus::Running);
            let removed_mem = before.saturating_sub(inner.ephemeral_cards.len());
            let removed_db = self.store.dismiss_completed_hitl_present_cards(now)?;
            let cleared_count = removed_mem.max(removed_db);
            (cleared_count, build_snapshot(&inner))
        };

        if cleared_count > 0 {
            self.publish_snapshot(&snapshot, "hitl:clear_completed");
        }
        Ok(HitlClearResult {
            cleared_count,
            snapshot,
        })
    }

    /// Clear all ephemeral present cards (including stuck `running` / `dismissible=false` cards)
    /// while preserving blocking `pending_asks` so users never silently reject active approvals.
    pub fn clear_all_present_cards(&self) -> Result<HitlClearResult, HitlError> {
        let now = now_epoch_ms();
        let (cleared_count, snapshot) = {
            let mut inner = self.inner.lock().map_err(|_| HitlError::LockPoisoned)?;
            let removed_mem = inner.ephemeral_cards.len();
            inner.ephemeral_cards.clear();
            let removed_db = self.store.dismiss_all_hitl_present_cards(now)?;
            let cleared_count = removed_mem.max(removed_db);
            (cleared_count, build_snapshot(&inner))
        };

        if cleared_count > 0 {
            self.publish_snapshot(&snapshot, "hitl:clear_all");
        }
        Ok(HitlClearResult {
            cleared_count,
            snapshot,
        })
    }
}

#[cfg(test)]
mod timestamp_tests {
    use super::format_utc_timestamp_iso;

    #[test]
    fn formats_utc_epoch_ms_into_iso8601_cleanly() {
        assert_eq!(format_utc_timestamp_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_utc_timestamp_iso(1_765_000_000_123),
            "2025-12-06T05:46:40.123Z"
        );
    }
}
