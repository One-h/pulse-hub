use crate::bus::EventBus;
use crate::error::BusError;
use crate::privacy::redact_sensitive_string;
use crate::proxy::{redact_value_sensitive_strings, ResolvedVar, ResolvedVarScope};
use reqwest::header::{HeaderMap, HeaderName, SET_COOKIE};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tracing::{debug, warn};
use widget_pkg::{
    collect_template_resolver_ids, collect_value_resolver_ids, lookup_json_path,
    resolve_command_args_with_vars, HttpContentType, ResolverExtractSource, ResolverExtractSpec,
    ResolverInvalidationRule, ResolverSpec, ResolverStepKind, ResolverStepSpec, WidgetPermissions,
    DEFAULT_RESOLVER_CACHE_TTL_SEC, DEFAULT_RESOLVER_FAILURE_THRESHOLD,
};

type ResolvedVarsWithGen = (HashMap<String, ResolvedVar>, u64);
type ResolveFuture<'a> =
    Pin<Box<dyn Future<Output = Result<ResolvedVarsWithGen, BusError>> + Send + 'a>>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolverStatusSnapshot {
    pub resolver_id: String,
    pub cached: bool,
    pub consecutive_failures: u32,
    pub circuit_open: bool,
    pub last_error: Option<String>,
}

struct CachedResolverValues {
    vars: HashMap<String, ResolvedVar>,
    refresh_at: Instant,
    generation: u64,
}

#[derive(Default)]
struct ResolverEntryState {
    cached: Option<CachedResolverValues>,
    generation: u64,
    consecutive_failures: u32,
    last_error: Option<String>,
    circuit_open_notified: bool,
}

struct ResolverRuntimeEntry {
    single_flight: Arc<Mutex<()>>,
    state: RwLock<ResolverEntryState>,
}

impl Default for ResolverRuntimeEntry {
    fn default() -> Self {
        Self {
            single_flight: Arc::new(Mutex::new(())),
            state: RwLock::new(ResolverEntryState::default()),
        }
    }
}

/// In-memory card-level declarative resolver runtime engine.
/// Sensitive values exist strictly in RAM, protected by single-flight locks and failure circuit breakers.
#[derive(Default)]
pub struct ResolverEngine {
    entries: RwLock<HashMap<(String, String), Arc<ResolverRuntimeEntry>>>,
}

impl ResolverEngine {
    pub fn new() -> Self {
        Self::default()
    }

    fn get_or_create_entry(&self, widget_id: &str, resolver_id: &str) -> Arc<ResolverRuntimeEntry> {
        let key = (widget_id.to_string(), resolver_id.to_string());
        if let Ok(guard) = self.entries.read() {
            if let Some(existing) = guard.get(&key) {
                return Arc::clone(existing);
            }
        }
        if let Ok(mut guard) = self.entries.write() {
            return Arc::clone(
                guard
                    .entry(key)
                    .or_insert_with(|| Arc::new(ResolverRuntimeEntry::default())),
            );
        }
        Arc::new(ResolverRuntimeEntry::default())
    }

    /// Clear all cached values and reset circuit breakers for `widget_id`, immediately wiping any
    /// in-memory sensitive tokens owned by that widget.
    pub fn reset_widget(&self, widget_id: &str) {
        if let Ok(mut guard) = self.entries.write() {
            guard.retain(|(wid, _), _| wid != widget_id);
        }
    }

    /// Clear cache and reset circuit breaker for a single resolver on `widget_id`.
    pub fn reset_resolver(&self, widget_id: &str, resolver_id: &str) {
        let key = (widget_id.to_string(), resolver_id.to_string());
        if let Ok(guard) = self.entries.read() {
            if let Some(entry) = guard.get(&key) {
                if let Ok(mut st) = entry.state.write() {
                    st.cached = None;
                    st.consecutive_failures = 0;
                    st.last_error = None;
                    st.circuit_open_notified = false;
                }
            }
        }
    }

