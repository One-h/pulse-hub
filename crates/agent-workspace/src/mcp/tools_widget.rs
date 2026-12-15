use super::args::{
    mcp_input_schema, parse_mcp_args, req_trimmed_field, TopicInspectArgs, TopicListArgs,
    VerifySampleEventArg, WidgetDeleteArgs, WidgetExportArgs, WidgetListArgs, WidgetReadArgs,
    WidgetVerifyArgs, WidgetWriteArgs,
};
use super::{McpError, McpServer};
use core_bus::EventBus;
use hub_app::canvas_geometry::{compute_card_chrome, compute_rendered_layout_entry};
use hub_app::{InstallOptions, Origin};
use hub_contracts::bus::{BusEvent, WidgetVerifyResult};
use hub_contracts::canvas::{CanvasGeometry, RenderedLayoutEntry};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use widget_pkg::{SandboxVerifyRequest, WidgetPackage};

impl McpServer {
    pub(super) fn widget_tool_definitions() -> Vec<Value> {
        vec![
            json!({
                "name": "topic_list",
                "description": "List active topics and recent timestamps",
                "inputSchema": mcp_input_schema::<TopicListArgs>()
            }),
            json!({
                "name": "topic_inspect",
                "description": "Inspect recent sanitized event samples for a topic",
                "inputSchema": mcp_input_schema::<TopicInspectArgs>()
            }),
            json!({
                "name": "widget_list",
                "description": "List installed widgets, canvas layouts (inner w/h, optional pinned), canvasGeometry, and outer renderedBoxes.",
                "inputSchema": mcp_input_schema::<WidgetListArgs>()
            }),
            json!({
                "name": "widget_read",
                "description": "Read a widget package, current state, and chrome height metadata.",
                "inputSchema": mcp_input_schema::<WidgetReadArgs>()
            }),
            json!({
                "name": "widget_write",
                "description": "Create or update a Widget Package after strict validation.",
                "inputSchema": mcp_input_schema::<WidgetWriteArgs>()
            }),
            json!({
                "name": "widget_verify",
                "description": "Validate a Widget Package and run a live frontend sandbox trial.",
                "inputSchema": mcp_input_schema::<WidgetVerifyArgs>()
            }),
            json!({
                "name": "widget_export",
                "description": "Export a widget to a shareable .pulsewidget ZIP file",
                "inputSchema": mcp_input_schema::<WidgetExportArgs>()
            }),
            json!({
                "name": "widget_delete",
                "description": "Delete a widget (requires confirmed=true)",
                "inputSchema": mcp_input_schema::<WidgetDeleteArgs>()
            }),
        ]
    }

    fn resolve_verify_sample_event(
        &self,
        pkg: &WidgetPackage,
        sample_event: Option<VerifySampleEventArg>,
    ) -> Result<BusEvent, McpError> {
        if let Some(ev) = sample_event {
            let topic = ev
                .topic
                .or_else(|| pkg.manifest.topics.first().cloned())
                .unwrap_or_else(|| "system.pulse".into());
            let payload = ev.payload.unwrap_or_else(|| json!({}));
            let ts = ev.ts.unwrap_or_else(EventBus::now_ms);
            let source = ev.source.unwrap_or_else(|| "mcp:widget_verify".into());
            return Ok(BusEvent {
                topic,
                payload,
                ts,
                source,
            });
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
        sample_state: Option<Map<String, Value>>,
    ) -> Result<Value, McpError> {
        if let Some(state) = sample_state {
            return Ok(Value::Object(state));
        }
        if let Some(record) = self.services.widget.get_state(&pkg.manifest.id)? {
            return Ok(record.state);
        }
        Ok(json!({}))
    }

    fn resolve_verify_sample_config(
        &self,
        pkg: &WidgetPackage,
        sample_config: Option<Map<String, Value>>,
    ) -> Value {
        if let Some(cfg) = sample_config {
            return Value::Object(cfg);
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

    pub(super) fn tool_topic_list(&self, args: Value) -> Result<Value, McpError> {
        let _parsed: TopicListArgs = parse_mcp_args(args)?;
        Ok(json!({ "topics": self.services.widget.list_topics() }))
    }

    pub(super) fn tool_topic_inspect(&self, args: Value) -> Result<Value, McpError> {
        let parsed: TopicInspectArgs = parse_mcp_args(args)?;
        Ok(json!({ "samples": self.services.widget.inspect_topic(&parsed.topic, parsed.limit) }))
    }

    pub(super) fn tool_widget_list(&self, args: Value) -> Result<Value, McpError> {
        let parsed: WidgetListArgs = parse_mcp_args(args)?;
        let widgets = self.services.widget.list()?;
        let layouts = match parsed.canvas_id.as_deref() {
            Some(cid) => self.services.canvas.list_layouts_for_canvas(cid)?,
            None => self.services.canvas.list_layouts()?,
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
        let parsed: WidgetReadArgs = parse_mcp_args(args)?;
        let id = req_trimmed_field(&parsed.id, "id")?;
        let widget = self.services.widget.get(&id)?;
        let state = self.services.widget.get_state(&id)?;
        let chrome = widget.as_ref().map(|pkg| compute_card_chrome(Some(pkg)));
        Ok(json!({ "widget": widget, "state": state, "chrome": chrome }))
    }

    pub(super) async fn tool_widget_verify(&self, args: Value) -> Result<Value, McpError> {
        let parsed: WidgetVerifyArgs = parse_mcp_args(args)?;
        let pkg = parsed.package;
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

        let sample_event = self.resolve_verify_sample_event(&pkg, parsed.sample_event)?;
        let sample_state = self.resolve_verify_sample_state(&pkg, parsed.sample_state)?;
        let sample_config = self.resolve_verify_sample_config(&pkg, parsed.sample_config);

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
        let parsed: WidgetWriteArgs = parse_mcp_args(args)?;
        let installed = self.services.widget.install(
            parsed.package,
            InstallOptions {
                placement: None,
                origin: Origin::McpWidgetWrite,
            },
        )?;
        Ok(json!({ "ok": true, "id": installed.manifest.id }))
    }

    pub(super) fn tool_widget_export(&self, args: Value) -> Result<Value, McpError> {
        let parsed: WidgetExportArgs = parse_mcp_args(args)?;
        let id = req_trimmed_field(&parsed.id, "id")?;
        let out_path = self
            .services
            .widget
            .export_package_to_dir(&id, &self.export_dir)?;
        Ok(json!({ "ok": true, "path": out_path.to_string_lossy() }))
    }

    pub(super) fn tool_widget_delete(&self, args: Value) -> Result<Value, McpError> {
        let parsed: WidgetDeleteArgs = parse_mcp_args(args)?;
        let id = req_trimmed_field(&parsed.id, "id")?;
        if !parsed.confirmed.unwrap_or(false) {
            return Err(McpError::ConfirmationRequired(format!(
                "widget_delete('{id}') requires explicit user confirmation"
            )));
        }
        let deleted = self.services.widget.delete(&id, Origin::McpWidgetDelete)?;
        Ok(json!({ "ok": true, "deleted": deleted }))
    }
}
