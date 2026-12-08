use super::{McpError, McpServer, ResolvedCallerSession};
use crate::layout::{
    compute_acp_card_chrome, compute_auto_layout_for_canvas, compute_rendered_layout_entry,
    AutoLayoutStrategy, RenderedBox, RenderedLayoutEntry,
};
use core_bus::{
    notifications::topic_matches, redact_sensitive_string, sanitize_context_value,
    sanitize_non_secret_config, EventBus,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;
use widget_pkg::{BusEvent, CanvasInfo, CanvasLayoutItem, WidgetPackage, DEFAULT_CANVAS_ID};

const DEFAULT_CONTEXT_EVENT_LIMIT: usize = 5;
const MAX_CONTEXT_EVENT_LIMIT: usize = 20;
const CONTEXT_EVAL_TIMEOUT: Duration = Duration::from_millis(800);

impl McpServer {
    pub(super) fn canvas_tool_definitions() -> Vec<Value> {
        vec![
            json!({ "name": "canvas_list", "description": "List all user canvases", "inputSchema": { "type": "object", "properties": {} } }),
            json!({ "name": "canvas_create", "description": "Create a new customizable canvas", "inputSchema": { "type": "object", "required": ["name"], "properties": { "id": { "type": "string" }, "name": { "type": "string" } } } }),
            json!({
                "name": "canvas_layout",
                "description": "Update canvas widget coordinates, inner content sizes (w, h), visibility, and optional viewport pinning (pinned?: boolean, defaults to false; when true, x/y are fixed viewport coordinates that do not pan/zoom with the canvas stage). Defaults to 'default' canvas unless canvasId is specified, returning computed outer renderedBoxes. Important: w and h specify the inner .widget-content area, NOT the outer card frame; outer rendered height equals h + headerHeight (30px) + actionBarHeight (40px when manifest.actions is non-empty, else 0px) + frameBorderPx (2px), and outer width equals w + frameBorderPx (2px). Overlapping placements are permitted; when non-overlapping spacing is desired, use renderedBox.y + renderedBox.height + recommendedGap (24px) and safeOriginY: 80 to clear the top floating dock.",
                "inputSchema": {
                    "type": "object",
                    "required": ["items"],
                    "properties": {
                        "canvasId": { "type": "string" },
                        "items": {
                            "type": "array",
                            "description": "Layout items where w and h represent the inner .widget-content area in logical pixels.",
                            "items": {
                                "type": "object",
                                "required": ["widgetId", "x", "y", "w", "h"],
                                "properties": {
                                    "canvasId": { "type": "string" },
                                    "widgetId": { "type": "string" },
                                    "x": { "type": "number" },
                                    "y": { "type": "number" },
                                    "w": { "type": "integer", "description": "Inner .widget-content width (outer card width is w + 2px border)" },
                                    "h": { "type": "integer", "description": "Inner .widget-content height (outer card height is h + 30px header + 40px if manifest.actions non-empty + 2px border)" },
                                    "visible": { "type": "boolean" },
                                    "zIndex": { "type": "integer" },
                                    "pinned": { "type": "boolean", "description": "Optional. When true, pin the card to fixed viewport coordinates above the canvas stage (immune to canvas pan/zoom)" }
                                }
                            }
                        }
                    }
                }
            }),
            json!({ "name": "canvas_auto_layout", "description": "One-click auto layout for all visible, unpinned canvas widgets and active ACP session cards (grid, masonry, or focus); viewport-pinned, hidden, and archived cards are automatically skipped and preserved.", "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "strategy": { "type": "string", "enum": ["grid", "masonry", "focus"], "default": "grid" }, "columns": { "type": "integer" }, "gap": { "type": "number" } } } }),
        ]
    }

    pub(super) fn canvas_context_tool_definition() -> Value {
        json!({
            "name": "canvas_context",
            "description": "Read Pulse Hub canvas context for external agents, including the active appLocale. Omit widgetId for a summary of all AI-shared widgets on the target canvas (defaults to active canvas); pass widgetId for full sanitized widget detail, optional toContext(state, config) output, subscribed topics, and optional recent bus events.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "canvasId": {
                        "type": "string",
                        "description": "Optional canvas ID (defaults to active canvas from desktop settings, or 'default')"
                    },
                    "widgetId": {
                        "type": "string",
                        "description": "Optional widget ID for single-widget detail mode"
                    },
                    "includeRecentEvents": {
                        "type": "boolean",
                        "description": "Optional (detail mode): include up to eventLimit recent sanitized bus events matching widget topics"
                    },
                    "eventLimit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 20,
                        "description": "Optional (detail mode): max recent bus events when includeRecentEvents is true (default 5, max 20)"
                    }
                }
            }
        })
    }

    pub(super) fn tool_canvas_list(&self) -> Result<Value, McpError> {
        let canvases = self.bus.store().list_canvases()?;
        Ok(json!({ "canvases": canvases }))
    }

    pub(super) fn tool_canvas_create(&self, args: Value) -> Result<Value, McpError> {
        let name = args
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'name'".into()))?;
        let id = args
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("canvas-{}", EventBus::now_ms()));
        let canvas = self.bus.store().create_canvas(&id, name)?;
        self.bus.publish(
            "hub.canvas.updated",
            json!({ "canvas": canvas }),
            "mcp:canvas_create",
        );
        Ok(json!({ "ok": true, "canvas": canvas }))
    }

    pub(super) fn tool_canvas_layout(&self, args: Value) -> Result<Value, McpError> {
        let fallback_canvas_id = args
            .get("canvasId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let raw_items = args
            .get("items")
            .and_then(Value::as_array)
            .ok_or_else(|| McpError::InvalidParams("missing 'items'".into()))?;
        let mut items = Vec::with_capacity(raw_items.len());
        let mut widget_cache: HashMap<String, Option<WidgetPackage>> = HashMap::new();
        let mut rendered_boxes = Vec::with_capacity(raw_items.len());
        for raw in raw_items {
            let has_explicit_canvas = raw.get("canvasId").and_then(Value::as_str).is_some();
            let mut item: CanvasLayoutItem = serde_json::from_value(raw.clone())
                .map_err(|e| McpError::InvalidParams(e.to_string()))?;
            if !has_explicit_canvas {
                if let Some(ref cid) = fallback_canvas_id {
                    item.canvas_id = cid.clone();
                }
            }
            self.bus.store().upsert_layout(&item)?;
            if !widget_cache.contains_key(&item.widget_id) {
                let pkg = self.bus.store().get_widget(&item.widget_id)?;
                widget_cache.insert(item.widget_id.clone(), pkg);
            }
            let pkg_ref = widget_cache.get(&item.widget_id).and_then(Option::as_ref);
            rendered_boxes.push(compute_rendered_layout_entry(&item, pkg_ref));
            items.push(item);
        }
        self.bus.publish(
            "hub.layout.updated",
            json!({ "items": items }),
            "mcp:canvas_layout",
        );
        Ok(json!({
            "ok": true,
            "count": items.len(),
            "renderedBoxes": rendered_boxes
        }))
    }

    pub(super) fn tool_canvas_auto_layout(&self, args: Value) -> Result<Value, McpError> {
        let cid = args
            .get("canvasId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_CANVAS_ID);
        let strategy = AutoLayoutStrategy::parse(args.get("strategy").and_then(Value::as_str));
        let columns = args
            .get("columns")
            .and_then(Value::as_u64)
            .map(|v| v as usize);
        let gap = args.get("gap").and_then(Value::as_f64);
        let all_widgets = self.bus.store().list_widgets()?;
        let existing_layouts = self.bus.store().list_layouts_for_canvas(cid)?;
        let acp_sessions = self.bus.store().list_acp_sessions(Some(cid))?;
        let target_widgets: Vec<WidgetPackage> = if cid == DEFAULT_CANVAS_ID {
            all_widgets.clone()
        } else {
            all_widgets
                .iter()
                .filter(|w| {
                    existing_layouts
                        .iter()
                        .any(|l| l.widget_id == w.manifest.id && l.visible)
                })
                .cloned()
                .collect()
        };
        let mut outcome = compute_auto_layout_for_canvas(
            &target_widgets,
            &existing_layouts,
            &acp_sessions,
            strategy,
            columns,
            gap,
        );
        let widget_map: HashMap<&str, &WidgetPackage> = all_widgets
            .iter()
            .map(|pkg| (pkg.manifest.id.as_str(), pkg))
            .collect();
        let mut rendered_boxes =
            Vec::with_capacity(outcome.widgets.len() + outcome.acp_sessions.len());
        for item in &mut outcome.widgets {
            item.canvas_id = cid.to_string();
            self.bus.store().upsert_layout(item)?;
            let pkg = widget_map.get(item.widget_id.as_str()).copied();
            rendered_boxes.push(compute_rendered_layout_entry(item, pkg));
        }
        let now_ms = EventBus::now_ms();
        let acp_chrome = compute_acp_card_chrome();
        for item in &mut outcome.acp_sessions {
            item.canvas_id = cid.to_string();
            self.bus.store().update_acp_session_layout(item, now_ms)?;
            rendered_boxes.push(RenderedLayoutEntry {
                canvas_id: cid.to_string(),
                widget_id: item.widget_id.clone(),
                visible: item.visible,
                z_index: item.z_index,
                pinned: item.pinned,
                rendered_box: RenderedBox {
                    x: item.x,
                    y: item.y,
                    width: f64::from(item.w) + acp_chrome.border_px,
                    height: f64::from(item.h.max(140)) + acp_chrome.total_height(),
                },
                chrome: acp_chrome,
            });
        }
        self.bus.publish(
            "hub.layout.updated",
            json!({
                "canvasId": cid,
                "strategy": strategy.as_str(),
                "items": outcome.widgets,
                "acpItems": outcome.acp_sessions,
            }),
            "mcp:canvas_auto_layout",
        );
        if !outcome.acp_sessions.is_empty() {
            self.bus.publish(
                "hub.acp.updated",
                json!({
                    "canvasId": cid,
                    "action": "auto_layout",
                    "items": outcome.acp_sessions,
                }),
                "mcp:canvas_auto_layout",
            );
        }
        let count = outcome.widgets.len() + outcome.acp_sessions.len();
        Ok(json!({
            "ok": true,
            "canvasId": cid,
            "strategy": strategy.as_str(),
            "count": count,
            "items": outcome.widgets,
            "acpItems": outcome.acp_sessions,
            "renderedBoxes": rendered_boxes
        }))
    }

    pub(super) fn resolve_target_canvas(
        &self,
        requested_canvas_id: Option<&str>,
    ) -> Result<CanvasInfo, McpError> {
        let store = self.bus.store();
        if let Some(raw_id) = requested_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            return store
                .get_canvas(raw_id)?
                .ok_or_else(|| McpError::InvalidParams(format!("unknown canvasId '{raw_id}'")));
        }
        let settings = store.load_desktop_settings()?;
        let preferred_id = settings.active_canvas_id.trim();
        if !preferred_id.is_empty() {
            if let Some(canvas) = store.get_canvas(preferred_id)? {
                return Ok(canvas);
            }
        }
        if let Some(default_canvas) = store.get_canvas(DEFAULT_CANVAS_ID)? {
            return Ok(default_canvas);
        }
        Ok(CanvasInfo {
            id: DEFAULT_CANVAS_ID.into(),
            name: "默认画布".into(),
            sort_order: 0,
        })
    }

    pub(super) fn resolve_target_canvas_for_caller(
        &self,
        requested_canvas_id: Option<&str>,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<CanvasInfo, McpError> {
        if let Some(raw_id) = requested_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            return self.resolve_target_canvas(Some(raw_id));
        }
        if let Some(session) = caller {
            if session.session_id != crate::acp::ACP_DRAWER_SESSION_ID {
                let cid = session.canvas_id.trim();
                if !cid.is_empty() {
                    if let Some(canvas) = self.bus.store().get_canvas(cid)? {
                        return Ok(canvas);
                    }
                }
            }
        }
        self.resolve_target_canvas(None)
    }

    pub(super) async fn tool_canvas_context(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let requested_canvas_id = args.get("canvasId").and_then(Value::as_str);
        let requested_widget_id = args
            .get("widgetId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(widget_id) = requested_widget_id {
            let include_recent_events = args
                .get("includeRecentEvents")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let event_limit = args
                .get("eventLimit")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
                .unwrap_or(DEFAULT_CONTEXT_EVENT_LIMIT)
                .clamp(1, MAX_CONTEXT_EVENT_LIMIT);
            return self
                .build_widget_context_detail(
                    requested_canvas_id,
                    widget_id,
                    include_recent_events,
                    event_limit,
                    caller,
                )
                .await;
        }

        self.build_canvas_context_summary(requested_canvas_id, caller)
            .await
    }

    fn prepare_sanitized_widget_snapshot(
        &self,
        pkg: &WidgetPackage,
        pkg_updated_at: i64,
    ) -> Result<PreparedWidgetSnapshot, McpError> {
        let store = self.bus.store();
        let state_record = store.get_widget_state(&pkg.manifest.id)?;
        let config_record = store.get_widget_config(&pkg.manifest.id)?;

        let secret_plaintexts = self
            .bus
            .collect_widget_secret_plaintexts(pkg, config_record.as_ref().map(|r| &r.config));
        let effective_config = self.bus.load_effective_config_map(pkg)?;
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
        &self,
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

        let result = self
            .context_evaluator
            .evaluate_context(
                &self.bus,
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

    async fn build_canvas_context_summary(
        &self,
        requested_canvas_id: Option<&str>,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let canvas = self.resolve_target_canvas_for_caller(requested_canvas_id, caller)?;
        let store = self.bus.store();
        let app_locale = store.load_desktop_settings()?.locale.resolve().as_str();
        let layouts = store.list_layouts_for_canvas(&canvas.id)?;

        let mut seen_widget_ids = HashSet::new();
        let mut entries: Vec<(WidgetPackage, PreparedWidgetSnapshot)> = Vec::new();
        for item in layouts {
            if !item.visible || !seen_widget_ids.insert(item.widget_id.clone()) {
                continue;
            }
            let Some((pkg, pkg_updated_at)) = store.get_widget_with_updated_at(&item.widget_id)?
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
            if !self.bus.is_widget_ai_readable(&pkg)? {
                continue;
            }
            let prepared = self.prepare_sanitized_widget_snapshot(&pkg, pkg_updated_at)?;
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
            let evaluator = Arc::clone(&self.context_evaluator);
            let bus = self.bus.clone();
            let widget_id = pkg.manifest.id.clone();
            let state = prepared.sanitized_state.clone();
            let config = prepared.safe_config.clone();
            let config_schema = prepared.config_schema.clone();
            let secret_plaintexts = prepared.secret_plaintexts.clone();
            let fallback_state = prepared.sanitized_state.clone();
            join_set.spawn(async move {
                let res = evaluator
                    .evaluate_context(
                        &bus,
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
            let (context_val, has_custom_context) = resolved[idx]
                .take()
                .unwrap_or((prepared.sanitized_state, false));
            widgets.push(json!({
                "id": pkg.manifest.id,
                "widgetId": pkg.manifest.id,
                "title": pkg.manifest.name,
                "name": pkg.manifest.name,
                "renderer": pkg.manifest.renderer,
                "hasCustomContext": has_custom_context,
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

    async fn build_widget_context_detail(
        &self,
        requested_canvas_id: Option<&str>,
        widget_id: &str,
        include_recent_events: bool,
        event_limit: usize,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let explicit_canvas = requested_canvas_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|cid| self.resolve_target_canvas(Some(cid)))
            .transpose()?;

        let (pkg, pkg_updated_at) = self
            .bus
            .store()
            .get_widget_with_updated_at(widget_id)?
            .ok_or_else(|| McpError::InvalidParams(format!("unknown widgetId '{widget_id}'")))?;

        if !self.bus.is_widget_ai_readable(&pkg)? {
            return Err(McpError::InvalidParams(format!(
                "widget '{widget_id}' has external AI reading disabled"
            )));
        }

        let canvas = match explicit_canvas {
            Some(c) => c,
            None => self.resolve_canvas_for_widget(widget_id, caller)?,
        };

        let app_locale = self
            .bus
            .store()
            .load_desktop_settings()?
            .locale
            .resolve()
            .as_str();
        let prepared = self.prepare_sanitized_widget_snapshot(&pkg, pkg_updated_at)?;
        let (context_val, has_custom_context) =
            self.resolve_widget_context_output(&pkg, &prepared).await;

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
        out.insert("hasCustomContext".into(), json!(has_custom_context));
        out.insert("context".into(), context_val);
        out.insert("state".into(), prepared.sanitized_state);
        out.insert("config".into(), prepared.safe_config);
        out.insert("topics".into(), json!(pkg.manifest.topics));
        out.insert("updatedAt".into(), json!(prepared.updated_at));
        if include_recent_events {
            let recent_events = collect_recent_matching_events(
                &self.bus,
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
        &self,
        widget_id: &str,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<CanvasInfo, McpError> {
        let preferred = self.resolve_target_canvas_for_caller(None, caller)?;
        let store = self.bus.store();
        let preferred_layouts = store.list_layouts_for_canvas(&preferred.id)?;
        if preferred_layouts
            .iter()
            .any(|item| item.widget_id == widget_id && item.visible)
        {
            return Ok(preferred);
        }
        let active = self.resolve_target_canvas(None)?;
        if active.id != preferred.id {
            let active_layouts = store.list_layouts_for_canvas(&active.id)?;
            if active_layouts
                .iter()
                .any(|item| item.widget_id == widget_id && item.visible)
            {
                return Ok(active);
            }
        }
        let all_layouts = store.list_layouts()?;
        if let Some(found) = all_layouts
            .into_iter()
            .find(|item| item.widget_id == widget_id && item.visible)
        {
            if let Some(canvas) = store.get_canvas(&found.canvas_id)? {
                return Ok(canvas);
            }
        }
        Ok(preferred)
    }
}

struct PreparedWidgetSnapshot {
    config_schema: Value,
    secret_plaintexts: Vec<String>,
    safe_config: Value,
    sanitized_state: Value,
    updated_at: i64,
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
