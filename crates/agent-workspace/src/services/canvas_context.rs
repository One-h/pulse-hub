use crate::acp::ACP_DRAWER_SESSION_ID;
use crate::services::Services;
use async_trait::async_trait;
use core_bus::{
    notifications::topic_matches, redact_sensitive_string, sanitize_context_value,
    sanitize_non_secret_config, EventBus,
};
use hub_app::AppError;
use hub_contracts::bus::{BusEvent, SandboxContextResult};
use hub_contracts::canvas::{CanvasInfo, DEFAULT_CANVAS_ID};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;
use widget_pkg::WidgetPackage;

const CONTEXT_EVAL_TIMEOUT: Duration = Duration::from_millis(800);

#[async_trait]
pub trait ContextEvaluator: Send + Sync {
    async fn evaluate_context(
        &self,
        bus: &EventBus,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout: Duration,
    ) -> SandboxContextResult;
}

pub struct WsContextEvaluator;

#[async_trait]
impl ContextEvaluator for WsContextEvaluator {
    async fn evaluate_context(
        &self,
        bus: &EventBus,
        widget_id: &str,
        logic_js: &str,
        state: Value,
        config: Value,
        timeout: Duration,
    ) -> SandboxContextResult {
        bus.evaluate_context_in_frontend(widget_id, logic_js, state, config, timeout)
            .await
    }
}

struct PreparedWidgetSnapshot {
    config_schema: Value,
    secret_plaintexts: Vec<String>,
    safe_config: Value,
    sanitized_state: Value,
    updated_at: i64,
}

pub fn resolve_target_canvas(
    services: &Services,
    requested_canvas_id: Option<&str>,
) -> Result<CanvasInfo, AppError> {
    if let Some(raw_id) = requested_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
        return services
            .canvas
            .get(raw_id)?
            .ok_or_else(|| AppError::InvalidInput(format!("unknown canvasId '{raw_id}'")));
    }
    let settings = services.settings.load_desktop_settings()?;
    let preferred_id = settings.active_canvas_id.trim();
    if !preferred_id.is_empty() {
        if let Some(canvas) = services.canvas.get(preferred_id)? {
            return Ok(canvas);
        }
    }
    if let Some(default_canvas) = services.canvas.get(DEFAULT_CANVAS_ID)? {
        return Ok(default_canvas);
    }
    Ok(CanvasInfo {
        id: DEFAULT_CANVAS_ID.into(),
        name: "默认画布".into(),
        sort_order: 0,
    })
}

pub fn resolve_target_canvas_for_caller(
    services: &Services,
    requested_canvas_id: Option<&str>,
    caller_session_id: Option<&str>,
    caller_canvas_id: Option<&str>,
) -> Result<CanvasInfo, AppError> {
    if let Some(raw_id) = requested_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
        return resolve_target_canvas(services, Some(raw_id));
    }
    if let (Some(sid), Some(cid)) = (caller_session_id, caller_canvas_id) {
        if sid != ACP_DRAWER_SESSION_ID {
            let trimmed = cid.trim();
            if !trimmed.is_empty() {
                if let Some(canvas) = services.canvas.get(trimmed)? {
                    return Ok(canvas);
                }
            }
        }
    }
    resolve_target_canvas(services, None)
}

fn prepare_sanitized_widget_snapshot(
    services: &Services,
    pkg: &WidgetPackage,
    pkg_updated_at: i64,
) -> Result<PreparedWidgetSnapshot, AppError> {
    let state_record = services.widget.get_state(&pkg.manifest.id)?;
    let config_record = services.widget.get_config(&pkg.manifest.id)?;

    let secret_plaintexts = services
        .widget
        .collect_secret_plaintexts(pkg, config_record.as_ref().map(|r| &r.config));
    let effective_config = services.widget.load_effective_config(pkg)?;
    let safe_config = sanitize_non_secret_config(
        &pkg.manifest.config_schema,
        &effective_config,
        &secret_plaintexts,
    );
    let raw_state = state_record
        .as_ref()
        .map(|r| r.state.clone())
        .unwrap_or_else(|| json!({}));
    let sanitized_state =
        sanitize_context_value(&pkg.manifest.config_schema, &raw_state, &secret_plaintexts);
    let updated_at = pkg_updated_at
        .max(state_record.as_ref().map_or(0, |r| r.updated_at))
        .max(config_record.as_ref().map_or(0, |r| r.updated_at));

    Ok(PreparedWidgetSnapshot {
        config_schema: pkg.manifest.config_schema.clone(),
        secret_plaintexts,
        safe_config,
        sanitized_state,
        updated_at,
    })
}

