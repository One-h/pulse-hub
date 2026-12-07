use crate::acp_state::AcpLiveStore;
use crate::agent_monitor::{
    collect_agent_snapshot, collect_process_snapshot, sanitize_label, AgentMonitorRegistry,
    AgentMonitorSnapshot, AgentTaskState, ProbeRoots, ACP_SESSION_STATUS_TOPIC, AGENT_PUSH_TOPIC,
};
use crate::command_path::{is_resolved_command_forbidden_shell, LocalCommandEnv};
use crate::error::BusError;
use crate::hitl::HitlCoordinator;
use crate::notifications::{topic_matches, AcpRouteDeliverer, NotificationRuleEngine};
use crate::privacy::redact_sensitive_string;
use crate::proxy::NetworkProxy;
use crate::store::StateStore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::System;
use tokio::process::Command;
use tokio::runtime::Handle;
use tokio::sync::{broadcast, oneshot, Mutex as AsyncMutex, Notify};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};
use uuid::Uuid;
pub use widget_pkg::TopicSummary;
use widget_pkg::{
    derive_default_acp_title, extract_cwd_basename, is_secret_config_field,
    missing_required_config_keys, parse_template_tokens, resolve_command_args,
    resolve_effective_config, resolve_source_interval_sec, resolve_source_url,
    validate_ai_result_target, validate_bus_publish_topic, validate_config_values,
    validate_local_command, AcpRouteDispatchEvent, AcpRouteStatus, AcpSessionStatus, ActionSpec,
    AiResultTarget, ArtifactLiveStatus, BusEvent, DataSourceSpec, SandboxContextRequest,
    SandboxContextResult, SandboxVerifyRequest, TemplateToken, WidgetConfigRecord, WidgetPackage,
    WidgetVerifyResult, DEFAULT_LOCAL_COMMAND_TIMEOUT_SEC, MAX_LOCAL_COMMAND_TIMEOUT_SEC,
    MIN_AGENT_MONITOR_INTERVAL_MS,
};

pub const HUB_NOTIFICATION_ROUTED_TOPIC: &str = "hub.notification.routed";
pub const HUB_NOTIFICATION_RULES_UPDATED_TOPIC: &str = "hub.notification.rules.updated";

const MAX_SAMPLES_PER_TOPIC: usize = 20;
const HIDDEN_THROTTLE_MULTIPLIER: u32 = 4;

