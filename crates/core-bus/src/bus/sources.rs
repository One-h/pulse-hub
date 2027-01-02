use super::EventBus;
use crate::agent_monitor::{
    collect_agent_snapshot, collect_process_snapshot_with, AgentMonitorRegistry,
    AgentMonitorSnapshot, ProbeRoots, SessionProbeStats,
};
use crate::error::BusError;
use crate::hub_analytics::AnalyticsProvider;
use crate::notifications::topic_matches;
use hub_contracts::artifact::ArtifactLiveStatus;
use hub_contracts::events::{is_hub_topic, HubEvent, HUB_ANALYTICS_DEFAULT_TOPIC};
use hub_store::analytics::{HubAnalyticsQuery, HubAnalyticsSummary};
use serde_json::{json, Map, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};
use widget_pkg::{
    is_secret_config_field, parse_template_tokens, resolve_hub_analytics_canvas_id,
    resolve_hub_analytics_window_hours, resolve_source_interval_sec, resolve_source_url,
    validate_url_template_against_permissions, DataSourceSpec, TemplateToken, WidgetPackage,
    DEFAULT_HUB_ANALYTICS_INTERVAL_SEC, MIN_AGENT_MONITOR_INTERVAL_MS,
    MIN_HUB_ANALYTICS_INTERVAL_SEC,
};

const HIDDEN_THROTTLE_MULTIPLIER: u32 = 4;
const AGENT_MONITOR_HIDDEN_THROTTLE_MULTIPLIER: u32 = 5;
/// Minimum polling interval for non-high-priority, unsubscribed `agent_monitor` sources when the
/// application window is hidden.
pub const AGENT_MONITOR_HIDDEN_MIN_INTERVAL: Duration = Duration::from_secs(15);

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

/// Compute the effective poll interval for an `agent_monitor` source.
/// High-priority sources and sources matched by an enabled notification or ACP routing rule keep
/// `base_interval` even when the window is hidden.
pub fn effective_agent_monitor_poll_interval(
    base_interval: Duration,
    window_hidden: bool,
    priority: Option<&str>,
    has_enabled_rule: bool,
) -> Duration {
    let is_high = priority == Some("high");
    if window_hidden && !is_high && !has_enabled_rule {
        base_interval
            .saturating_mul(AGENT_MONITOR_HIDDEN_THROTTLE_MULTIPLIER)
            .max(AGENT_MONITOR_HIDDEN_MIN_INTERVAL)
    } else {
        base_interval
    }
}

impl EventBus {
    pub fn set_agent_probe_roots_for_test(&self, roots: Option<ProbeRoots>) {
        if let Ok(mut guard) = self.scheduler.probe_roots_override.write() {
            *guard = roots;
        }
    }

    /// Clear the cached `ProbeRoots` snapshot so the next `agent_monitor` sample re-detects
    /// installed local agent CLIs and directories immediately.
    pub fn invalidate_agent_probe_roots_cache(&self) {
        match self.scheduler.probe_roots_cache.lock() {
            Ok(mut cache) => cache.invalidate(),
            Err(poisoned) => poisoned.into_inner().invalidate(),
        }
    }

    /// Total number of underlying `ProbeRoots::detect_from_system()` executions performed.
    pub fn agent_probe_roots_detect_count(&self) -> u64 {
        match self.scheduler.probe_roots_cache.lock() {
            Ok(cache) => cache.detect_count(),
            Err(poisoned) => poisoned.into_inner().detect_count(),
        }
    }

    /// Cumulative file/DB reads vs. incremental `(mtime, len)` cache hits for `agent_monitor`.
    pub fn agent_probe_stats(&self) -> SessionProbeStats {
        match self.scheduler.agent_registry.read() {
            Ok(reg) => reg.probe_stats(),
            Err(poisoned) => poisoned.into_inner().probe_stats(),
        }
    }

    pub fn set_analytics_provider(&self, provider: Arc<dyn AnalyticsProvider>) {
        if let Ok(mut guard) = self.scheduler.analytics_provider.write() {
            *guard = Some(provider);
        }
    }

