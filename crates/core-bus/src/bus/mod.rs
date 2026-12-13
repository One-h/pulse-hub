mod acp_routing;
mod actions;
mod brokers;
mod local_command;
mod secrets;
mod sources;

pub use acp_routing::{HUB_NOTIFICATION_ROUTED_TOPIC, HUB_NOTIFICATION_RULES_UPDATED_TOPIC};
pub use actions::{ActionExecutionResult, AiActionBackfillOutcome};
pub use brokers::{SandboxContextBroker, SandboxVerifyBroker};
pub use sources::effective_poll_interval;
pub use widget_pkg::TopicSummary;

use crate::acp_state::AcpLiveStore;
use crate::agent_monitor::{AgentMonitorRegistry, ProbeRoots, AGENT_PUSH_TOPIC};
use crate::command_path::LocalCommandEnv;
use crate::error::BusError;
use crate::hitl::HitlCoordinator;
use crate::notifications::{topic_matches, AcpRouteDeliverer, NotificationRuleEngine};
use crate::proxy::NetworkProxy;
use crate::resolvers::ResolverEngine;
use hub_store::StateStore;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::runtime::Handle;
use tokio::sync::{broadcast, Notify};
use tokio::task::JoinHandle;
use widget_pkg::{
    BusEvent, SandboxContextResult, WidgetPackage, WidgetVerifyResult, WorkspaceSearchHit,
    WorkspaceSearchQuery,
};

const MAX_SAMPLES_PER_TOPIC: usize = 20;

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<BusEvent>,
    samples: Arc<RwLock<HashMap<String, VecDeque<BusEvent>>>>,
    store: StateStore,
    proxy: NetworkProxy,
    pub(crate) resolvers: Arc<ResolverEngine>,
    is_hidden: Arc<AtomicBool>,
    visibility_notify: Arc<Notify>,
    poll_handles: Arc<RwLock<HashMap<String, Vec<JoinHandle<()>>>>>,
    runtime_handle: Arc<RwLock<Option<Handle>>>,
    verify_broker: Arc<SandboxVerifyBroker>,
    context_broker: Arc<SandboxContextBroker>,
    notifications: NotificationRuleEngine,
    hitl: Arc<HitlCoordinator>,
    acp_state: Arc<AcpLiveStore>,
    agent_registry: Arc<RwLock<AgentMonitorRegistry>>,
    agent_notify: Arc<Notify>,
    probe_roots_override: Arc<RwLock<Option<ProbeRoots>>>,
    local_command_env_override: Arc<RwLock<Option<LocalCommandEnv>>>,
    local_command_timeout_override: Arc<RwLock<Option<Duration>>>,
    acp_route_deliverer: Arc<RwLock<Option<Arc<dyn AcpRouteDeliverer>>>>,
    acp_route_worker_started: Arc<AtomicBool>,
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
        if let Some(ref rt_handle) = handle {
            notifications.ensure_timer_started(rt_handle);
        }
        let hitl = Arc::new(HitlCoordinator::new(store.clone(), tx.clone()));
        let acp_state = Arc::new(AcpLiveStore::new(store.clone()));
        let verify_broker = Arc::new(SandboxVerifyBroker::new());
        let context_broker = Arc::new(SandboxContextBroker::new(
            verify_broker.shared_client_counter(),
        ));
        Self {
            tx,
            samples: Arc::new(RwLock::new(HashMap::new())),
            store,
            proxy,
            resolvers: Arc::new(ResolverEngine::new()),
            is_hidden: Arc::new(AtomicBool::new(false)),
            visibility_notify: Arc::new(Notify::new()),
            poll_handles: Arc::new(RwLock::new(HashMap::new())),
            runtime_handle: Arc::new(RwLock::new(handle)),
            verify_broker,
            context_broker,
            notifications,
            hitl,
            acp_state,
            agent_registry: Arc::new(RwLock::new(AgentMonitorRegistry::default())),
            agent_notify: Arc::new(Notify::new()),
            probe_roots_override: Arc::new(RwLock::new(None)),
            local_command_env_override: Arc::new(RwLock::new(None)),
            local_command_timeout_override: Arc::new(RwLock::new(None)),
            acp_route_deliverer: Arc::new(RwLock::new(None)),
            acp_route_worker_started: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Attach or update the Tokio runtime handle used when scheduling sources from non-Tokio threads
    /// (such as Tauri sync commands or main-thread callbacks).
    pub fn set_runtime_handle(&self, handle: Handle) {
        self.notifications.ensure_timer_started(&handle);
        if let Ok(mut guard) = self.runtime_handle.write() {
            *guard = Some(handle);
        }
        self.ensure_acp_route_worker_started();
    }

    pub fn notifications(&self) -> &NotificationRuleEngine {
        &self.notifications
    }

    pub(crate) fn resolve_runtime_handle(&self) -> Result<Handle, BusError> {
        if let Ok(guard) = self.runtime_handle.read() {
            if let Some(handle) = guard.as_ref() {
                return Ok(handle.clone());
            }
        }
        Handle::try_current().map_err(|_| BusError::NoTokioRuntime)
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
        &self.verify_broker
    }

    pub fn context_broker(&self) -> &Arc<SandboxContextBroker> {
        &self.context_broker
    }

    pub fn hitl(&self) -> &Arc<HitlCoordinator> {
        &self.hitl
    }

    pub fn acp_state(&self) -> &Arc<AcpLiveStore> {
        &self.acp_state
    }

    pub async fn verify_in_frontend(
        &self,
        pkg: &WidgetPackage,
        sample_event: BusEvent,
        sample_state: Value,
        sample_config: Value,
        timeout_dur: Duration,
    ) -> WidgetVerifyResult {
        self.verify_broker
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
        self.context_broker
            .evaluate_context(widget_id, logic_js, state, config, timeout_dur)
            .await
    }

    pub fn store(&self) -> &StateStore {
        &self.store
    }

    pub fn proxy(&self) -> &NetworkProxy {
        &self.proxy
    }

    pub fn set_window_hidden(&self, hidden: bool) {
        let prev = self.is_hidden.swap(hidden, Ordering::Relaxed);
        if prev && !hidden {
            // Immediately wake any throttled pull sources when restored from tray.
            self.visibility_notify.notify_waiters();
        }
    }

    pub fn is_window_hidden(&self) -> bool {
        self.is_hidden.load(Ordering::Relaxed)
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
        let event = BusEvent {
            topic: topic.into(),
            payload,
            ts: Self::now_ms(),
            source: source.into(),
        };

        if event.topic == AGENT_PUSH_TOPIC {
            if let Ok(mut reg) = self.agent_registry.write() {
                if reg.ingest_push_value(&event.payload, event.ts) {
                    self.agent_notify.notify_waiters();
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

    pub fn search_workspace_content(
        &self,
        query: &WorkspaceSearchQuery,
    ) -> Result<Vec<WorkspaceSearchHit>, BusError> {
        let secrets = self.collect_all_secret_plaintexts();
        Ok(self.store.search_workspace_content(query, &secrets)?)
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