/// Compute the effective poll interval: throttles non-high-priority sources 4x when hidden in tray.
pub fn effective_poll_interval(
    base_interval: Duration,
    window_hidden: bool,
    priority: Option<&str>,
) -> Duration {
    let is_high = priority == Some("high");
    if window_hidden && !is_high {
        base_interval * HIDDEN_THROTTLE_MULTIPLIER
    } else {
        base_interval
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionExecutionResult {
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub status: u16,
    pub ok: bool,
    pub response: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiActionBackfillOutcome {
    pub backfilled_state: Option<Value>,
    pub published_event: Option<BusEvent>,
}

/// Bridges live `widget_verify` execution requests from Rust to connected frontend WebSocket
/// clients and awaits their 1-frame Worker sandbox result.
pub struct SandboxVerifyBroker {
    req_tx: broadcast::Sender<SandboxVerifyRequest>,
    pending: AsyncMutex<HashMap<String, oneshot::Sender<WidgetVerifyResult>>>,
    connected_clients: Arc<AtomicUsize>,
}

impl SandboxVerifyBroker {
    pub fn new() -> Self {
        Self::with_client_counter(Arc::new(AtomicUsize::new(0)))
    }

    pub fn with_client_counter(connected_clients: Arc<AtomicUsize>) -> Self {
        let (req_tx, _) = broadcast::channel(64);
        Self {
            req_tx,
            pending: AsyncMutex::new(HashMap::new()),
            connected_clients,
        }
    }

    pub fn shared_client_counter(&self) -> Arc<AtomicUsize> {
        self.connected_clients.clone()
    }

    pub fn subscribe_requests(&self) -> broadcast::Receiver<SandboxVerifyRequest> {
        self.req_tx.subscribe()
    }

    pub fn increment_clients(&self) {
        self.connected_clients.fetch_add(1, Ordering::SeqCst);
    }

    pub fn decrement_clients(&self) {
        let mut current = self.connected_clients.load(Ordering::SeqCst);
        while current > 0 {
            match self.connected_clients.compare_exchange_weak(
                current,
                current - 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(next) => current = next,
            }
        }
    }

    pub fn connected_client_count(&self) -> usize {
        self.connected_clients.load(Ordering::SeqCst)
    }

    pub async fn complete_request(&self, request_id: &str, result: WidgetVerifyResult) {
        if let Some(tx) = self.pending.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }

    pub async fn verify_widget(
        &self,
        pkg: &WidgetPackage,
        sample_event: BusEvent,
        sample_state: Value,
        sample_config: Value,
        timeout_dur: Duration,
    ) -> WidgetVerifyResult {
        if self.connected_client_count() == 0 {
            return WidgetVerifyResult::failure(
                pkg.manifest.id.clone(),
                true,
                false,
                0.0,
                "frontend Worker sandbox is not connected over WebSocket",
            );
        }

        let request_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(request_id.clone(), tx);

        let req = SandboxVerifyRequest {
            request_id: request_id.clone(),
            package: pkg.clone(),
            sample_event,
            sample_state,
            sample_config,
        };
        let _ = self.req_tx.send(req);

        match tokio::time::timeout(timeout_dur, rx).await {
            Ok(Ok(mut result)) => {
                if result.id.is_empty() {
                    result.id = pkg.manifest.id.clone();
                }
                result.static_passed = true;
                result.valid = result.passed;
                result.within_frame_budget = result.frame_duration_ms <= 8.0;
                result
            }
            Ok(Err(_)) | Err(_) => {
                self.pending.lock().await.remove(&request_id);
                WidgetVerifyResult::failure(
                    pkg.manifest.id.clone(),
                    true,
                    false,
                    0.0,
                    format!(
                        "frontend Worker sandbox verification timed out after {}ms",
                        timeout_dur.as_millis()
                    ),
                )
            }
        }
    }
}

impl Default for SandboxVerifyBroker {
    fn default() -> Self {
        Self::new()
    }
}

/// Bridges live `toContext(state, config)` execution requests from Rust to connected frontend
/// WebSocket clients and awaits their isolated Worker sandbox result.
pub struct SandboxContextBroker {
    req_tx: broadcast::Sender<SandboxContextRequest>,
    pending: AsyncMutex<HashMap<String, oneshot::Sender<SandboxContextResult>>>,
    connected_clients: Arc<AtomicUsize>,
}

impl SandboxContextBroker {
    pub fn new(connected_clients: Arc<AtomicUsize>) -> Self {
        let (req_tx, _) = broadcast::channel(128);
        Self {
            req_tx,
            pending: AsyncMutex::new(HashMap::new()),
            connected_clients,
        }
    }

    pub fn subscribe_requests(&self) -> broadcast::Receiver<SandboxContextRequest> {
        self.req_tx.subscribe()
    }

    pub fn connected_client_count(&self) -> usize {
        self.connected_clients.load(Ordering::SeqCst)
    }

    pub async fn complete_request(&self, request_id: &str, result: SandboxContextResult) {
        if let Some(tx) = self.pending.lock().await.remove(request_id) {
            let _ = tx.send(result);
        }
    }

    pub async fn evaluate_context(
        &self,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout_dur: Duration,
    ) -> SandboxContextResult {
        if self.connected_client_count() == 0 {
            return SandboxContextResult {
                ok: false,
                has_to_context: false,
                context: None,
                error: Some("frontend Worker sandbox is not connected over WebSocket".into()),
                duration_ms: 0.0,
            };
        }

        let request_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(request_id.clone(), tx);

        let req = SandboxContextRequest {
            request_id: request_id.clone(),
            widget_id: widget_id.to_string(),
            logic_js: logic_js.to_string(),
            state,
            config,
        };
        let _ = self.req_tx.send(req);

        match tokio::time::timeout(timeout_dur, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) | Err(_) => {
                self.pending.lock().await.remove(&request_id);
                SandboxContextResult {
                    ok: false,
                    has_to_context: false,
                    context: None,
                    error: Some(format!(
                        "frontend Worker toContext timed out after {}ms",
                        timeout_dur.as_millis()
                    )),
                    duration_ms: timeout_dur.as_secs_f64() * 1000.0,
                }
            }
        }
    }
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<BusEvent>,
    samples: Arc<RwLock<HashMap<String, VecDeque<BusEvent>>>>,
    store: StateStore,
    proxy: NetworkProxy,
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

    /// Attach the generic ACP session delivery sink used by rule `routeToAcpSession` actions.
    pub fn set_acp_route_deliverer(&self, deliverer: Arc<dyn AcpRouteDeliverer>) {
        if let Ok(mut guard) = self.acp_route_deliverer.write() {
            *guard = Some(deliverer);
        }
        self.ensure_acp_route_worker_started();
    }

    fn ensure_acp_route_worker_started(&self) {
        let has_deliverer = self
            .acp_route_deliverer
            .read()
            .ok()
            .is_some_and(|g| g.is_some());
        if !has_deliverer {
            return;
        }
        let handle = self
            .runtime_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
            .or_else(|| Handle::try_current().ok());
        let Some(rt_handle) = handle else {
            return;
        };
        if self
            .acp_route_worker_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        // Subscribe before spawning so dispatches triggered immediately after attach are preserved.
        let mut rx = self.notifications.subscribe_route_dispatches();
        let bus = self.clone();
        let worker_handle = rt_handle.clone();
        rt_handle.spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(dispatch) => {
                        let bus_clone = bus.clone();
                        worker_handle.spawn(async move {
                            bus_clone.execute_acp_route_dispatch(dispatch).await;
                        });
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    async fn execute_acp_route_dispatch(&self, dispatch: AcpRouteDispatchEvent) {
        let deliverer = self.acp_route_deliverer.read().ok().and_then(|g| g.clone());
        let Some(deliverer) = deliverer else {
            self.notifications.record_acp_routing_outcome(
                &dispatch.history_id,
                AcpRouteStatus::Failed,
                Some("ACP session deliverer is unavailable"),
                None,
            );
            return;
        };

        match deliverer.deliver_routed_prompt(&dispatch).await {
            Ok(outcome) => {
                self.notifications.record_acp_routing_outcome(
                    &dispatch.history_id,
                    AcpRouteStatus::Delivered,
                    None,
                    outcome.target_session_label.as_deref(),
                );
                self.publish(
                    HUB_NOTIFICATION_ROUTED_TOPIC,
                    json!({
                        "historyId": dispatch.history_id,
                        "ruleId": dispatch.rule_id,
                        "ruleName": dispatch.rule_name,
                        "topic": dispatch.topic,
                        "sourceWidgetId": dispatch.source_widget_id,
                        "targetSessionId": dispatch.target_session_id,
                        "targetSessionLabel": outcome.target_session_label,
                        "isTest": dispatch.is_test,
                        "routedAt": dispatch.routed_at,
                    }),
                    format!("rule:{}", dispatch.rule_id),
                );
            }
            Err(err) => {
                let msg = err.to_string();
                warn!(
                    rule_id = %dispatch.rule_id,
                    target_session_id = %dispatch.target_session_id,
                    error = %msg,
                    "failed to deliver routed rule event to ACP session"
                );
                self.notifications.record_acp_routing_outcome(
                    &dispatch.history_id,
                    AcpRouteStatus::Failed,
                    Some(&msg),
                    None,
                );
            }
        }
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

    pub fn set_agent_probe_roots_for_test(&self, roots: Option<ProbeRoots>) {
        if let Ok(mut guard) = self.probe_roots_override.write() {
            *guard = roots;
        }
    }

    pub fn set_local_command_env_for_test(&self, env: Option<LocalCommandEnv>) {
        if let Ok(mut guard) = self.local_command_env_override.write() {
            *guard = env;
        }
    }

    pub fn set_local_command_timeout_for_test(&self, timeout: Option<Duration>) {
        if let Ok(mut guard) = self.local_command_timeout_override.write() {
            *guard = timeout;
        }
    }

    fn resolve_local_command_env(&self) -> LocalCommandEnv {
        self.local_command_env_override
            .read()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(LocalCommandEnv::from_system)
    }

    fn resolve_local_command_timeout(&self, source_timeout_sec: Option<u64>) -> Duration {
        if let Some(override_dur) = self
            .local_command_timeout_override
            .read()
            .ok()
            .and_then(|g| *g)
        {
            return override_dur;
        }
        let secs = source_timeout_sec
            .unwrap_or(DEFAULT_LOCAL_COMMAND_TIMEOUT_SEC)
            .clamp(1, MAX_LOCAL_COMMAND_TIMEOUT_SEC);
        Duration::from_secs(secs)
    }

    pub fn update_in_app_acp_session(
        &self,
        engine_hint: &str,
        session_id: &str,
        status: AgentTaskState,
        label: Option<&str>,
    ) {
        if let Ok(mut guard) = self.agent_registry.write() {
            guard.update_in_app_acp(engine_hint, session_id, status, label, Self::now_ms());
        }
        self.agent_notify.notify_waiters();
    }

    pub fn remove_in_app_acp_session(&self, engine_hint: &str, session_id: &str) {
        if let Ok(mut guard) = self.agent_registry.write() {
            guard.remove_in_app_acp(engine_hint, session_id);
        }
        self.agent_notify.notify_waiters();
    }

    pub fn clear_in_app_acp_sessions(&self) {
        if let Ok(mut guard) = self.agent_registry.write() {
            guard.clear_in_app_acp();
        }
        self.agent_notify.notify_waiters();
    }

    pub fn publish_acp_session_status(
        &self,
        session_id: &str,
        engine: &str,
        cwd: &str,
        title: &str,
        status: AcpSessionStatus,
        error_message: Option<&str>,
    ) {
        let task_state = match status {
            AcpSessionStatus::Idle => AgentTaskState::Idle,
            AcpSessionStatus::Running => AgentTaskState::Running,
            AcpSessionStatus::Waiting => AgentTaskState::Waiting,
            AcpSessionStatus::Done | AcpSessionStatus::Error => AgentTaskState::Done,
        };
        let fallback = derive_default_acp_title(engine, cwd);
        let label = sanitize_label(Some(title), &fallback);
        self.update_in_app_acp_session(engine, session_id, task_state, Some(&label));

        let cwd_name = extract_cwd_basename(cwd);
        let now_ms = Self::now_ms();
        let mut payload = json!({
            "sessionId": session_id,
            "engine": engine,
            "cwd": cwd,
            "cwdName": cwd_name,
            "title": label,
            "status": status.as_str(),
            "label": label,
            "updatedAt": now_ms,
        });
        if let Some(err) = error_message.filter(|s| !s.trim().is_empty()) {
            let safe_err = sanitize_label(Some(err), "ACP session error");
            payload["error"] = json!(safe_err);
        }
        self.publish(
            ACP_SESSION_STATUS_TOPIC,
            payload,
            format!("acp:{session_id}"),
        );
    }

    pub fn collect_agent_monitor_snapshot(
        &self,
        engines: &[String],
        stale_ttl_sec: Option<u64>,
    ) -> AgentMonitorSnapshot {
        let custom_roots = self
            .probe_roots_override
            .read()
            .ok()
            .and_then(|g| g.clone());
        let (roots, procs) = match custom_roots {
            Some(r) => (r, Default::default()),
            None => (ProbeRoots::detect_from_system(), collect_process_snapshot()),
        };
        let now_ms = Self::now_ms();
        if let Ok(mut reg) = self.agent_registry.write() {
            collect_agent_snapshot(&mut reg, engines, stale_ttl_sec, &roots, &procs, now_ms)
        } else {
            let mut empty = AgentMonitorRegistry::default();
            collect_agent_snapshot(&mut empty, engines, stale_ttl_sec, &roots, &procs, now_ms)
        }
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

    pub fn is_widget_ai_readable(&self, pkg: &WidgetPackage) -> Result<bool, BusError> {
        if let Some(override_flag) = self.store.get_widget_ai_readable(&pkg.manifest.id)? {
            return Ok(override_flag);
        }
        if !pkg.manifest.allow_ai_read {
            return Ok(false);
        }
        if let Some(cfg_rec) = self.store.get_widget_config(&pkg.manifest.id)? {
            if let Some(obj) = cfg_rec.config.as_object() {
                if obj.get("allowAiRead").and_then(Value::as_bool) == Some(false)
                    || obj.get("allowExternalAiRead").and_then(Value::as_bool) == Some(false)
                {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    pub fn set_widget_ai_readable(
        &self,
        widget_id: &str,
        allow_ai_read: bool,
    ) -> Result<bool, BusError> {
        if self.store.get_widget(widget_id)?.is_none() {
            return Err(BusError::WidgetNotFound(widget_id.to_string()));
        }
        self.store
            .set_widget_ai_readable(widget_id, allow_ai_read, Self::now_ms())?;
        Ok(allow_ai_read)
    }

    pub fn collect_widget_secret_plaintexts(
        &self,
        pkg: &WidgetPackage,
        raw_config: Option<&Value>,
    ) -> Vec<String> {
        let mut key_names = self.store.list_secret_keys().unwrap_or_default();

        for src in &pkg.manifest.sources {
            for hdr_val in src.headers.values() {
                if let Ok(tokens) = parse_template_tokens(hdr_val) {
                    for tok in tokens {
                        if let TemplateToken::Secret(name) = tok {
                            key_names.push(name);
                        }
                    }
                }
            }
        }

        for action in &pkg.manifest.actions {
            for hdr_val in action.headers.values() {
                if let Ok(tokens) = parse_template_tokens(hdr_val) {
                    for tok in tokens {
                        if let TemplateToken::Secret(name) = tok {
                            key_names.push(name);
                        }
                    }
                }
            }
        }

        if let Some(Value::Object(cfg_map)) = raw_config {
            for (k, v) in cfg_map {
                if is_secret_config_field(&pkg.manifest.config_schema, k) {
                    if let Some(name) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        key_names.push(name.to_string());
                    }
                }
            }
        }

        key_names.sort();
        key_names.dedup();

        let mut plaintexts = Vec::new();
        for key_name in key_names {
            if let Ok(Some(secret)) = self.proxy.secrets().get_secret(&key_name) {
                if secret.len() >= 4 && !plaintexts.contains(&secret) {
                    plaintexts.push(secret);
                }
            }
        }
        plaintexts
    }

    pub fn collect_all_secret_plaintexts(&self) -> Vec<String> {
        let mut plaintexts = Vec::new();
        for key_name in self.store.list_secret_keys().unwrap_or_default() {
            if let Ok(Some(secret)) = self.proxy.secrets().get_secret(&key_name) {
                if secret.len() >= 4 && !plaintexts.contains(&secret) {
                    plaintexts.push(secret);
                }
            }
        }
        plaintexts
    }

    pub fn load_effective_config_map(
        &self,
        pkg: &WidgetPackage,
    ) -> Result<Map<String, Value>, BusError> {
        self.load_effective_config(pkg)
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

    async fn sleep_for_poll(&self, base_interval: Duration, priority: Option<&str>) {
        self.sleep_for_poll_with_pause(base_interval, priority, false)
            .await;
    }

    async fn sleep_for_poll_with_pause(
        &self,
        base_interval: Duration,
        priority: Option<&str>,
        pause_when_hidden: bool,
    ) {
        if pause_when_hidden && priority != Some("high") {
            if self.is_window_hidden() {
                while self.is_window_hidden() {
                    self.visibility_notify.notified().await;
                }
                return;
            }
            tokio::select! {
                _ = tokio::time::sleep(base_interval) => {},
                _ = self.visibility_notify.notified() => {},
            }
            while self.is_window_hidden() {
                self.visibility_notify.notified().await;
            }
            return;
        }
        let interval = effective_poll_interval(base_interval, self.is_window_hidden(), priority);
        if self.is_window_hidden() && priority != Some("high") {
            tokio::select! {
                _ = tokio::time::sleep(interval) => {},
                _ = self.visibility_notify.notified() => {},
            }
        } else {
            tokio::time::sleep(interval).await;
        }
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

    pub fn load_effective_config(
        &self,
        pkg: &WidgetPackage,
    ) -> Result<Map<String, Value>, BusError> {
        let saved = self.store.get_widget_config(&pkg.manifest.id)?;
        Ok(resolve_effective_config(
            &pkg.manifest.config_schema,
            saved.as_ref().map(|r| &r.config),
        ))
    }

    fn has_missing_required_config(
        &self,
        pkg: &WidgetPackage,
        effective: &Map<String, Value>,
    ) -> Result<Vec<String>, BusError> {
        let mut missing = missing_required_config_keys(&pkg.manifest.config_schema, effective);
        if let Some(req) = pkg
            .manifest
            .config_schema
            .get("required")
            .and_then(Value::as_array)
        {
            for item in req {
                let Some(key) = item.as_str() else {
                    continue;
                };
                if missing.iter().any(|m| m == key) {
                    continue;
                }
                if is_secret_config_field(&pkg.manifest.config_schema, key) {
                    let Some(secret_name) = effective
                        .get(key)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    else {
                        missing.push(key.to_string());
                        continue;
                    };
                    if self.proxy.secrets().get_secret(secret_name)?.is_none() {
                        missing.push(key.to_string());
                    }
                }
            }
        }
        Ok(missing)
    }

    /// Persist and validate widget configuration, then immediately hot-restart the widget's
    /// scheduled data sources so `{{config:<key>}}` updates take effect right away.
    pub fn update_widget_config(
        &self,
        widget_id: &str,
        config: Value,
    ) -> Result<WidgetConfigRecord, BusError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let normalized = validate_config_values(&pkg.manifest.config_schema, &config)?;
        let effective = resolve_effective_config(
            &pkg.manifest.config_schema,
            Some(&Value::Object(normalized.clone())),
        );

        for (key, val) in &effective {
            if is_secret_config_field(&pkg.manifest.config_schema, key) {
                if let Some(secret_name) = val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if self.proxy.secrets().get_secret(secret_name)?.is_none() {
                        return Err(BusError::SecretNotFound(secret_name.to_string()));
                    }
                }
            }
        }

        let config_val = Value::Object(normalized);
        let now = Self::now_ms();
        self.store.save_widget_config(widget_id, &config_val, now)?;
        self.schedule_widget_sources(&pkg)?;

        Ok(WidgetConfigRecord {
            widget_id: widget_id.to_string(),
            config: config_val,
            updated_at: now,
        })
    }

    /// Register or refresh all declarative `http_poll`, `system_metrics`, and `local_command` sources for a widget.
    pub fn schedule_widget_sources(&self, pkg: &WidgetPackage) -> Result<(), BusError> {
        pkg.validate()?;
        // Defense in depth: never start background sources for static or pending_approval artifacts.
        if pkg
            .manifest
            .artifact
            .as_ref()
            .is_some_and(|a| a.live_status != ArtifactLiveStatus::Active)
        {
            self.stop_widget_sources(&pkg.manifest.id);
            return Ok(());
        }
        let pause_when_hidden = pkg.manifest.artifact.is_some();
        if !pkg.manifest.sources.is_empty() {
            let _ = self.resolve_runtime_handle()?;
        }
        self.stop_widget_sources(&pkg.manifest.id);

        let effective_config = self.load_effective_config(pkg)?;
        let missing_required = self.has_missing_required_config(pkg, &effective_config)?;
        if !missing_required.is_empty() {
            info!(
                widget_id = %pkg.manifest.id,
                missing = ?missing_required,
                "widget has unconfigured required fields; data sources paused until setup completes"
            );
            return Ok(());
        }

        let resolve_interval_secs = |src: &DataSourceSpec| -> Option<u64> {
            match resolve_source_interval_sec(
                &src.interval_sec,
                &pkg.manifest.config_schema,
                &effective_config,
            ) {
                Ok(secs) => Some(secs.max(1)),
                Err(err) => {
                    warn!(
                        widget_id = %pkg.manifest.id,
                        source_id = %src.id,
                        error = %err,
                        "skipping source because intervalSec template could not be resolved"
                    );
                    None
                }
            }
        };

        let mut handles = Vec::new();
        for src in &pkg.manifest.sources {
            let bus = self.clone();
            let source = src.clone();
            let widget_id = pkg.manifest.id.clone();

            match src.source_type.as_str() {
                "http_poll" => {
                    let Some(interval_secs) = resolve_interval_secs(src) else {
                        continue;
                    };
                    let permissions = pkg.manifest.permissions.clone();
                    let config_schema = pkg.manifest.config_schema.clone();
                    let config_snapshot = effective_config.clone();

                    if let Err(err) = resolve_source_url(
                        &source.url,
                        &permissions,
                        &config_schema,
                        &config_snapshot,
                    ) {
                        warn!(
                            widget_id = %widget_id,
                            source_id = %source.id,
                            error = %err,
                            "skipping http_poll source due to unresolved or disallowed URL config"
                        );
                        continue;
                    }

                    let mut header_config_ready = true;
                    for hdr_val in source.headers.values() {
                        match parse_template_tokens(hdr_val) {
                            Ok(tokens) => {
                                for tok in tokens {
                                    match tok {
                                        TemplateToken::Config(k) => {
                                            if !config_snapshot.contains_key(&k) {
                                                warn!(
                                                    widget_id = %widget_id,
                                                    source_id = %source.id,
                                                    config_key = %k,
                                                    "skipping http_poll source due to missing header config key"
                                                );
                                                header_config_ready = false;
                                                break;
                                            }
                                            if is_secret_config_field(&config_schema, &k) {
                                                let secret_name = config_snapshot
                                                    .get(&k)
                                                    .and_then(Value::as_str)
                                                    .map(str::trim)
                                                    .unwrap_or_default();
                                                if secret_name.is_empty()
                                                    || self
                                                        .proxy
                                                        .secrets()
                                                        .get_secret(secret_name)?
                                                        .is_none()
                                                {
                                                    warn!(
                                                        widget_id = %widget_id,
                                                        source_id = %source.id,
                                                        config_key = %k,
                                                        "skipping http_poll source because bound secret is not present"
                                                    );
                                                    header_config_ready = false;
                                                    break;
                                                }
                                            }
                                        }
                                        TemplateToken::SecretFromConfig(k) => {
                                            let secret_name = config_snapshot
                                                .get(&k)
                                                .and_then(Value::as_str)
                                                .map(str::trim)
                                                .unwrap_or_default();
                                            if secret_name.is_empty()
                                                || self
                                                    .proxy
                                                    .secrets()
                                                    .get_secret(secret_name)?
                                                    .is_none()
                                            {
                                                warn!(
                                                    widget_id = %widget_id,
                                                    source_id = %source.id,
                                                    config_key = %k,
                                                    "skipping http_poll source because nested secret config is missing"
                                                );
                                                header_config_ready = false;
                                                break;
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                            }
                            Err(err) => {
                                warn!(widget_id = %widget_id, source_id = %source.id, error = %err, "invalid header template");
                                header_config_ready = false;
                            }
                        }
                        if !header_config_ready {
                            break;
                        }
                    }
                    if !header_config_ready {
                        continue;
                    }

                    let handle = self.spawn_source(async move {
                        let base_interval = Duration::from_secs(interval_secs);
                        loop {
                            match bus
                                .proxy
                                .fetch_json_with_config(
                                    &source.url,
                                    &source.method,
                                    &source.headers,
                                    None,
                                    &permissions,
                                    &config_schema,
                                    &config_snapshot,
                                )
                                .await
                            {
                                Ok(payload) => {
                                    debug!(widget_id = %widget_id, source_id = %source.id, topic = %source.topic, "pull source succeeded");
                                    bus.publish(
                                        source.topic.clone(),
                                        payload,
                                        format!("pull:{}:{}", widget_id, source.id),
                                    );
                                }
                                Err(err) => {
                                    warn!(widget_id = %widget_id, source_id = %source.id, error = %err, "pull source failed");
                                }
                            }

                            bus.sleep_for_poll_with_pause(
                                base_interval,
                                source.priority.as_deref(),
                                pause_when_hidden,
                            )
                            .await;
                        }
                    })?;
                    handles.push(handle);
                }
                "system_metrics" => {
                    let Some(interval_secs) = resolve_interval_secs(src) else {
                        continue;
                    };
                    let handle = self.spawn_source(async move {
                        let base_interval = Duration::from_secs(interval_secs);
                        let mut sys = System::new();
                        let want_cpu = source.metrics.iter().any(|m| m == "cpu");
                        let want_mem = source.metrics.iter().any(|m| m == "memory");
                        if want_cpu {
                            sys.refresh_cpu_usage();
                            tokio::time::sleep(Duration::from_millis(200)).await;
                        }
                        loop {
                            let mut map = serde_json::Map::new();
                            if want_cpu {
                                sys.refresh_cpu_usage();
                                let cpu = (sys.global_cpu_usage() * 10.0).round() / 10.0;
                                map.insert("cpuPercent".into(), json!(cpu));
                                map.insert("value".into(), json!(cpu));
                                map.insert("cpuCores".into(), json!(sys.cpus().len()));
                            }
                            if want_mem {
                                sys.refresh_memory();
                                let total_mb = sys.total_memory() / (1024 * 1024);
                                let used_mb = sys.used_memory() / (1024 * 1024);
                                let mem_pct = if total_mb > 0 {
                                    ((used_mb as f64 / total_mb as f64) * 1000.0).round() / 10.0
                                } else {
                                    0.0
                                };
                                map.insert("memoryUsedMb".into(), json!(used_mb));
                                map.insert("memoryTotalMb".into(), json!(total_mb));
                                map.insert("memoryPercent".into(), json!(mem_pct));
                            }
                            map.insert("status".into(), json!("ok"));

                            bus.publish(
                                source.topic.clone(),
                                Value::Object(map),
                                format!("system:{}:{}", widget_id, source.id),
                            );

                            bus.sleep_for_poll(base_interval, source.priority.as_deref())
                                .await;
                        }
                    })?;
                    handles.push(handle);
                }
                "local_command" => {
                    let Some(interval_secs) = resolve_interval_secs(src) else {
                        continue;
                    };
                    let permissions = pkg.manifest.permissions.clone();
                    let Some(cmd_name) = source.command.clone() else {
                        continue;
                    };
                    let resolved_args = match resolve_command_args(
                        &source.args,
                        &pkg.manifest.config_schema,
                        &effective_config,
                    ) {
                        Ok(args) => args,
                        Err(err) => {
                            warn!(
                                widget_id = %widget_id,
                                source_id = %source.id,
                                error = %err,
                                "skipping local_command source due to unresolved or disallowed args config"
                            );
                            continue;
                        }
                    };
                    let handle = self.spawn_source(async move {
                        let base_interval = Duration::from_secs(interval_secs);
                        let event_source = format!("cmd:{}:{}", widget_id, source.id);
                        loop {
                            if let Err(err) = validate_local_command(&cmd_name, &permissions) {
                                let safe_err = sanitize_command_error(&err.to_string());
                                warn!(
                                    widget_id = %widget_id,
                                    source_id = %source.id,
                                    command = %cmd_name,
                                    error = %safe_err,
                                    "blocked local_command"
                                );
                                bus.publish(
                                    source.topic.clone(),
                                    json!({
                                        "status": "error",
                                        "error": safe_err,
                                        "errorKind": "permission_denied",
                                        "command": cmd_name,
                                        "exitCode": -1,
                                        "timedOut": false,
                                        "stdout": ""
                                    }),
                                    event_source.clone(),
                                );
                                break;
                            }

                            let resolved = bus
                                .resolve_local_command_env()
                                .resolve_executable(&cmd_name);
                            if is_resolved_command_forbidden_shell(&resolved.program) {
                                let safe_err = format!(
                                    "blocked local_command '{cmd_name}': resolved target is a forbidden shell"
                                );
                                warn!(
                                    widget_id = %widget_id,
                                    source_id = %source.id,
                                    command = %cmd_name,
                                    "blocked local_command resolving to forbidden shell"
                                );
                                bus.publish(
                                    source.topic.clone(),
                                    json!({
                                        "status": "error",
                                        "error": safe_err,
                                        "errorKind": "permission_denied",
                                        "command": cmd_name,
                                        "exitCode": -1,
                                        "timedOut": false,
                                        "stdout": ""
                                    }),
                                    event_source.clone(),
                                );
                                break;
                            }

                            let command_timeout =
                                bus.resolve_local_command_timeout(source.timeout_sec);
                            let mut cmd = Command::new(&resolved.program);
                            if let Some(ref path_env) = resolved.path_env {
                                cmd.env("PATH", path_env);
                            }
                            cmd.args(&resolved_args)
                                .stdin(Stdio::null())
                                .stdout(Stdio::piped())
                                .stderr(Stdio::piped())
                                .kill_on_drop(true);

                            match tokio::time::timeout(command_timeout, cmd.output()).await {
                                Ok(Ok(output)) => {
                                    let stdout = String::from_utf8_lossy(&output.stdout)
                                        .trim_end()
                                        .to_string();
                                    let stderr_raw = String::from_utf8_lossy(&output.stderr)
                                        .trim_end()
                                        .to_string();
                                    let code = output.status.code().unwrap_or(-1);
                                    let payload = serde_json::from_str::<Value>(&stdout)
                                        .unwrap_or_else(|_| {
                                            let mut obj = Map::new();
                                            obj.insert("stdout".into(), json!(stdout));
                                            obj.insert("exitCode".into(), json!(code));
                                            obj.insert(
                                                "status".into(),
                                                json!(if output.status.success() {
                                                    "ok"
                                                } else {
                                                    "error"
                                                }),
                                            );
                                            if !output.status.success() {
                                                obj.insert("timedOut".into(), json!(false));
                                                let safe_stderr =
                                                    sanitize_command_error(&stderr_raw);
                                                if !safe_stderr.is_empty() {
                                                    obj.insert(
                                                        "stderr".into(),
                                                        json!(safe_stderr),
                                                    );
                                                    obj.insert(
                                                        "error".into(),
                                                        json!(safe_stderr),
                                                    );
                                                }
                                            }
                                            Value::Object(obj)
                                        });
                                    bus.publish(
                                        source.topic.clone(),
                                        payload,
                                        event_source.clone(),
                                    );
                                }
                                Ok(Err(err)) => {
                                    let error_kind = classify_io_error_kind(err.kind());
                                    let safe_error = sanitize_command_error(&format!(
                                        "failed to execute '{cmd_name}': {err}"
                                    ));
                                    warn!(
                                        widget_id = %widget_id,
                                        source_id = %source.id,
                                        command = %cmd_name,
                                        error_kind = %error_kind,
                                        error = %safe_error,
                                        "local_command failed to start"
                                    );
                                    bus.publish(
                                        source.topic.clone(),
                                        json!({
                                            "status": "error",
                                            "error": safe_error,
                                            "errorKind": error_kind,
                                            "command": cmd_name,
                                            "exitCode": -1,
                                            "timedOut": false,
                                            "stdout": ""
                                        }),
                                        event_source.clone(),
                                    );
                                }
                                Err(_) => {
                                    let error_msg = format_command_timeout_error(
                                        &cmd_name,
                                        command_timeout,
                                    );
                                    warn!(
                                        widget_id = %widget_id,
                                        source_id = %source.id,
                                        command = %cmd_name,
                                        timeout_ms = command_timeout.as_millis() as u64,
                                        "local_command timed out"
                                    );
                                    bus.publish(
                                        source.topic.clone(),
                                        json!({
                                            "status": "error",
                                            "error": error_msg,
                                            "errorKind": "timeout",
                                            "command": cmd_name,
                                            "exitCode": -1,
                                            "timedOut": true,
                                            "stdout": ""
                                        }),
                                        event_source.clone(),
                                    );
                                }
                            }

                            bus.sleep_for_poll_with_pause(
                                base_interval,
                                source.priority.as_deref(),
                                pause_when_hidden,
                            )
                            .await;
                        }
                    })?;
                    handles.push(handle);
                }
                "agent_monitor" => {
                    let base_ms = if let Some(ms) = src.interval_ms {
                        ms
                    } else {
                        let Some(secs) = resolve_interval_secs(src) else {
                            continue;
                        };
                        secs.saturating_mul(1000)
                    }
                    .max(MIN_AGENT_MONITOR_INTERVAL_MS);
                    let handle = self.spawn_source(async move {
                        let base_interval = Duration::from_millis(base_ms);
                        loop {
                            let collector_bus = bus.clone();
                            let engines = source.engines.clone();
                            let stale_ttl_sec = source.stale_ttl_sec;
                            match tokio::task::spawn_blocking(move || {
                                collector_bus.collect_agent_monitor_snapshot(&engines, stale_ttl_sec)
                            })
                            .await
                            {
                                Ok(snapshot) => {
                                    if let Ok(payload) = serde_json::to_value(&snapshot) {
                                        bus.publish(
                                            source.topic.clone(),
                                            payload,
                                            format!("agent_monitor:{}:{}", widget_id, source.id),
                                        );
                                    }
                                }
                                Err(err) => {
                                    warn!(
                                        widget_id = %widget_id,
                                        source_id = %source.id,
                                        error = %err,
                                        "agent_monitor collector task panicked"
                                    );
                                }
                            }

                            tokio::select! {
                                _ = bus.sleep_for_poll(base_interval, source.priority.as_deref()) => {},
                                _ = bus.agent_notify.notified() => {},
                            }
                        }
                    })?;
                    handles.push(handle);
                }
                _ => {}
            }
        }

        if let Ok(mut guard) = self.poll_handles.write() {
            guard.insert(pkg.manifest.id.clone(), handles);
        }
        Ok(())
    }

    /// Re-evaluate and restart sources for any installed widget whose manifest or config schema
    /// references encrypted secrets (e.g. after creating or deleting a secret in the vault).
    pub fn refresh_secret_dependent_sources(&self) -> Result<(), BusError> {
        let widgets = self.store.list_widgets()?;
        for pkg in widgets {
            let uses_secret_field = pkg
                .manifest
                .config_schema
                .get("properties")
                .and_then(Value::as_object)
                .is_some_and(|props| {
                    props
                        .keys()
                        .any(|k| is_secret_config_field(&pkg.manifest.config_schema, k))
                });
            let uses_secret_header = pkg
                .manifest
                .sources
                .iter()
                .any(|s| s.headers.values().any(|v| v.contains("{{secret:")));
            if uses_secret_field || uses_secret_header {
                self.schedule_widget_sources(&pkg)?;
            }
        }
        Ok(())
    }

    pub fn stop_widget_sources(&self, widget_id: &str) {
        if let Ok(mut guard) = self.poll_handles.write() {
            if let Some(handles) = guard.remove(widget_id) {
                for handle in handles {
                    handle.abort();
                }
            }
        }
    }

    pub fn active_source_task_count(&self, widget_id: &str) -> usize {
        self.poll_handles
            .read()
            .ok()
            .and_then(|guard| guard.get(widget_id).map(Vec::len))
            .unwrap_or(0)
    }

    /// Execute a declared widget action (`http_webhook` or `bus_publish`) through the controlled
    /// runtime. Enforces `requiresConfirm` on the Rust side, validates `permissions.network` or
    /// `bus_publish` topic rules, and resolves `{{secret:...}}` headers without exposing secrets.
    pub async fn execute_widget_action(
        &self,
        widget_id: &str,
        action_id: &str,
        confirmed: bool,
    ) -> Result<ActionExecutionResult, BusError> {
        self.execute_widget_action_with_payload(widget_id, action_id, confirmed, None)
            .await
    }

    /// Execute a declared widget action with an optional structured payload object for `bus_publish`.
    pub async fn execute_widget_action_with_payload(
        &self,
        widget_id: &str,
        action_id: &str,
        confirmed: bool,
        payload_override: Option<Value>,
    ) -> Result<ActionExecutionResult, BusError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let action = pkg
            .manifest
            .actions
            .iter()
            .find(|a| a.id == action_id)
            .cloned()
            .ok_or_else(|| {
                BusError::ActionNotFound(widget_id.to_string(), action_id.to_string())
            })?;

        if action.requires_confirm && !confirmed {
            return Err(BusError::ActionConfirmationRequired(action.id));
        }

        match action.effective_kind() {
            "bus_publish" => {
                let topic = validate_bus_publish_topic(action.topic.as_deref(), &action.id)?;
                let mut merged = match action.body {
                    Some(Value::Object(map)) => map,
                    _ => serde_json::Map::new(),
                };
                if let Some(Value::Object(override_map)) = payload_override {
                    for (k, v) in override_map {
                        if k == "__proto__" || k == "constructor" || k == "prototype" {
                            continue;
                        }
                        merged.insert(k, v);
                    }
                }
                let payload_val = Value::Object(merged);
                if serde_json::to_vec(&payload_val)?.len() > 64 * 1024 {
                    return Err(BusError::WidgetPkg(
                        widget_pkg::WidgetPkgError::InvalidManifest(format!(
                            "bus_publish action '{}' payload exceeds 64 KB limit",
                            action.id
                        )),
                    ));
                }
                let event = self.publish(
                    topic,
                    payload_val,
                    format!("action:{widget_id}:{}", action.id),
                );
                Ok(ActionExecutionResult {
                    widget_id: widget_id.to_string(),
                    action_id: action.id,
                    label: action.label,
                    status: 200,
                    ok: true,
                    response: json!({
                        "status": "published",
                        "topic": topic,
                        "event": event,
                    }),
                })
            }
            "http_webhook" => {
                let effective_config = self.load_effective_config(&pkg)?;

                debug!(
                    widget_id = %widget_id,
                    action_id = %action.id,
                    method = %action.method,
                    "executing declared widget http_webhook action"
                );

                let (status, response) = self
                    .proxy
                    .fetch_json_with_status_and_config(
                        &action.url,
                        &action.method,
                        &action.headers,
                        action.body.clone(),
                        &pkg.manifest.permissions,
                        &pkg.manifest.config_schema,
                        &effective_config,
                    )
                    .await?;

                Ok(ActionExecutionResult {
                    widget_id: widget_id.to_string(),
                    action_id: action.id,
                    label: action.label,
                    status,
                    ok: true,
                    response,
                })
            }
            "ai_prompt" => Err(BusError::UnsupportedActionType(
                "ai_prompt actions must be executed asynchronously via start_widget_ai_action"
                    .into(),
            )),
            other => Err(BusError::UnsupportedActionType(other.to_string())),
        }
    }

    /// Persist `ai_prompt` result into widget state according to `resultTarget` and optionally
    /// publish a structured Event Bus event to `resultTopic`.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_widget_ai_action_result(
        &self,
        widget_id: &str,
        action: &ActionSpec,
        cwd: &str,
        raw_text: &str,
        structured: Option<&Value>,
        current_state_override: Option<Value>,
        adopted: bool,
        force_write_state: bool,
    ) -> Result<AiActionBackfillOutcome, BusError> {
        let now_ms = Self::now_ms();
        let target = if let Some(raw_target) = action.result_target.as_deref() {
            validate_ai_result_target(raw_target, &action.id)?
        } else {
            AiResultTarget::StateRoot
        };

        let should_write_state = force_write_state
            || matches!(
                target,
                AiResultTarget::StateRoot | AiResultTarget::StatePath(_)
            );

        let backfilled_state = if should_write_state {
            let mut root = match current_state_override {
                Some(Value::Object(map)) => map,
                _ => match self.store.get_widget_state(widget_id)?.map(|rec| rec.state) {
                    Some(Value::Object(map)) => map,
                    _ => Map::new(),
                },
            };

            let result_value = structured
                .cloned()
                .unwrap_or_else(|| Value::String(raw_text.to_string()));

            match &target {
                AiResultTarget::StatePath(segments) => {
                    set_nested_json_path(&mut root, segments, result_value);
                }
                _ => {
                    if let Some(Value::Object(obj)) = structured {
                        for (k, v) in obj {
                            if matches!(k.as_str(), "__proto__" | "constructor" | "prototype") {
                                continue;
                            }
                            root.insert(k.clone(), v.clone());
                        }
                        root.entry("aiResult".to_string())
                            .or_insert_with(|| Value::String(raw_text.to_string()));
                    } else {
                        root.insert("aiResult".to_string(), Value::String(raw_text.to_string()));
                    }
                }
            }

            root.insert(
                "aiActionMeta".to_string(),
                json!({
                    "actionId": action.id,
                    "label": action.label,
                    "cwd": cwd,
                    "adopted": adopted,
                    "updatedAt": now_ms,
                }),
            );

            let next_state = Value::Object(root);
            self.store
                .save_widget_state(widget_id, &next_state, now_ms)?;
            Some(next_state)
        } else {
            None
        };

        let published_event = if let Some(raw_topic) = action.result_topic.as_deref() {
            let topic = validate_bus_publish_topic(Some(raw_topic), &action.id)?;
            let bounded_text = truncate_utf8(raw_text, 40 * 1024);
            let result_val = structured
                .filter(|v| serde_json::to_vec(v).is_ok_and(|bytes| bytes.len() <= 40 * 1024))
                .cloned()
                .unwrap_or_else(|| Value::String(bounded_text.clone()));
            let payload_val = json!({
                "widgetId": widget_id,
                "actionId": action.id,
                "label": action.label,
                "cwd": cwd,
                "text": bounded_text,
                "result": result_val,
                "structured": structured.filter(|v| serde_json::to_vec(v).is_ok_and(|bytes| bytes.len() <= 20 * 1024)),
                "adopted": adopted,
                "ts": now_ms,
            });
            Some(self.publish(
                topic,
                payload_val,
                format!("action:{widget_id}:{}", action.id),
            ))
        } else {
            None
        };

        Ok(AiActionBackfillOutcome {
            backfilled_state,
            published_event,
        })
    }
}

fn set_nested_json_path(root: &mut Map<String, Value>, segments: &[String], value: Value) {
    if segments.is_empty() {
        return;
    }
    let mut cursor = root;
    for seg in &segments[..segments.len() - 1] {
        let entry = cursor
            .entry(seg.clone())
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() {
            *entry = Value::Object(Map::new());
        }
        let Some(next_map) = entry.as_object_mut() else {
            return;
        };
        cursor = next_map;
    }
    if let Some(last) = segments.last() {
        cursor.insert(last.clone(), value);
    }
}

fn classify_io_error_kind(kind: std::io::ErrorKind) -> &'static str {
    match kind {
        std::io::ErrorKind::NotFound => "not_found",
        std::io::ErrorKind::PermissionDenied => "permission_denied",
        _ => "spawn_failed",
    }
}

fn sanitize_command_error(raw: &str) -> String {
    let redacted = redact_sensitive_string(raw.trim(), &[]);
    truncate_utf8(&redacted, 1024)
}

fn format_command_timeout_error(cmd_name: &str, timeout: Duration) -> String {
    if timeout.subsec_nanos() == 0 {
        format!(
            "command '{cmd_name}' timed out after {}s",
            timeout.as_secs()
        )
    } else {
        format!(
            "command '{cmd_name}' timed out after {}ms",
            timeout.as_millis()
        )
    }
}

fn truncate_utf8(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n...[truncated]", &input[..end])
}
