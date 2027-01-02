mod acp_routing;
mod actions;
mod brokers;
mod local_command;
mod secrets;
mod sources;
mod system_sampler;
mod test_push;
mod webhooks;

pub use brokers::{SandboxContextBroker, SandboxVerifyBroker};
pub use hub_contracts::notifications::TopicSummary;
pub use sources::{
    effective_agent_monitor_poll_interval, effective_poll_interval,
    AGENT_MONITOR_HIDDEN_MIN_INTERVAL,
};
pub use system_sampler::{
    CpuMetricsSnapshot, MemoryMetricsSnapshot, SystemMetricsSampler, SystemMetricsSnapshot,
    DEFAULT_SYSTEM_METRICS_CACHE_TTL,
};
pub use test_push::{build_test_push_payloads, TestPushSampleValues, TEST_PUSH_SOURCE};

use crate::agent_monitor::{AgentMonitorRegistry, ProbeRoots, ProbeRootsCache, AGENT_PUSH_TOPIC};
use crate::command_path::LocalCommandEnv;
use crate::error::BusError;
use crate::hub_analytics::AnalyticsProvider;
use crate::notifications::{topic_matches, AcpRouteDeliverer, NotificationRuleEngine};
use crate::proxy::NetworkProxy;
use crate::resolvers::ResolverEngine;
use crate::schedules::{ScheduleEngine, CALIBRATION_MAX_SLEEP_MS, DEFAULT_FIRE_GRACE_MS};
use crate::webhooks::WebhookDispatcher;
use hub_contracts::bus::{BusEvent, SandboxContextResult, WidgetVerifyResult};
use hub_contracts::events::{is_hub_topic, HubEvent, HubScheduledTriggersUpdatedPayload};
use hub_store::StateStore;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::System;
use tokio::runtime::Handle;
use tokio::sync::{broadcast, Notify};
use tokio::task::JoinHandle;
use widget_pkg::WidgetPackage;

const MAX_SAMPLES_PER_TOPIC: usize = 20;

#[derive(Clone)]
pub(crate) struct SourceScheduler {
    pub(crate) resolvers: Arc<ResolverEngine>,
    pub(crate) is_hidden: Arc<AtomicBool>,
    pub(crate) visibility_notify: Arc<Notify>,
    pub(crate) poll_handles: Arc<RwLock<HashMap<String, Vec<JoinHandle<()>>>>>,
    pub(crate) runtime_handle: Arc<RwLock<Option<Handle>>>,
    pub(crate) agent_registry: Arc<RwLock<AgentMonitorRegistry>>,
    pub(crate) agent_process_system: Arc<StdMutex<System>>,
    pub(crate) system_metrics_sampler: Arc<SystemMetricsSampler>,
    pub(crate) agent_notify: Arc<Notify>,
    pub(crate) probe_roots_cache: Arc<StdMutex<ProbeRootsCache>>,
    pub(crate) probe_roots_override: Arc<RwLock<Option<ProbeRoots>>>,
    pub(crate) local_command_env_override: Arc<RwLock<Option<LocalCommandEnv>>>,
    pub(crate) local_command_timeout_override: Arc<RwLock<Option<Duration>>>,
    pub(crate) analytics_provider: Arc<RwLock<Option<Arc<dyn AnalyticsProvider>>>>,
}

#[derive(Clone)]
pub(crate) struct SandboxBrokers {
    pub(crate) verify: Arc<SandboxVerifyBroker>,
    pub(crate) context: Arc<SandboxContextBroker>,
}

#[derive(Clone)]
pub(crate) struct RouteDelivery {
    pub(crate) acp_route_deliverer: Arc<RwLock<Option<Arc<dyn AcpRouteDeliverer>>>>,
    pub(crate) acp_route_worker_started: Arc<AtomicBool>,
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<BusEvent>,
    samples: Arc<RwLock<HashMap<String, VecDeque<BusEvent>>>>,
    store: StateStore,
    proxy: NetworkProxy,
    scheduler: SourceScheduler,
    brokers: SandboxBrokers,
    notifications: NotificationRuleEngine,
    schedules: ScheduleEngine,
    webhooks: Arc<RwLock<WebhookDispatcher>>,
    webhook_worker_started: Arc<AtomicBool>,
    route_delivery: RouteDelivery,
}

