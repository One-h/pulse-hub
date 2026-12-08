use super::{McpError, McpServer};
use crate::layout::{
    compute_card_chrome, compute_rendered_layout_entry, CanvasGeometry, RenderedLayoutEntry,
};
use core_bus::EventBus;
use serde_json::{json, Value};
use std::collections::HashMap;
use widget_pkg::{BusEvent, SandboxVerifyRequest, WidgetPackage, WidgetVerifyResult};

impl McpServer {
    pub(super) fn widget_tool_definitions() -> Vec<Value> {
        vec![
            json!({ "name": "topic_list", "description": "List active topics and recent timestamps", "inputSchema": { "type": "object", "properties": {} } }),
            json!({ "name": "topic_inspect", "description": "Inspect recent sanitized event samples for a topic", "inputSchema": { "type": "object", "required": ["topic"], "properties": { "topic": { "type": "string" }, "limit": { "type": "integer", "default": 5 } } } }),
            json!({
                "name": "widget_list",
                "description": "List all installed widget packages (including optional manifest.defaultPinned) and canvas layouts (including pinned?: boolean), along with canvasGeometry constants (safeOriginX=60, safeOriginY=80, recommendedGap=24, gridSnap=20, headerHeight=30, defaultActionBarHeight=40, frameBorderPx=2) and per-card outer renderedBoxes. Note: layout w and h specify the inner .widget-content area, NOT the outer frame; outer rendered height = h + headerHeight (30px) + actionBarHeight (40px when manifest.actions is non-empty, else 0px) + frameBorderPx (2px), and outer width = w + frameBorderPx (2px). When non-overlapping placement is desired, stack below renderedBox.y + renderedBox.height + recommendedGap (starting at safeOriginY: 80 to clear the top floating dock). When pinned=true, x/y are viewport-fixed logical coordinates above the canvas.",
                "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } } }
            }),
            json!({
                "name": "widget_read",
                "description": "Read a widget package (manifest, logicJs, viewJs/viewHtml), its current state, and outer chrome height metadata (headerHeight, actionBarHeight, borderPx)",
                "inputSchema": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } }
            }),
            json!({ "name": "widget_write", "description": "Create or update a Widget Package after strict validation", "inputSchema": { "type": "object", "required": ["package"], "properties": { "package": { "type": "object" } } } }),
            json!({
                "name": "widget_verify",
                "description": "Validate a Widget Package schema/permissions/static rules and execute a live trial in the frontend Worker or html-sandbox iframe with sample data",
                "inputSchema": {
                    "type": "object",
                    "required": ["package"],
                    "properties": {
                        "package": { "type": "object" },
                        "sampleEvent": { "type": "object" },
                        "sampleState": { "type": "object" },
                        "sampleConfig": { "type": "object" }
                    }
                }
            }),
            json!({ "name": "widget_export", "description": "Export a widget to a shareable .pulsewidget ZIP file", "inputSchema": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } } }),
            json!({ "name": "widget_delete", "description": "Delete a widget (requires confirmed=true)", "inputSchema": { "type": "object", "required": ["id", "confirmed"], "properties": { "id": { "type": "string" }, "confirmed": { "type": "boolean" } } } }),
        ]
    }

    fn resolve_verify_sample_event(
        &self,
        pkg: &WidgetPackage,
        args: &Value,
    ) -> Result<BusEvent, McpError> {
        if let Some(ev_val) = args.get("sampleEvent") {
            if let Ok(full) = serde_json::from_value::<BusEvent>(ev_val.clone()) {
                return Ok(full);
            }
            if let Some(obj) = ev_val.as_object() {
                let topic = obj
                    .get("topic")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or_else(|| pkg.manifest.topics.first().cloned())
                    .unwrap_or_else(|| "system.pulse".into());
                let payload = obj.get("payload").cloned().unwrap_or_else(|| json!({}));
                let ts = obj
                    .get("ts")
                    .and_then(Value::as_i64)
                    .unwrap_or_else(EventBus::now_ms);
                let source = obj
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("mcp:widget_verify")
                    .to_string();
                return Ok(BusEvent {
                    topic,
                    payload,
                    ts,
                    source,
                });
            }
            return Err(McpError::InvalidParams(
                "sampleEvent must be a BusEvent object".into(),
            ));
        }

        for topic in &pkg.manifest.topics {
            if let Some(latest) = self.bus.inspect_topic(topic, 1).into_iter().next() {
                return Ok(latest);
            }
        }

        let fallback_topic = pkg
            .manifest
            .topics
            .first()
            .cloned()
            .unwrap_or_else(|| "system.pulse".into());
        Ok(BusEvent {
            topic: fallback_topic,
            payload: json!({
                "value": 42.5,
                "status": "ok",
                "cpuPercent": 42.5,
                "cpuCores": 8,
                "memoryUsedMb": 4096,
                "memoryTotalMb": 16384,
                "memoryPercent": 25.0,
                "service": "pulse-hub",
                "latencyMs": 12
            }),
            ts: EventBus::now_ms(),
            source: "mcp:widget_verify".into(),
        })
    }

    fn resolve_verify_sample_state(
        &self,
        pkg: &WidgetPackage,
        args: &Value,
    ) -> Result<Value, McpError> {
        if let Some(state) = args.get("sampleState") {
            return Ok(state.clone());
        }
        if let Some(record) = self.bus.store().get_widget_state(&pkg.manifest.id)? {
            return Ok(record.state);
        }
        Ok(json!({}))
    }

    fn resolve_verify_sample_config(&self, pkg: &WidgetPackage, args: &Value) -> Value {
        if let Some(cfg) = args.get("sampleConfig") {
            return cfg.clone();
        }
        let mut defaults = serde_json::Map::new();
        if let Some(props) = pkg
            .manifest
            .config_schema
            .get("properties")
            .and_then(Value::as_object)
        {
            for (key, spec) in props {
                if let Some(def) = spec.get("default") {
                    defaults.insert(key.clone(), def.clone());
                }
            }
        }
        Value::Object(defaults)
    }

    pub(super) fn tool_topic_list(&self) -> Result<Value, McpError> {
        Ok(json!({ "topics": self.bus.list_topics() }))
    }

    pub(super) fn tool_topic_inspect(&self, args: Value) -> Result<Value, McpError> {
        let topic = args
            .get("topic")
            .and_then(Value::as_str)
            .ok_or_else(|| McpError::InvalidParams("missing 'topic'".into()))?;
        let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(5) as usize;
        Ok(json!({ "samples": self.bus.inspect_topic(topic, limit) }))
    }

    pub(super) fn tool_widget_list(&self, args: Value) -> Result<Value, McpError> {
        let widgets = self.bus.store().list_widgets()?;
        let layouts = match args.get("canvasId").and_then(Value::as_str) {
            Some(cid) => self.bus.store().list_layouts_for_canvas(cid)?,
            None => self.bus.store().list_layouts()?,
        };
        let widget_map: HashMap<&str, &WidgetPackage> = widgets
            .iter()
            .map(|pkg| (pkg.manifest.id.as_str(), pkg))
            .collect();
        let rendered_boxes: Vec<RenderedLayoutEntry> = layouts
            .iter()
            .map(|layout| {
                let pkg = widget_map.get(layout.widget_id.as_str()).copied();
                compute_rendered_layout_entry(layout, pkg)
            })
            .collect();
        Ok(json!({
            "widgets": widgets,
            "layouts": layouts,
            "canvasGeometry": CanvasGeometry::default(),
            "renderedBoxes": rendered_boxes
        }))
    }

    pub(super) fn tool_widget_read(&self, args: Value) -> Result<Value, McpError> {
        let id = args
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
        let widget = self.bus.store().get_widget(id)?;
        let state = self.bus.store().get_widget_state(id)?;
        let chrome = widget.as_ref().map(|pkg| compute_card_chrome(Some(pkg)));
        Ok(json!({ "widget": widget, "state": state, "chrome": chrome }))
    }

    pub(super) async fn tool_widget_verify(&self, args: Value) -> Result<Value, McpError> {
        let pkg: WidgetPackage = serde_json::from_value(
            args.get("package")
                .cloned()
                .ok_or_else(|| McpError::InvalidParams("missing 'package'".into()))?,
        )
        .map_err(|e| McpError::InvalidParams(e.to_string()))?;
        if let Err(err) = pkg.validate() {
            let failure = WidgetVerifyResult::failure(
                pkg.manifest.id.clone(),
                false,
                false,
                0.0,
                err.to_string(),
            );
            return Ok(serde_json::to_value(failure)?);
        }

        let sample_event = self.resolve_verify_sample_event(&pkg, &args)?;
        let sample_state = self.resolve_verify_sample_state(&pkg, &args)?;
        let sample_config = self.resolve_verify_sample_config(&pkg, &args);

        let result = self
            .verifier
            .verify(SandboxVerifyRequest {
                request_id: String::new(),
                package: pkg,
                sample_event,
                sample_state,
                sample_config,
            })
            .await;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) fn tool_widget_write(&self, args: Value) -> Result<Value, McpError> {
        let pkg: WidgetPackage = serde_json::from_value(
            args.get("package")
                .cloned()
                .ok_or_else(|| McpError::InvalidParams("missing 'package'".into()))?,
        )
        .map_err(|e| McpError::InvalidParams(e.to_string()))?;
        pkg.validate()?;
        self.bus.store().upsert_widget(&pkg, EventBus::now_ms())?;
        self.bus.schedule_widget_sources(&pkg)?;
        self.bus.publish(
            "hub.widget.updated",
            json!({ "widgetId": pkg.manifest.id }),
            "mcp:widget_write",
        );
        Ok(json!({ "ok": true, "id": pkg.manifest.id }))
    }

    pub(super) fn tool_widget_export(&self, args: Value) -> Result<Value, McpError> {
        let id = args
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
        let pkg = self
            .bus
            .store()
            .get_widget(id)?
            .ok_or_else(|| McpError::InvalidParams(format!("widget '{id}' not found")))?;
        let bytes = pkg.export_zip_bytes()?;
        std::fs::create_dir_all(&self.export_dir)?;
        let out_path = self.export_dir.join(format!("{id}.pulsewidget"));
        std::fs::write(&out_path, bytes)?;
        Ok(json!({ "ok": true, "path": out_path.to_string_lossy() }))
    }

    pub(super) fn tool_widget_delete(&self, args: Value) -> Result<Value, McpError> {
        let id = args
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;
        let confirmed = args
            .get("confirmed")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !confirmed {
            return Err(McpError::ConfirmationRequired(format!(
                "widget_delete('{id}') requires explicit user confirmation"
            )));
        }
        self.bus.stop_widget_sources(id);
        let _ = self
            .bus
            .cleanup_widget_feedback_rules(id, "mcp:widget_delete")?;
        let deleted = self.bus.store().delete_widget(id)?;
        self.bus.publish(
            "hub.widget.deleted",
            json!({ "widgetId": id }),
            "mcp:widget_delete",
        );
        Ok(json!({ "ok": true, "deleted": deleted }))
    }
}