    pub fn collect_agent_monitor_snapshot(
        &self,
        engines: &[String],
        stale_ttl_sec: Option<u64>,
    ) -> AgentMonitorSnapshot {
        let custom_roots = self
            .scheduler
            .probe_roots_override
            .read()
            .ok()
            .and_then(|g| g.clone());
        let (roots, procs) = match custom_roots {
            Some(r) => (r, Default::default()),
            None => {
                let procs = match self.scheduler.agent_process_system.lock() {
                    Ok(mut sys) => collect_process_snapshot_with(&mut sys),
                    Err(poisoned) => collect_process_snapshot_with(&mut poisoned.into_inner()),
                };
                let roots = match self.scheduler.probe_roots_cache.lock() {
                    Ok(mut cache) => cache.get_or_detect(),
                    Err(poisoned) => poisoned.into_inner().get_or_detect(),
                };
                (roots, procs)
            }
        };
        let now_ms = Self::now_ms();
        if let Ok(mut reg) = self.scheduler.agent_registry.write() {
            collect_agent_snapshot(&mut reg, engines, stale_ttl_sec, &roots, &procs, now_ms)
        } else {
            let mut empty = AgentMonitorRegistry::default();
            collect_agent_snapshot(&mut empty, engines, stale_ttl_sec, &roots, &procs, now_ms)
        }
    }