impl EventBus {
    pub fn new(store: StateStore, proxy: NetworkProxy) -> Self {
        Self::with_optional_runtime_handle(store, proxy, Handle::try_current().ok())
    }

    pub fn with_runtime_handle(store: StateStore, proxy: NetworkProxy, handle: Handle) -> Self {
        Self::with_optional_runtime_handle(store, proxy, Some(handle))
    }

    fn with_optional_runtime_handle(
        store: StateStore,
        proxy: NetworkProxy,
        handle: Option<Handle>,
    ) -> Self {
        let (tx, _) = broadcast::channel(512);
        let notifications = NotificationRuleEngine::new(store.clone());
        let schedules = ScheduleEngine::new(store.clone());
        let webhooks = Arc::new(RwLock::new(WebhookDispatcher::new_infallible(
            store.clone(),
            proxy.secrets().clone(),
        )));
        if let Some(ref rt_handle) = handle {
            notifications.ensure_timer_started(rt_handle);
        }
        let verify_broker = Arc::new(SandboxVerifyBroker::new());
        let context_broker = Arc::new(SandboxContextBroker::new(
            verify_broker.shared_client_counter(),
        ));
        let bus = Self {
            tx,
            samples: Arc::new(RwLock::new(HashMap::new())),
            store,
            proxy,
            scheduler: SourceScheduler {
                resolvers: Arc::new(ResolverEngine::new()),
                is_hidden: Arc::new(AtomicBool::new(false)),
                visibility_notify: Arc::new(Notify::new()),
                poll_handles: Arc::new(RwLock::new(HashMap::new())),
                runtime_handle: Arc::new(RwLock::new(handle)),
                agent_registry: Arc::new(RwLock::new(AgentMonitorRegistry::default())),
                agent_process_system: Arc::new(StdMutex::new(System::new())),
                system_metrics_sampler: Arc::new(SystemMetricsSampler::new()),
                agent_notify: Arc::new(Notify::new()),
                probe_roots_cache: Arc::new(StdMutex::new(ProbeRootsCache::new())),
                probe_roots_override: Arc::new(RwLock::new(None)),
                local_command_env_override: Arc::new(RwLock::new(None)),
                local_command_timeout_override: Arc::new(RwLock::new(None)),
                analytics_provider: Arc::new(RwLock::new(None)),
            },
            brokers: SandboxBrokers {
                verify: verify_broker,
                context: context_broker,
            },
            notifications,
            schedules,
            webhooks,
            webhook_worker_started: Arc::new(AtomicBool::new(false)),
            route_delivery: RouteDelivery {
                acp_route_deliverer: Arc::new(RwLock::new(None)),
                acp_route_worker_started: Arc::new(AtomicBool::new(false)),
            },
        };
        bus.ensure_webhook_worker_started();
        bus
    }

    /// Attach or update the Tokio runtime handle used when scheduling sources from non-Tokio threads
    /// (such as Tauri sync commands or main-thread callbacks).
    pub fn set_runtime_handle(&self, handle: Handle) {
        self.notifications.ensure_timer_started(&handle);
        if let Ok(mut guard) = self.scheduler.runtime_handle.write() {
            *guard = Some(handle);
        }
        self.ensure_acp_route_worker_started();
        self.ensure_webhook_worker_started();
    }

    pub fn notifications(&self) -> &NotificationRuleEngine {
        &self.notifications
    }

    pub fn schedules(&self) -> &ScheduleEngine {
        &self.schedules
    }