    /// Invalidate cached values ONLY if the entry is still on `expected_gen` so concurrent tasks
    /// hitting the same expired credential do not double-invalidate after one already refreshed it.
    pub fn invalidate_if_generation(&self, widget_id: &str, resolver_id: &str, expected_gen: u64) {
        let key = (widget_id.to_string(), resolver_id.to_string());
        if let Ok(guard) = self.entries.read() {
            if let Some(entry) = guard.get(&key) {
                if let Ok(mut st) = entry.state.write() {
                    if st.generation == expected_gen {
                        st.cached = None;
                    }
                }
            }
        }
    }

    /// Returns `true` only once per circuit-open transition so callers can emit a clear user notice
    /// without spamming the Event Bus on every poll tick while paused.
    pub fn mark_circuit_notified(&self, widget_id: &str, resolver_id: &str) -> bool {
        let key = (widget_id.to_string(), resolver_id.to_string());
        if let Ok(guard) = self.entries.read() {
            if let Some(entry) = guard.get(&key) {
                if let Ok(mut st) = entry.state.write() {
                    if !st.circuit_open_notified {
                        st.circuit_open_notified = true;
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Inspect non-sensitive runtime status (cache hit state, failure count, circuit breaker flag).
    pub fn status(
        &self,
        widget_id: &str,
        resolver_id: &str,
        failure_threshold: Option<u32>,
    ) -> ResolverStatusSnapshot {
        let threshold = failure_threshold
            .unwrap_or(DEFAULT_RESOLVER_FAILURE_THRESHOLD)
            .max(1);
        let key = (widget_id.to_string(), resolver_id.to_string());
        let now = Instant::now();
        if let Ok(guard) = self.entries.read() {
            if let Some(entry) = guard.get(&key) {
                if let Ok(st) = entry.state.read() {
                    let cached = st.cached.as_ref().is_some_and(|c| now < c.refresh_at);
                    return ResolverStatusSnapshot {
                        resolver_id: resolver_id.to_string(),
                        cached,
                        consecutive_failures: st.consecutive_failures,
                        circuit_open: st.consecutive_failures >= threshold,
                        last_error: st.last_error.clone(),
                    };
                }
            }
        }
        ResolverStatusSnapshot {
            resolver_id: resolver_id.to_string(),
            cached: false,
            consecutive_failures: 0,
            circuit_open: false,
            last_error: None,
        }
    }

    /// Resolve a declared resolver for `widget_id`, applying in-memory caching, single-flight
    /// deduplication across concurrent callers, and consecutive-failure circuit breaking.
    #[allow(clippy::too_many_arguments)]
    pub async fn resolve_for_widget(
        &self,
        bus: &EventBus,
        widget_id: &str,
        resolver_id: &str,
        all_resolvers: &[ResolverSpec],
        permissions: &WidgetPermissions,
        config_schema: &Value,
        config: &Map<String, Value>,
        known_secrets: &[String],
    ) -> Result<(HashMap<String, ResolvedVar>, u64), BusError> {
        let mut visiting = HashSet::new();
        self.resolve_internal(
            bus,
            widget_id,
            resolver_id,
            all_resolvers,
            permissions,
            config_schema,
            config,
            known_secrets,
            &mut visiting,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_internal<'a>(
        &'a self,
        bus: &'a EventBus,
        widget_id: &'a str,
        resolver_id: &'a str,
        all_resolvers: &'a [ResolverSpec],
        permissions: &'a WidgetPermissions,
        config_schema: &'a Value,
        config: &'a Map<String, Value>,
        known_secrets: &'a [String],
        visiting: &'a mut HashSet<String>,
    ) -> ResolveFuture<'a> {
        Box::pin(async move {
            let spec = all_resolvers
                .iter()
                .find(|r| r.id == resolver_id)
                .ok_or_else(|| BusError::ResolverFailed {
                    resolver_id: resolver_id.to_string(),
                    message: format!("resolver '{resolver_id}' is not declared on widget"),
                })?;

            if !visiting.insert(resolver_id.to_string()) {
                return Err(BusError::ResolverFailed {
                    resolver_id: resolver_id.to_string(),
                    message: format!("cyclic resolver dependency involving '{resolver_id}'"),
                });
            }

            let threshold = spec
                .failure_threshold
                .unwrap_or(DEFAULT_RESOLVER_FAILURE_THRESHOLD)
                .max(1);
            let entry = self.get_or_create_entry(widget_id, resolver_id);

            // Fast path: check circuit breaker & fresh cache without taking the async mutex.
            {
                let st = entry.state.read().map_err(|_| BusError::LockPoisoned)?;
                if st.consecutive_failures >= threshold {
                    visiting.remove(resolver_id);
                    return Err(BusError::ResolverCircuitOpen {
                        resolver_id: resolver_id.to_string(),
                        failures: st.consecutive_failures,
                        last_error: st
                            .last_error
                            .clone()
                            .unwrap_or_else(|| "consecutive failures reached limit".into()),
                    });
                }
                if let Some(cached) = &st.cached {
                    if Instant::now() < cached.refresh_at {
                        let out = (cached.vars.clone(), cached.generation);
                        visiting.remove(resolver_id);
                        return Ok(out);
                    }
                }
            }

            // Single-flight gate: concurrent callers wait here and reuse the winning execution.
            let _sf_guard = entry.single_flight.lock().await;

            // Re-check under single-flight lock in case another task just completed.
            {
                let st = entry.state.read().map_err(|_| BusError::LockPoisoned)?;
                if st.consecutive_failures >= threshold {
                    visiting.remove(resolver_id);
                    return Err(BusError::ResolverCircuitOpen {
                        resolver_id: resolver_id.to_string(),
                        failures: st.consecutive_failures,
                        last_error: st
                            .last_error
                            .clone()
                            .unwrap_or_else(|| "consecutive failures reached limit".into()),
                    });
                }
                if let Some(cached) = &st.cached {
                    if Instant::now() < cached.refresh_at {
                        let out = (cached.vars.clone(), cached.generation);
                        visiting.remove(resolver_id);
                        return Ok(out);
                    }
                }
            }

            let exec_result = self
                .execute_resolver_steps(
                    bus,
                    widget_id,
                    spec,
                    all_resolvers,
                    permissions,
                    config_schema,
                    config,
                    known_secrets,
                    visiting,
                )
                .await;

            visiting.remove(resolver_id);

            match exec_result {
                Ok((vars, dynamic_ttl_sec)) => {
                    let effective_ttl = compute_effective_ttl(spec.cache_ttl_sec, dynamic_ttl_sec);
                    let refresh_skew = spec.refresh_skew_sec.unwrap_or(0);
                    let now = Instant::now();
                    let expires_at = now + Duration::from_secs(effective_ttl);
                    let refresh_at = expires_at
                        .checked_sub(Duration::from_secs(refresh_skew))
                        .unwrap_or(now);

                    let mut st = entry.state.write().map_err(|_| BusError::LockPoisoned)?;
                    st.generation = st.generation.saturating_add(1).max(1);
                    let gen = st.generation;
                    st.consecutive_failures = 0;
                    st.last_error = None;
                    st.circuit_open_notified = false;
                    if effective_ttl > 0 {
                        st.cached = Some(CachedResolverValues {
                            vars: vars.clone(),
                            refresh_at,
                            generation: gen,
                        });
                    } else {
                        st.cached = None;
                    }
                    debug!(
                        widget_id = %widget_id,
                        resolver_id = %resolver_id,
                        ttl_sec = effective_ttl,
                        generation = gen,
                        "resolver execution succeeded"
                    );
                    Ok((vars, gen))
                }
                Err(safe_err_msg) => {
                    let mut st = entry.state.write().map_err(|_| BusError::LockPoisoned)?;
                    st.cached = None;
                    st.consecutive_failures = st.consecutive_failures.saturating_add(1);
                    st.last_error = Some(safe_err_msg.clone());
                    let failures = st.consecutive_failures;
                    let circuit_open = failures >= threshold;
                    warn!(
                        widget_id = %widget_id,
                        resolver_id = %resolver_id,
                        consecutive_failures = failures,
                        threshold = threshold,
                        circuit_open = circuit_open,
                        error = %safe_err_msg,
                        "resolver execution failed"
                    );
                    if circuit_open {
                        Err(BusError::ResolverCircuitOpen {
                            resolver_id: resolver_id.to_string(),
                            failures,
                            last_error: safe_err_msg,
                        })
                    } else {
                        Err(BusError::ResolverFailed {
                            resolver_id: resolver_id.to_string(),
                            message: safe_err_msg,
                        })
                    }
                }
            }
        })
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_resolver_steps(
        &self,
        bus: &EventBus,
        widget_id: &str,
        spec: &ResolverSpec,
        all_resolvers: &[ResolverSpec],
        permissions: &WidgetPermissions,
        config_schema: &Value,
        config: &Map<String, Value>,
        known_secrets: &[String],
        visiting: &mut HashSet<String>,
    ) -> Result<(HashMap<String, ResolvedVar>, Option<u64>), String> {
        let mut scope = ResolvedVarScope::default();
        let mut exported: HashMap<String, ResolvedVar> = HashMap::new();
        let mut dynamic_ttl: Option<u64> = None;
        let mut last_step_json: Option<Value> = None;

        let build_redaction_list = |scope: &ResolvedVarScope| -> Vec<String> {
            let mut list = known_secrets.to_vec();
            for val in scope.collect_sensitive_values() {
                if !list.contains(&val) {
                    list.push(val);
                }
            }
            list
        };

        for step in &spec.steps {
            // Resolve any dependency resolvers referenced by this step before running it.
            let mut step_dep_ids = Vec::new();
            collect_step_resolver_deps(step, &mut step_dep_ids).map_err(|e| {
                redact_sensitive_string(&e.to_string(), &build_redaction_list(&scope))
            })?;

            for dep_id in step_dep_ids {
                if scope.resolvers.contains_key(&dep_id) {
                    continue;
                }
                let (dep_vars, _) = self
                    .resolve_internal(
                        bus,
                        widget_id,
                        &dep_id,
                        all_resolvers,
                        permissions,
                        config_schema,
                        config,
                        known_secrets,
                        visiting,
                    )
                    .await
                    .map_err(|e| {
                        redact_sensitive_string(&e.to_string(), &build_redaction_list(&scope))
                    })?;
                scope.resolvers.insert(dep_id, dep_vars);
            }

            let step_vars = match step.step_type {
                ResolverStepKind::Http => {
                    let resp = bus
                        .proxy()
                        .send_raw_request(
                            &step.url,
                            &step.method,
                            &step.headers,
                            step.body.as_ref(),
                            step.content_type.unwrap_or_default(),
                            permissions,
                            config_schema,
                            config,
                            &scope,
                        )
                        .await
                        .map_err(|e| {
                            redact_sensitive_string(&e.to_string(), &build_redaction_list(&scope))
                        })?;

                    if !(200..300).contains(&resp.status) {
                        let preview: String = resp.body_text.chars().take(180).collect();
                        let safe_preview =
                            redact_sensitive_string(&preview, &build_redaction_list(&scope));
                        return Err(format!(
                            "step '{}' returned HTTP {}: {}",
                            step.id,
                            resp.status,
                            if safe_preview.is_empty() {
                                "request failed"
                            } else {
                                safe_preview.as_str()
                            }
                        ));
                    }

                    if let Some(ttl_path) = step.ttl_from.as_deref() {
                        if let Some(ttl_val) = extract_positive_u64(&resp.body_json, ttl_path) {
                            dynamic_ttl =
                                Some(dynamic_ttl.map_or(ttl_val, |prev| prev.min(ttl_val)));
                        }
                    }

                    let extracted = extract_from_http_response(
                        &step.id,
                        &step.extract,
                        &resp.headers,
                        &resp.body_json,
                    )
                    .map_err(|e| redact_sensitive_string(&e, &build_redaction_list(&scope)))?;

                    last_step_json = Some(resp.body_json);
                    extracted
                }
                ResolverStepKind::LocalCommand => {
                    let cmd = step.command.as_deref().unwrap_or_default();
                    let resolved_args = resolve_command_args_with_vars(
                        &step.args,
                        config_schema,
                        config,
                        |is_step, scope_id, var_name| {
                            scope
                                .lookup(is_step, scope_id, var_name)
                                .map(|v| (v.value.clone(), v.sensitive))
                        },
                    )
                    .map_err(|e| {
                        redact_sensitive_string(&e.to_string(), &build_redaction_list(&scope))
                    })?;

                    let stdout = bus
                        .run_local_command_raw(cmd, &resolved_args, step.timeout_sec, permissions)
                        .await
                        .map_err(|e| {
                            redact_sensitive_string(&e.to_string(), &build_redaction_list(&scope))
                        })?;

                    let parsed_json = serde_json::from_str::<Value>(&stdout).ok();
                    if let (Some(ttl_path), Some(json_val)) =
                        (step.ttl_from.as_deref(), parsed_json.as_ref())
                    {
                        if let Some(ttl_val) = extract_positive_u64(json_val, ttl_path) {
                            dynamic_ttl =
                                Some(dynamic_ttl.map_or(ttl_val, |prev| prev.min(ttl_val)));
                        }
                    }

                    let extracted = extract_from_command_stdout(
                        &step.id,
                        &step.extract,
                        &stdout,
                        parsed_json.as_ref(),
                    )
                    .map_err(|e| redact_sensitive_string(&e, &build_redaction_list(&scope)))?;

                    last_step_json = parsed_json;
                    extracted
                }
            };

            for (name, var) in &step_vars {
                exported.insert(name.clone(), var.clone());
            }
            scope.steps.insert(step.id.clone(), step_vars);
        }

        if let (Some(ttl_path), Some(json_val)) =
            (spec.ttl_from.as_deref(), last_step_json.as_ref())
        {
            if let Some(ttl_val) = extract_positive_u64(json_val, ttl_path) {
                dynamic_ttl = Some(dynamic_ttl.map_or(ttl_val, |prev| prev.min(ttl_val)));
            }
        }

        Ok((exported, dynamic_ttl))
    }
}

fn compute_effective_ttl(cache_ttl_sec: Option<u64>, dynamic_ttl_sec: Option<u64>) -> u64 {
    match (cache_ttl_sec, dynamic_ttl_sec) {
        (Some(0), _) => 0,
        (Some(cfg), Some(dyn_ttl)) => cfg.min(dyn_ttl),
        (None, Some(dyn_ttl)) => dyn_ttl,
        (Some(cfg), None) => cfg,
        (None, None) => DEFAULT_RESOLVER_CACHE_TTL_SEC,
    }
}

fn extract_positive_u64(json_val: &Value, path: &str) -> Option<u64> {
    let found = lookup_json_path(json_val, path)?;
    match found {
        Value::Number(n) => n.as_u64().filter(|&v| v > 0).or_else(|| {
            n.as_f64()
                .filter(|f| f.is_finite() && *f >= 1.0)
                .map(|f| f.floor() as u64)
        }),
        Value::String(s) => s.trim().parse::<u64>().ok().filter(|&v| v > 0),
        _ => None,
    }
}

fn collect_step_resolver_deps(
    step: &ResolverStepSpec,
    out: &mut Vec<String>,
) -> Result<(), widget_pkg::WidgetPkgError> {
    if !step.url.is_empty() {
        collect_template_resolver_ids(&step.url, out)?;
    }
    for v in step.headers.values() {
        collect_template_resolver_ids(v, out)?;
    }
    if let Some(body) = &step.body {
        collect_value_resolver_ids(body, out)?;
    }
    for arg in &step.args {
        collect_template_resolver_ids(arg, out)?;
    }
    Ok(())
}

fn format_extracted_scalar(step_id: &str, name: &str, val: &Value) -> Result<String, String> {
    match val {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        Value::Bool(b) => Ok(b.to_string()),
        Value::Null => Err(format!(
            "step '{step_id}' extract '{name}' resolved to null"
        )),
        Value::Array(_) | Value::Object(_) => Err(format!(
            "step '{step_id}' extract '{name}' must resolve to a scalar string, number, or boolean"
        )),
    }
}

fn parse_set_cookie_pairs(headers: &HeaderMap) -> Vec<(String, String)> {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for raw in headers.get_all(SET_COOKIE) {
        let Ok(text) = raw.to_str() else {
            continue;
        };
        let first_segment = text.split(';').next().unwrap_or_default().trim();
        let Some((name, val)) = first_segment.split_once('=') else {
            continue;
        };
        let clean_name = name.trim();
        let clean_val = val.trim();
        if clean_name.is_empty() {
            continue;
        }
        if let Some(existing) = pairs.iter_mut().find(|(k, _)| k == clean_name) {
            existing.1 = clean_val.to_string();
        } else {
            pairs.push((clean_name.to_string(), clean_val.to_string()));
        }
    }
    pairs
}

fn extract_from_http_response(
    step_id: &str,
    extracts: &[ResolverExtractSpec],
    headers: &HeaderMap,
    body_json: &Value,
) -> Result<HashMap<String, ResolvedVar>, String> {
    let mut out = HashMap::with_capacity(extracts.len());
    for ex in extracts {
        let value = match ex.from {
            ResolverExtractSource::Json => {
                let path = ex.path.as_deref().unwrap_or_default();
                let found = lookup_json_path(body_json, path).ok_or_else(|| {
                    format!(
                        "step '{step_id}' extract '{}' missing JSON path '{path}'",
                        ex.name
                    )
                })?;
                format_extracted_scalar(step_id, &ex.name, found)?
            }
            ResolverExtractSource::Header => {
                let hdr_name = ex.path.as_deref().unwrap_or_default().trim();
                let parsed_name = HeaderName::from_bytes(hdr_name.to_ascii_lowercase().as_bytes())
                    .map_err(|_| {
                        format!(
                            "step '{step_id}' extract '{}' has invalid header name '{hdr_name}'",
                            ex.name
                        )
                    })?;
                let vals: Vec<&str> = headers
                    .get_all(&parsed_name)
                    .iter()
                    .filter_map(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if vals.is_empty() {
                    return Err(format!(
                        "step '{step_id}' extract '{}' missing response header '{hdr_name}'",
                        ex.name
                    ));
                }
                vals.join(", ")
            }
            ResolverExtractSource::Cookie => {
                let pairs = parse_set_cookie_pairs(headers);
                if pairs.is_empty() {
                    return Err(format!(
                        "step '{step_id}' extract '{}' found no Set-Cookie headers",
                        ex.name
                    ));
                }
                if let Some(target_name) = ex
                    .cookie_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    pairs
                        .iter()
                        .find(|(k, _)| k == target_name)
                        .map(|(_, v)| v.clone())
                        .ok_or_else(|| {
                            format!(
                                "step '{step_id}' extract '{}' missing cookie '{target_name}'",
                                ex.name
                            )
                        })?
                } else {
                    pairs
                        .iter()
                        .map(|(k, v)| format!("{k}={v}"))
                        .collect::<Vec<_>>()
                        .join("; ")
                }
            }
            ResolverExtractSource::Stdout => {
                return Err(format!(
                    "step '{step_id}' extract '{}' cannot use stdout on http step",
                    ex.name
                ));
            }
        };

        out.insert(
            ex.name.clone(),
            ResolvedVar {
                value,
                sensitive: ex.sensitive,
            },
        );
    }
    Ok(out)
}

fn extract_from_command_stdout(
    step_id: &str,
    extracts: &[ResolverExtractSpec],
    stdout: &str,
    parsed_json: Option<&Value>,
) -> Result<HashMap<String, ResolvedVar>, String> {
    let mut out = HashMap::with_capacity(extracts.len());
    for ex in extracts {
        let value = match ex.from {
            ResolverExtractSource::Stdout => {
                if let Some(path) = ex.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let json_val = parsed_json.ok_or_else(|| {
                        format!(
                            "step '{step_id}' extract '{}' expected JSON stdout for path '{path}'",
                            ex.name
                        )
                    })?;
                    let found = lookup_json_path(json_val, path).ok_or_else(|| {
                        format!(
                            "step '{step_id}' extract '{}' missing JSON path '{path}' in stdout",
                            ex.name
                        )
                    })?;
                    format_extracted_scalar(step_id, &ex.name, found)?
                } else {
                    if stdout.is_empty() {
                        return Err(format!(
                            "step '{step_id}' extract '{}' received empty stdout",
                            ex.name
                        ));
                    }
                    stdout.to_string()
                }
            }
            ResolverExtractSource::Json => {
                let path = ex.path.as_deref().unwrap_or_default();
                let json_val = parsed_json.ok_or_else(|| {
                    format!(
                        "step '{step_id}' extract '{}' expected JSON stdout for path '{path}'",
                        ex.name
                    )
                })?;
                let found = lookup_json_path(json_val, path).ok_or_else(|| {
                    format!(
                        "step '{step_id}' extract '{}' missing JSON path '{path}'",
                        ex.name
                    )
                })?;
                format_extracted_scalar(step_id, &ex.name, found)?
            }
            ResolverExtractSource::Header | ResolverExtractSource::Cookie => {
                return Err(format!(
                    "step '{step_id}' extract '{}' cannot use header/cookie on local_command step",
                    ex.name
                ));
            }
        };

        out.insert(
            ex.name.clone(),
            ResolvedVar {
                value,
                sensitive: ex.sensitive,
            },
        );
    }
    Ok(out)
}

fn matches_invalidation_rule(
    rule: &ResolverInvalidationRule,
    status: u16,
    body_json: &Value,
) -> bool {
    if rule.statuses.contains(&status) {
        return true;
    }
    for cond in &rule.json_equals {
        if lookup_json_path(body_json, &cond.path) == Some(&cond.value) {
            return true;
        }
    }
    false
}

impl EventBus {
    /// Reset all in-memory resolver caches and circuit breakers for `widget_id`.
    pub fn reset_widget_resolvers(&self, widget_id: &str) {
        self.resolvers.reset_widget(widget_id);
    }

    /// Inspect non-sensitive status of a specific resolver on `widget_id`.
    pub fn resolver_status(
        &self,
        widget_id: &str,
        resolver_id: &str,
        failure_threshold: Option<u32>,
    ) -> ResolverStatusSnapshot {
        self.resolvers
            .status(widget_id, resolver_id, failure_threshold)
    }

    /// Execute a downstream HTTP request (`http_poll` or `http_webhook`) with full resolver
    /// injection, single-flight caching, `invalidateOn` single-retry recovery, and strict
    /// `sensitive: true` value redaction on both success payloads and errors.
    #[allow(clippy::too_many_arguments)]
    pub async fn execute_http_with_resolvers(
        &self,
        widget_id: &str,
        url_template: &str,
        method: &str,
        headers: &HashMap<String, String>,
        body: Option<&Value>,
        content_type: HttpContentType,
        invalidate_on: &[ResolverInvalidationRule],
        all_resolvers: &[ResolverSpec],
        permissions: &WidgetPermissions,
        config_schema: &Value,
        config: &Map<String, Value>,
        known_secrets: &[String],
    ) -> Result<(u16, Value), BusError> {
        let mut needed_resolver_ids = Vec::new();
        collect_template_resolver_ids(url_template, &mut needed_resolver_ids)?;
        for hdr_val in headers.values() {
            collect_template_resolver_ids(hdr_val, &mut needed_resolver_ids)?;
        }
        if let Some(b) = body {
            collect_value_resolver_ids(b, &mut needed_resolver_ids)?;
        }
        for rule in invalidate_on {
            if !needed_resolver_ids.contains(&rule.resolver_id) {
                needed_resolver_ids.push(rule.resolver_id.clone());
            }
        }

        // At most 1 retry upon hitting `invalidateOn` (attempt 0 -> invalidate & re-resolve -> attempt 1).
        for attempt in 0..=1u8 {
            let mut scope = ResolvedVarScope::default();
            let mut generations: HashMap<String, u64> = HashMap::new();

            for rid in &needed_resolver_ids {
                let (vars, gen) = self
                    .resolvers
                    .resolve_for_widget(
                        self,
                        widget_id,
                        rid,
                        all_resolvers,
                        permissions,
                        config_schema,
                        config,
                        known_secrets,
                    )
                    .await?;
                scope.resolvers.insert(rid.clone(), vars);
                generations.insert(rid.clone(), gen);
            }

            let mut sensitive_values = known_secrets.to_vec();
            for s in scope.collect_sensitive_values() {
                if !sensitive_values.contains(&s) {
                    sensitive_values.push(s);
                }
            }

            let resp = self
                .proxy()
                .send_raw_request(
                    url_template,
                    method,
                    headers,
                    body,
                    content_type,
                    permissions,
                    config_schema,
                    config,
                    &scope,
                )
                .await
                .map_err(|e| match e {
                    BusError::Http(err) => BusError::InvalidConfig(redact_sensitive_string(
                        &format!("http client error: {err}"),
                        &sensitive_values,
                    )),
                    other => other,
                })?;

            if attempt == 0 && !invalidate_on.is_empty() {
                let matched_ids: Vec<&str> = invalidate_on
                    .iter()
                    .filter(|rule| matches_invalidation_rule(rule, resp.status, &resp.body_json))
                    .map(|rule| rule.resolver_id.as_str())
                    .collect();

                if !matched_ids.is_empty() {
                    debug!(
                        widget_id = %widget_id,
                        status = resp.status,
                        resolvers = ?matched_ids,
                        "invalidateOn matched; invalidating resolver cache and retrying once"
                    );
                    for rid in matched_ids {
                        if let Some(&seen_gen) = generations.get(rid) {
                            self.resolvers
                                .invalidate_if_generation(widget_id, rid, seen_gen);
                        }
                    }
                    continue;
                }
            }

            if !(200..300).contains(&resp.status) {
                let preview: String = resp.body_text.chars().take(240).collect();
                let redacted_preview = redact_sensitive_string(&preview, &sensitive_values);
                return Err(BusError::HttpStatus {
                    status: resp.status,
                    message: if redacted_preview.is_empty() {
                        reqwest::StatusCode::from_u16(resp.status)
                            .ok()
                            .and_then(|s| s.canonical_reason())
                            .unwrap_or("request failed")
                            .to_string()
                    } else {
                        redacted_preview
                    },
                });
            }

            let scrubbed = redact_value_sensitive_strings(&resp.body_json, &sensitive_values);
            return Ok((resp.status, scrubbed));
        }

        unreachable!("retry loop always returns on attempt 1")
    }
}