async fn resolve_widget_context_output(
    bus: &EventBus,
    evaluator: &Arc<dyn ContextEvaluator>,
    pkg: &WidgetPackage,
    prepared: &PreparedWidgetSnapshot,
) -> (Value, bool) {
    let Some(logic_js) = pkg
        .logic_js
        .as_deref()
        .map(str::trim)
        .filter(|src| !src.is_empty() && src.contains("toContext"))
    else {
        return (prepared.sanitized_state.clone(), false);
    };

    let result = evaluator
        .evaluate_context(
            bus,
            &pkg.manifest.id,
            logic_js,
            prepared.sanitized_state.clone(),
            prepared.safe_config.clone(),
            CONTEXT_EVAL_TIMEOUT,
        )
        .await;

    if result.ok && result.has_to_context {
        let raw_context = result.context.unwrap_or(Value::Null);
        let sanitized = sanitize_context_value(
            &prepared.config_schema,
            &raw_context,
            &prepared.secret_plaintexts,
        );
        (sanitized, true)
    } else {
        (prepared.sanitized_state.clone(), false)
    }
}

pub async fn build_canvas_context_summary(
    services: &Services,
    bus: &EventBus,
    evaluator: &Arc<dyn ContextEvaluator>,
    requested_canvas_id: Option<&str>,
    caller_session_id: Option<&str>,
    caller_canvas_id: Option<&str>,
) -> Result<Value, AppError> {
    let canvas = resolve_target_canvas_for_caller(
        services,
        requested_canvas_id,
        caller_session_id,
        caller_canvas_id,
    )?;
    let app_locale = services.settings.resolve_locale_strict()?.as_str();
    let layouts = services.canvas.list_layouts_for_canvas(&canvas.id)?;

    let mut seen_widget_ids = HashSet::new();
    let mut entries: Vec<(WidgetPackage, PreparedWidgetSnapshot)> = Vec::new();
    for item in layouts {
        if !item.visible || !seen_widget_ids.insert(item.widget_id.clone()) {
            continue;
        }
        let Some((pkg, pkg_updated_at)) = services.widget.get_with_updated_at(&item.widget_id)?
        else {
            continue;
        };
        if pkg
            .manifest
            .artifact
            .as_ref()
            .is_some_and(|a| a.archived_at.is_some())
        {
            continue;
        }
        if !services.widget.is_ai_readable(&pkg)? {
            continue;
        }
        let prepared = prepare_sanitized_widget_snapshot(services, &pkg, pkg_updated_at)?;
        entries.push((pkg, prepared));
    }

    let mut resolved: Vec<Option<(Value, bool)>> = vec![None; entries.len()];
    let mut join_set = JoinSet::new();
    for (idx, (pkg, prepared)) in entries.iter().enumerate() {
        let Some(logic_js) = pkg
            .logic_js
            .as_ref()
            .filter(|src| !src.trim().is_empty() && src.contains("toContext"))
            .cloned()
        else {
            resolved[idx] = Some((prepared.sanitized_state.clone(), false));
            continue;
        };
        let eval = Arc::clone(evaluator);
        let bus_clone = bus.clone();
        let widget_id = pkg.manifest.id.clone();
        let state = prepared.sanitized_state.clone();
        let config = prepared.safe_config.clone();
        let config_schema = prepared.config_schema.clone();
        let secret_plaintexts = prepared.secret_plaintexts.clone();
        let fallback_state = prepared.sanitized_state.clone();
        join_set.spawn(async move {
            let res = eval
                .evaluate_context(
                    &bus_clone,
                    &widget_id,
                    &logic_js,
                    state,
                    config,
                    CONTEXT_EVAL_TIMEOUT,
                )
                .await;
            let pair = if res.ok && res.has_to_context {
                let sanitized = sanitize_context_value(
                    &config_schema,
                    &res.context.unwrap_or(Value::Null),
                    &secret_plaintexts,
                );
                (sanitized, true)
            } else {
                (fallback_state, false)
            };
            (idx, pair)
        });
    }

    while let Some(joined) = join_set.join_next().await {
        if let Ok((idx, pair)) = joined {
            resolved[idx] = Some(pair);
        }
    }

    let mut widgets = Vec::with_capacity(entries.len());
    for (idx, (pkg, prepared)) in entries.into_iter().enumerate() {
        let (context_val, uses_custom_context) = resolved[idx]
            .take()
            .unwrap_or((prepared.sanitized_state, false));
        widgets.push(json!({
            "id": pkg.manifest.id,
            "widgetId": pkg.manifest.id,
            "title": pkg.manifest.name,
            "name": pkg.manifest.name,
            "renderer": pkg.manifest.renderer,
            "hasCustomContext": uses_custom_context,
            "context": context_val,
            "updatedAt": prepared.updated_at,
        }));
    }

    Ok(json!({
        "mode": "summary",
        "appLocale": app_locale,
        "canvasId": canvas.id,
        "canvasName": canvas.name,
        "count": widgets.len(),
        "widgets": widgets,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn build_widget_context_detail(
    services: &Services,
    bus: &EventBus,
    evaluator: &Arc<dyn ContextEvaluator>,
    requested_canvas_id: Option<&str>,
    widget_id: &str,
    include_recent_events: bool,
    event_limit: usize,
    caller_session_id: Option<&str>,
    caller_canvas_id: Option<&str>,
) -> Result<Value, AppError> {
    let explicit_canvas = requested_canvas_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|cid| resolve_target_canvas(services, Some(cid)))
        .transpose()?;

    let (pkg, pkg_updated_at) = services
        .widget
        .get_with_updated_at(widget_id)?
        .ok_or_else(|| AppError::InvalidInput(format!("unknown widgetId '{widget_id}'")))?;

    if !services.widget.is_ai_readable(&pkg)? {
        return Err(AppError::InvalidInput(format!(
            "widget '{widget_id}' has external AI reading disabled"
        )));
    }

    let canvas = match explicit_canvas {
        Some(c) => c,
        None => {
            resolve_canvas_for_widget(services, widget_id, caller_session_id, caller_canvas_id)?
        }
    };

    let app_locale = services.settings.resolve_locale_strict()?.as_str();
    let prepared = prepare_sanitized_widget_snapshot(services, &pkg, pkg_updated_at)?;
    let (context_val, uses_custom_context) =
        resolve_widget_context_output(bus, evaluator, &pkg, &prepared).await;

    let mut out = serde_json::Map::new();
    out.insert("mode".into(), json!("detail"));
    out.insert("appLocale".into(), json!(app_locale));
    out.insert("canvasId".into(), json!(canvas.id));
    out.insert("canvasName".into(), json!(canvas.name));
    out.insert("id".into(), json!(pkg.manifest.id));
    out.insert("widgetId".into(), json!(pkg.manifest.id));
    out.insert("title".into(), json!(pkg.manifest.name));
    out.insert("name".into(), json!(pkg.manifest.name));
    out.insert("renderer".into(), json!(pkg.manifest.renderer));
    out.insert("hasCustomContext".into(), json!(uses_custom_context));
    out.insert("context".into(), context_val);
    out.insert("state".into(), prepared.sanitized_state);
    out.insert("config".into(), prepared.safe_config);
    out.insert("topics".into(), json!(pkg.manifest.topics));
    out.insert("updatedAt".into(), json!(prepared.updated_at));
    if include_recent_events {
        let recent_events = collect_recent_matching_events(
            bus,
            &pkg.manifest.topics,
            event_limit,
            &prepared.config_schema,
            &prepared.secret_plaintexts,
        );
        out.insert("recentEvents".into(), Value::Array(recent_events));
    }

    Ok(Value::Object(out))
}

fn resolve_canvas_for_widget(
    services: &Services,
    widget_id: &str,
    caller_session_id: Option<&str>,
    caller_canvas_id: Option<&str>,
) -> Result<CanvasInfo, AppError> {
    let preferred =
        resolve_target_canvas_for_caller(services, None, caller_session_id, caller_canvas_id)?;
    let preferred_layouts = services.canvas.list_layouts_for_canvas(&preferred.id)?;
    if preferred_layouts
        .iter()
        .any(|item| item.widget_id == widget_id && item.visible)
    {
        return Ok(preferred);
    }
    let active = resolve_target_canvas(services, None)?;
    if active.id != preferred.id {
        let active_layouts = services.canvas.list_layouts_for_canvas(&active.id)?;
        if active_layouts
            .iter()
            .any(|item| item.widget_id == widget_id && item.visible)
        {
            return Ok(active);
        }
    }
    let all_layouts = services.canvas.list_layouts()?;
    if let Some(found) = all_layouts
        .into_iter()
        .find(|item| item.widget_id == widget_id && item.visible)
    {
        if let Some(canvas) = services.canvas.get(&found.canvas_id)? {
            return Ok(canvas);
        }
    }
    Ok(preferred)
}

fn collect_recent_matching_events(
    bus: &EventBus,
    topics: &[String],
    limit: usize,
    config_schema: &Value,
    secret_plaintexts: &[String],
) -> Vec<Value> {
    if topics.is_empty() || limit == 0 {
        return Vec::new();
    }
    let active_topics = bus.list_topics();
    let mut seen_topics = HashSet::new();
    let mut candidates: Vec<BusEvent> = Vec::new();
    for summary in active_topics {
        if !seen_topics.insert(summary.topic.clone()) {
            continue;
        }
        if topics
            .iter()
            .any(|pat| pat == &summary.topic || topic_matches(pat, &summary.topic))
        {
            candidates.extend(bus.inspect_topic(&summary.topic, limit));
        }
    }
    candidates.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.topic.cmp(&b.topic)));
    candidates.truncate(limit);
    candidates
        .into_iter()
        .map(|evt| {
            json!({
                "topic": redact_sensitive_string(&evt.topic, secret_plaintexts),
                "payload": sanitize_context_value(config_schema, &evt.payload, secret_plaintexts),
                "source": redact_sensitive_string(&evt.source, secret_plaintexts),
                "ts": evt.ts,
            })
        })
        .collect()
}