    pub fn webhooks(&self) -> WebhookDispatcher {
        self.webhooks
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|poisoned| poisoned.into_inner().clone())
    }

    pub fn set_webhook_dispatcher(&self, dispatcher: WebhookDispatcher) {
        if let Ok(mut guard) = self.webhooks.write() {
            *guard = dispatcher;
        }
    }

    /// Start the single nearest-deadline Tokio loop driving persisted local wall-clock schedules.
    /// Idempotent across repeated calls; stays completely idle (zero wakeups) when no enabled triggers exist.
    pub fn start_schedule_scheduler(&self) {
        let Ok(handle) = self.resolve_runtime_handle() else {
            return;
        };
        if !self.schedules.claim_timer_start() {
            return;
        }
        let bus = self.clone();
        handle.spawn(async move {
            loop {
                let due_batch = bus
                    .schedules
                    .flush_due_at(ScheduleEngine::now_ms(), DEFAULT_FIRE_GRACE_MS);
                let had_fires = !due_batch.fired_events.is_empty();
                let had_updates = !due_batch.updated_triggers.is_empty();
                for (trigger, evt) in due_batch.fired_events {
                    let _ = bus.publish_schedule_fire(evt);
                    bus.publish_hub(
                        HubEvent::ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload {
                            action: "fire".to_string(),
                            trigger_id: Some(trigger.id),
                            enabled: Some(trigger.enabled),
                            updated_at: trigger.last_fired_at,
                        }),
                        "schedule:engine",
                    );
                }
                if !had_fires && had_updates {
                    bus.publish_hub(
                        HubEvent::ScheduledTriggersUpdated(HubScheduledTriggersUpdatedPayload {
                            action: "advance".to_string(),
                            ..Default::default()
                        }),
                        "schedule:engine",
                    );
                }

                match bus.schedules.next_deadline_ms() {
                    Some(deadline_ms) => {
                        let now = ScheduleEngine::now_ms();
                        let wait_ms = deadline_ms
                            .saturating_sub(now)
                            .max(0)
                            .min(CALIBRATION_MAX_SLEEP_MS as i64)
                            as u64;
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
                            _ = bus.schedules.notify_handle().notified() => {}
                        }
                    }
                    None => {
                        bus.schedules.notify_handle().notified().await;
                    }
                }
            }
        });
    }

    pub(crate) fn resolvers(&self) -> &Arc<ResolverEngine> {
        &self.scheduler.resolvers
    }

    pub(crate) fn resolve_runtime_handle(&self) -> Result<Handle, BusError> {
        if let Ok(guard) = self.scheduler.runtime_handle.read() {
            if let Some(handle) = guard.as_ref() {
                return Ok(handle.clone());
            }
        }
        Handle::try_current().map_err(|_| BusError::NoTokioRuntime)
    }

    /// Verify a Tokio runtime handle is available without spawning a task.
    pub fn ensure_runtime_handle(&self) -> Result<(), BusError> {
        self.resolve_runtime_handle().map(|_| ())
    }

    /// Spawn a background widget source task on the configured Tokio runtime handle (falling back to
    /// `Handle::try_current()` when called within a Tokio context) so callers never panic outside Tokio.
    pub fn spawn_source<F>(&self, future: F) -> Result<JoinHandle<()>, BusError>
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let handle = self.resolve_runtime_handle()?;
        Ok(handle.spawn(future))
    }

    pub fn verify_broker(&self) -> &Arc<SandboxVerifyBroker> {
        &self.brokers.verify
    }

    pub fn context_broker(&self) -> &Arc<SandboxContextBroker> {
        &self.brokers.context
    }

    pub async fn verify_in_frontend(
        &self,
        pkg: &WidgetPackage,
        sample_event: BusEvent,
        sample_state: Value,
        sample_config: Value,
        timeout_dur: Duration,
    ) -> WidgetVerifyResult {
        self.brokers
            .verify
            .verify_widget(pkg, sample_event, sample_state, sample_config, timeout_dur)
            .await
    }

    pub async fn evaluate_context_in_frontend(
        &self,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout_dur: Duration,
    ) -> SandboxContextResult {
        self.brokers
            .context
            .evaluate_context(widget_id, logic_js, state, config, timeout_dur)
            .await
    }

    pub(crate) fn store(&self) -> &StateStore {
        &self.store
    }

    pub fn proxy(&self) -> &NetworkProxy {
        &self.proxy
    }

    pub fn event_sender(&self) -> broadcast::Sender<BusEvent> {
        self.tx.clone()
    }

    pub fn set_window_hidden(&self, hidden: bool) {
        let prev = self.scheduler.is_hidden.swap(hidden, Ordering::Relaxed);
        if prev && !hidden {
            // Immediately wake any throttled pull sources and check overdue wake schedules when restored.
            self.scheduler.visibility_notify.notify_waiters();
            self.schedules.notify_wake();
        }
    }

    pub fn is_window_hidden(&self) -> bool {
        self.scheduler.is_hidden.load(Ordering::Relaxed)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BusEvent> {
        self.tx.subscribe()
    }

    pub fn now_ms() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }

    pub fn publish(
        &self,
        topic: impl Into<String>,
        payload: Value,
        source: impl Into<String>,
    ) -> BusEvent {
        let topic = topic.into();
        debug_assert!(
            !is_hub_topic(&topic),
            "system hub.* topic '{topic}' must be published via EventBus::publish_hub"
        );
        self.publish_raw(topic, payload, source.into())
    }

    pub fn publish_hub(&self, event: HubEvent, source: impl Into<String>) -> BusEvent {
        let (topic, payload) = event.into_topic_and_payload();
        self.publish_raw(topic.to_string(), payload, source.into())
    }

    /// Emit a scheduled trigger event onto the Event Bus and return `(event, matched_alerts, dispatched_acp_routes)`.
    pub fn publish_schedule_fire(&self, event: BusEvent) -> (BusEvent, usize, usize) {
        debug_assert!(
            !is_hub_topic(&event.topic),
            "scheduled trigger topic '{}' must not use reserved hub.* prefix",
            event.topic
        );
        if let Ok(mut guard) = self.samples.write() {
            let queue = guard.entry(event.topic.clone()).or_default();
            if queue.len() >= MAX_SAMPLES_PER_TOPIC {
                queue.pop_front();
            }
            queue.push_back(event.clone());
        }
        let _ = self.tx.send(event.clone());
        let (alerts, dispatches) = self.notifications.evaluate_event_full(&event);
        (event, alerts.len(), dispatches.len())
    }

    fn publish_raw(&self, topic: String, payload: Value, source: String) -> BusEvent {
        let event = BusEvent {
            topic,
            payload,
            ts: Self::now_ms(),
            source,
        };

        if event.topic == AGENT_PUSH_TOPIC {
            if let Ok(mut reg) = self.scheduler.agent_registry.write() {
                if reg.ingest_push_value(&event.payload, event.ts) {
                    self.scheduler.agent_notify.notify_waiters();
                }
            }
        }

        if let Ok(mut guard) = self.samples.write() {
            let queue = guard.entry(event.topic.clone()).or_default();
            if queue.len() >= MAX_SAMPLES_PER_TOPIC {
                queue.pop_front();
            }
            queue.push_back(event.clone());
        }

        let _ = self.tx.send(event.clone());
        self.notifications.evaluate_event(&event);
        event
    }

    pub fn latest_matching_topic_sample(&self, topic_pattern: &str) -> Option<BusEvent> {
        let Ok(guard) = self.samples.read() else {
            return None;
        };
        guard
            .iter()
            .filter(|(topic, _)| topic_matches(topic_pattern, topic))
            .filter_map(|(_, q)| q.back().cloned())
            .max_by_key(|evt| evt.ts)
    }

    pub fn list_topics(&self) -> Vec<TopicSummary> {
        let Ok(guard) = self.samples.read() else {
            return Vec::new();
        };
        let mut out: Vec<TopicSummary> = guard
            .iter()
            .map(|(topic, q)| TopicSummary {
                topic: topic.clone(),
                sample_count: q.len(),
                last_ts: q.back().map_or(0, |e| e.ts),
            })
            .collect();
        out.sort_by_key(|b| std::cmp::Reverse(b.last_ts));
        out
    }

    pub fn inspect_topic(&self, topic: &str, limit: usize) -> Vec<BusEvent> {
        let Ok(guard) = self.samples.read() else {
            return Vec::new();
        };
        let Some(queue) = guard.get(topic) else {
            return Vec::new();
        };
        queue.iter().rev().take(limit).cloned().collect()
    }
}

pub(super) fn truncate_utf8(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n...[truncated]", &input[..end])
}
