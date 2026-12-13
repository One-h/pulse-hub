use super::{truncate_utf8, EventBus};
use crate::error::BusError;
use hub_contracts::bus::BusEvent;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tracing::debug;
use widget_pkg::{
    validate_ai_result_target, validate_bus_publish_topic, ActionSpec, AiResultTarget,
};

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

impl EventBus {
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
                let known_secrets = self.collect_widget_secret_plaintexts(
                    &pkg,
                    Some(&Value::Object(effective_config.clone())),
                );

                debug!(
                    widget_id = %widget_id,
                    action_id = %action.id,
                    method = %action.method,
                    "executing declared widget http_webhook action"
                );

                let (status, response) = self
                    .execute_http_with_resolvers(
                        widget_id,
                        &action.url,
                        &action.method,
                        &action.headers,
                        action.body.as_ref(),
                        action.content_type.unwrap_or_default(),
                        &action.invalidate_on,
                        &pkg.manifest.resolvers,
                        &pkg.manifest.permissions,
                        &pkg.manifest.config_schema,
                        &effective_config,
                        &known_secrets,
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