    pub fn collect_hub_analytics_summary(
        &self,
        window_hours: u64,
        canvas_id: Option<String>,
    ) -> Result<HubAnalyticsSummary, BusError> {
        let provider = self
            .scheduler
            .analytics_provider
            .read()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| {
                BusError::InvalidConfig("analytics provider is not configured".into())
            })?;
        let query = HubAnalyticsQuery::new(window_hours, canvas_id, Self::now_ms());
        provider.query_hub_analytics(&query)
    }

    pub(super) async fn sleep_for_poll(&self, base_interval: Duration, priority: Option<&str>) {
        self.sleep_for_poll_with_pause(base_interval, priority, false)
            .await;
    }

    fn has_enabled_rule_for_topic(&self, topic: &str) -> bool {
        match self.notifications().list_rules() {
            Ok(rules) => rules
                .iter()
                .any(|rule| rule.enabled && topic_matches(&rule.topic, topic)),
            Err(err) => {
                warn!(
                    topic = %topic,
                    error = %err,
                    "failed to inspect notification rules for agent_monitor throttling; keeping base interval"
                );
                true
            }
        }
    }

    async fn sleep_for_agent_monitor_poll(
        &self,
        base_interval: Duration,
        priority: Option<&str>,
        topic: &str,
    ) {
        let is_high = priority == Some("high");
        if is_high || !self.is_window_hidden() || self.has_enabled_rule_for_topic(topic) {
            tokio::time::sleep(base_interval).await;
            return;
        }
        let notified = self.scheduler.visibility_notify.notified();
        tokio::pin!(notified);
        // Re-check after registering the waiter so a visibility restore cannot slip past.
        if !self.is_window_hidden() {
            return;
        }
        let interval = effective_agent_monitor_poll_interval(base_interval, true, priority, false);
        tokio::select! {
            _ = tokio::time::sleep(interval) => {},
            _ = &mut notified => {},
        }
    }

    pub(super) async fn sleep_for_poll_with_pause(
        &self,
        base_interval: Duration,
        priority: Option<&str>,
        pause_when_hidden: bool,
    ) {
        if pause_when_hidden && priority != Some("high") {
            if self.is_window_hidden() {
                while self.is_window_hidden() {
                    self.scheduler.visibility_notify.notified().await;
                }
                return;
            }
            tokio::select! {
                _ = tokio::time::sleep(base_interval) => {},
                _ = self.scheduler.visibility_notify.notified() => {},
            }
            while self.is_window_hidden() {
                self.scheduler.visibility_notify.notified().await;
            }
            return;
        }
        let interval = effective_poll_interval(base_interval, self.is_window_hidden(), priority);
        if self.is_window_hidden() && priority != Some("high") {
            tokio::select! {
                _ = tokio::time::sleep(interval) => {},
                _ = self.scheduler.visibility_notify.notified() => {},
            }
        } else {
            tokio::time::sleep(interval).await;
        }
    }

    /// Return `true` when at least one canvas has a visible layout for `widget_id` (including
    /// background non-active canvases) or at least one enabled notification/ACP-routing rule
    /// subscribes to any of the widget's `source.topic` values via `topic_matches`.
    pub fn should_schedule_widget_sources(
        &self,
        widget_id: &str,
        pkg: &WidgetPackage,
    ) -> Result<bool, BusError> {
        let layouts = self.store.list_layouts_for_widget(widget_id)?;
        if layouts.iter().any(|l| l.visible) {
            return Ok(true);
        }
        if pkg.manifest.sources.is_empty() {
            return Ok(false);
        }
        let rules = self.notifications().list_rules()?;
        Ok(rules.iter().any(|rule| {
            rule.enabled
                && pkg
                    .manifest
                    .sources
                    .iter()
                    .any(|src| topic_matches(&rule.topic, &src.topic))
        }))
    }

    /// Reconcile a widget's running source tasks against `should_schedule_widget_sources` without
    /// aborting or restarting tasks that are already running and remain eligible.
    pub fn sync_widget_sources(&self, pkg: &WidgetPackage) -> Result<(), BusError> {
        if pkg
            .manifest
            .artifact
            .as_ref()
            .is_some_and(|a| a.live_status != ArtifactLiveStatus::Active)
        {
            self.stop_widget_sources(&pkg.manifest.id);
            return Ok(());
        }
        if !self.should_schedule_widget_sources(&pkg.manifest.id, pkg)? {
            self.stop_widget_sources(&pkg.manifest.id);
            return Ok(());
        }
        if pkg.manifest.sources.is_empty() {
            self.stop_widget_sources(&pkg.manifest.id);
            return Ok(());
        }
        if self.active_source_task_count(&pkg.manifest.id) > 0 {
            return Ok(());
        }
        self.schedule_widget_sources(pkg)
    }

    /// Reconcile source scheduling for every installed widget declaring a source topic matching
    /// any of the given notification/ACP-routing rule topic patterns.
    pub fn sync_widget_sources_for_rule_patterns(
        &self,
        patterns: &[String],
    ) -> Result<(), BusError> {
        let clean_patterns: Vec<&str> = patterns
            .iter()
            .map(|p| p.trim())
            .filter(|p| !p.is_empty())
            .collect();
        if clean_patterns.is_empty() {
            return Ok(());
        }
        let widgets = self.store.list_widgets()?;
        for pkg in widgets {
            let affected = pkg.manifest.sources.iter().any(|src| {
                clean_patterns
                    .iter()
                    .any(|pattern| topic_matches(pattern, &src.topic))
            });
            if affected {
                if let Err(err) = self.sync_widget_sources(&pkg) {
                    warn!(
                        widget_id = %pkg.manifest.id,
                        error = %err,
                        "failed to sync widget sources after rule mutation"
                    );
                }
                if pkg.manifest.sources.iter().any(|src| {
                    src.source_type == "agent_monitor"
                        && clean_patterns
                            .iter()
                            .any(|pattern| topic_matches(pattern, &src.topic))
                        && self.has_enabled_rule_for_topic(&src.topic)
                }) {
                    self.scheduler.agent_notify.notify_waiters();
                }
            }
        }
        Ok(())
    }

    /// Total number of underlying refresh passes executed by the shared `SystemMetricsSampler`.
    pub fn system_metrics_refresh_count(&self) -> u64 {
        self.scheduler.system_metrics_sampler.refresh_count()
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
        // Skip hidden/unplaced widgets unless an enabled notification or routing rule depends on them.
        if !self.should_schedule_widget_sources(&pkg.manifest.id, pkg)? {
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

        let mut handles = Vec::new();
        for src in &pkg.manifest.sources {
            let maybe_handle = match src.source_type.as_str() {
                "http_poll" => {
                    self.spawn_http_poll_source(pkg, src, &effective_config, pause_when_hidden)?
                }
                "system_metrics" => {
                    self.spawn_system_metrics_source(pkg, src, &effective_config)?
                }
                "local_command" => {
                    self.spawn_local_command_source(pkg, src, &effective_config, pause_when_hidden)?
                }
                "agent_monitor" => self.spawn_agent_monitor_source(pkg, src, &effective_config)?,
                "hub_analytics" => self.spawn_hub_analytics_source(pkg, src, &effective_config)?,
                _ => None,
            };
            if let Some(handle) = maybe_handle {
                handles.push(handle);
            }
        }

        if let Ok(mut guard) = self.scheduler.poll_handles.write() {
            guard.insert(pkg.manifest.id.clone(), handles);
        }
        Ok(())
    }

    pub(super) fn resolve_source_interval(
        pkg: &WidgetPackage,
        src: &DataSourceSpec,
        effective_config: &Map<String, Value>,
    ) -> Option<u64> {
        match resolve_source_interval_sec(
            &src.interval_sec,
            &pkg.manifest.config_schema,
            effective_config,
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
    }

    fn check_template_config_and_secrets(
        &self,
        widget_id: &str,
        source_id: &str,
        template: &str,
        config_schema: &Value,
        config_snapshot: &Map<String, Value>,
    ) -> Result<bool, BusError> {
        let tokens = match parse_template_tokens(template) {
            Ok(tokens) => tokens,
            Err(err) => {
                warn!(widget_id = %widget_id, source_id = %source_id, error = %err, "invalid template");
                return Ok(false);
            }
        };
        for tok in tokens {
            match tok {
                TemplateToken::Config(k) => {
                    if !config_snapshot.contains_key(&k) {
                        warn!(
                            widget_id = %widget_id,
                            source_id = %source_id,
                            config_key = %k,
                            "skipping http_poll source due to missing config key"
                        );
                        return Ok(false);
                    }
                    if is_secret_config_field(config_schema, &k) {
                        let secret_name = config_snapshot
                            .get(&k)
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or_default();
                        if secret_name.is_empty()
                            || self.proxy.secrets().get_secret(secret_name)?.is_none()
                        {
                            warn!(
                                widget_id = %widget_id,
                                source_id = %source_id,
                                config_key = %k,
                                "skipping http_poll source because bound secret is not present"
                            );
                            return Ok(false);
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
                        || self.proxy.secrets().get_secret(secret_name)?.is_none()
                    {
                        warn!(
                            widget_id = %widget_id,
                            source_id = %source_id,
                            config_key = %k,
                            "skipping http_poll source because nested secret config is missing"
                        );
                        return Ok(false);
                    }
                }
                _ => {}
            }
        }
        Ok(true)
    }

    fn check_value_config_and_secrets(
        &self,
        widget_id: &str,
        source_id: &str,
        value: &Value,
        config_schema: &Value,
        config_snapshot: &Map<String, Value>,
    ) -> Result<bool, BusError> {
        match value {
            Value::String(s) => self.check_template_config_and_secrets(
                widget_id,
                source_id,
                s,
                config_schema,
                config_snapshot,
            ),
            Value::Array(arr) => {
                for item in arr {
                    if !self.check_value_config_and_secrets(
                        widget_id,
                        source_id,
                        item,
                        config_schema,
                        config_snapshot,
                    )? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            Value::Object(map) => {
                for v in map.values() {
                    if !self.check_value_config_and_secrets(
                        widget_id,
                        source_id,
                        v,
                        config_schema,
                        config_snapshot,
                    )? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            _ => Ok(true),
        }
    }

    fn check_http_poll_templates(
        &self,
        widget_id: &str,
        source: &DataSourceSpec,
        config_schema: &Value,
        config_snapshot: &Map<String, Value>,
    ) -> Result<bool, BusError> {
        for hdr_val in source.headers.values() {
            if !self.check_template_config_and_secrets(
                widget_id,
                &source.id,
                hdr_val,
                config_schema,
                config_snapshot,
            )? {
                return Ok(false);
            }
        }
        if let Some(body) = &source.body {
            if !self.check_value_config_and_secrets(
                widget_id,
                &source.id,
                body,
                config_schema,
                config_snapshot,
            )? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn spawn_http_poll_source(
        &self,
        pkg: &WidgetPackage,
        src: &DataSourceSpec,
        effective_config: &Map<String, Value>,
        pause_when_hidden: bool,
    ) -> Result<Option<JoinHandle<()>>, BusError> {
        let Some(interval_secs) = Self::resolve_source_interval(pkg, src, effective_config) else {
            return Ok(None);
        };
        let widget_id = pkg.manifest.id.clone();
        let source = src.clone();
        let permissions = pkg.manifest.permissions.clone();
        let resolvers = pkg.manifest.resolvers.clone();
        let config_schema = pkg.manifest.config_schema.clone();
        let config_snapshot = effective_config.clone();

        if source.url.contains("{{resolver:") || source.url.contains("{{shared:") {
            if let Err(err) = validate_url_template_against_permissions(&source.url, &permissions) {
                warn!(
                    widget_id = %widget_id,
                    source_id = %source.id,
                    error = %err,
                    "skipping http_poll source due to disallowed URL template"
                );
                return Ok(None);
            }
            if !self.check_template_config_and_secrets(
                &widget_id,
                &source.id,
                &source.url,
                &config_schema,
                &config_snapshot,
            )? {
                return Ok(None);
            }
        } else if let Err(err) =
            resolve_source_url(&source.url, &permissions, &config_schema, &config_snapshot)
        {
            warn!(
                widget_id = %widget_id,
                source_id = %source.id,
                error = %err,
                "skipping http_poll source due to unresolved or disallowed URL config"
            );
            return Ok(None);
        }

        if !self.check_http_poll_templates(&widget_id, &source, &config_schema, &config_snapshot)? {
            return Ok(None);
        }

        let pkg_snapshot = pkg.clone();
        let bus = self.clone();
        let handle = self.spawn_source(async move {
            let base_interval = Duration::from_secs(interval_secs);
            let event_source = format!("pull:{}:{}", widget_id, source.id);
            loop {
                let known_secrets = bus.collect_widget_secret_plaintexts(
                    &pkg_snapshot,
                    Some(&Value::Object(config_snapshot.clone())),
                );
                match bus
                    .execute_http_with_resolvers(
                        &widget_id,
                        &source.url,
                        &source.method,
                        &source.headers,
                        source.body.as_ref(),
                        source.content_type.unwrap_or_default(),
                        &source.invalidate_on,
                        &resolvers,
                        &permissions,
                        &config_schema,
                        &config_snapshot,
                        &known_secrets,
                    )
                    .await
                {
                    Ok((_, payload)) => {
                        debug!(widget_id = %widget_id, source_id = %source.id, topic = %source.topic, "pull source succeeded");
                        bus.publish(source.topic.clone(), payload, event_source.clone());
                    }
                    Err(BusError::ResolverCircuitOpen {
                        resolver_id,
                        failures,
                        last_error,
                    }) => {
                        if bus.resolvers().mark_circuit_notified(&widget_id, &resolver_id) {
                            warn!(
                                widget_id = %widget_id,
                                source_id = %source.id,
                                resolver_id = %resolver_id,
                                failures = failures,
                                "pull source paused because resolver circuit breaker opened"
                            );
                            bus.publish(
                                source.topic.clone(),
                                json!({
                                    "status": "error",
                                    "errorKind": "resolver_circuit_open",
                                    "resolverId": resolver_id,
                                    "circuitOpen": true,
                                    "failures": failures,
                                    "error": format!(
                                        "Pre-fetch step '{}' paused after {} consecutive failures ({}). Update credentials or refresh to retry.",
                                        resolver_id, failures, last_error
                                    ),
                                }),
                                event_source.clone(),
                            );
                        }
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
        Ok(Some(handle))
    }

    fn spawn_system_metrics_source(
        &self,
        pkg: &WidgetPackage,
        src: &DataSourceSpec,
        effective_config: &Map<String, Value>,
    ) -> Result<Option<JoinHandle<()>>, BusError> {
        let Some(interval_secs) = Self::resolve_source_interval(pkg, src, effective_config) else {
            return Ok(None);
        };
        let bus = self.clone();
        let source = src.clone();
        let widget_id = pkg.manifest.id.clone();

        let handle = self.spawn_source(async move {
            let base_interval = Duration::from_secs(interval_secs);
            let want_cpu = source.metrics.iter().any(|m| m == "cpu");
            let want_mem = source.metrics.iter().any(|m| m == "memory");
            loop {
                let snap = bus
                    .scheduler
                    .system_metrics_sampler
                    .sample(want_cpu, want_mem)
                    .await;
                let mut map = serde_json::Map::new();
                if let Some(cpu) = snap.cpu {
                    map.insert("cpuPercent".into(), json!(cpu.cpu_percent));
                    map.insert("value".into(), json!(cpu.cpu_percent));
                    map.insert("cpuCores".into(), json!(cpu.cpu_cores));
                }
                if let Some(mem) = snap.memory {
                    map.insert("memoryUsedMb".into(), json!(mem.used_mb));
                    map.insert("memoryTotalMb".into(), json!(mem.total_mb));
                    map.insert("memoryPercent".into(), json!(mem.memory_percent));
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
        Ok(Some(handle))
    }

    fn spawn_agent_monitor_source(
        &self,
        pkg: &WidgetPackage,
        src: &DataSourceSpec,
        effective_config: &Map<String, Value>,
    ) -> Result<Option<JoinHandle<()>>, BusError> {
        let base_ms = if let Some(ms) = src.interval_ms {
            ms
        } else {
            let Some(secs) = Self::resolve_source_interval(pkg, src, effective_config) else {
                return Ok(None);
            };
            secs.saturating_mul(1000)
        }
        .max(MIN_AGENT_MONITOR_INTERVAL_MS);

        let bus = self.clone();
        let source = src.clone();
        let widget_id = pkg.manifest.id.clone();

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
                    _ = bus.sleep_for_agent_monitor_poll(
                        base_interval,
                        source.priority.as_deref(),
                        &source.topic,
                    ) => {},
                    _ = bus.scheduler.agent_notify.notified() => {},
                }
            }
        })?;
        Ok(Some(handle))
    }

    fn spawn_hub_analytics_source(
        &self,
        pkg: &WidgetPackage,
        src: &DataSourceSpec,
        effective_config: &Map<String, Value>,
    ) -> Result<Option<JoinHandle<()>>, BusError> {
        let interval_secs = Self::resolve_source_interval(pkg, src, effective_config)
            .unwrap_or(DEFAULT_HUB_ANALYTICS_INTERVAL_SEC)
            .max(MIN_HUB_ANALYTICS_INTERVAL_SEC);
        let window_hours = match resolve_hub_analytics_window_hours(
            src,
            &pkg.manifest.config_schema,
            effective_config,
        ) {
            Ok(hours) => hours,
            Err(err) => {
                warn!(
                    widget_id = %pkg.manifest.id,
                    source_id = %src.id,
                    error = %err,
                    "skipping hub_analytics source due to invalid window configuration"
                );
                return Ok(None);
            }
        };
        let canvas_id = match resolve_hub_analytics_canvas_id(
            src,
            &pkg.manifest.config_schema,
            effective_config,
        ) {
            Ok(cid) => cid,
            Err(err) => {
                warn!(
                    widget_id = %pkg.manifest.id,
                    source_id = %src.id,
                    error = %err,
                    "skipping hub_analytics source due to invalid canvasId configuration"
                );
                return Ok(None);
            }
        };

        let bus = self.clone();
        let source = src.clone();
        let widget_id = pkg.manifest.id.clone();

        let handle = self.spawn_source(async move {
            let base_interval = Duration::from_secs(interval_secs);
            loop {
                if !bus.is_window_hidden() || source.priority.as_deref() == Some("high") {
                    let collector_bus = bus.clone();
                    let target_canvas = canvas_id.clone();
                    match tokio::task::spawn_blocking(move || {
                        collector_bus.collect_hub_analytics_summary(window_hours, target_canvas)
                    })
                    .await
                    {
                        Ok(Ok(summary)) => {
                            debug!(
                                widget_id = %widget_id,
                                source_id = %source.id,
                                topic = %source.topic,
                                window_hours,
                                "hub_analytics source published summary"
                            );
                            let event_source = format!("hub_analytics:{}:{}", widget_id, source.id);
                            if source.topic == HUB_ANALYTICS_DEFAULT_TOPIC
                                || is_hub_topic(&source.topic)
                            {
                                bus.publish_hub(HubEvent::AnalyticsSummary(summary), event_source);
                            } else if let Ok(payload) = serde_json::to_value(&summary) {
                                bus.publish(source.topic.clone(), payload, event_source);
                            }
                        }
                        Ok(Err(err)) => {
                            warn!(
                                widget_id = %widget_id,
                                source_id = %source.id,
                                error = %err,
                                "hub_analytics aggregation query failed"
                            );
                        }
                        Err(err) => {
                            warn!(
                                widget_id = %widget_id,
                                source_id = %source.id,
                                error = %err,
                                "hub_analytics collector task panicked"
                            );
                        }
                    }
                }

                bus.sleep_for_poll_with_pause(base_interval, source.priority.as_deref(), true)
                    .await;
            }
        })?;
        Ok(Some(handle))
    }

    pub fn stop_widget_sources(&self, widget_id: &str) {
        if let Ok(mut guard) = self.scheduler.poll_handles.write() {
            if let Some(handles) = guard.remove(widget_id) {
                for handle in handles {
                    handle.abort();
                }
            }
        }
        self.resolvers().reset_widget(widget_id);
    }

    /// Delete a canvas atomically in SQLite (cascading canvas-exclusive artifact cards and
    /// non-drawer ACP sessions) and immediately stop scheduled sources for any cascade-deleted
    /// live artifact cards.
    pub fn delete_canvas(&self, id: &str) -> Result<hub_store::CanvasDeleteOutcome, BusError> {
        let outcome = self.store.delete_canvas_with_cleanup(id)?;
        if outcome.deleted {
            for widget_id in &outcome.deleted_artifact_widget_ids {
                self.stop_widget_sources(widget_id);
            }
        }
        Ok(outcome)
    }

    pub fn active_source_task_count(&self, widget_id: &str) -> usize {
        self.scheduler
            .poll_handles
            .read()
            .ok()
            .and_then(|guard| guard.get(widget_id).map(Vec::len))
            .unwrap_or(0)
    }
}
