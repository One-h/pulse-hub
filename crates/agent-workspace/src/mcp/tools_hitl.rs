use super::{McpError, McpServer};
use hub_contracts::hitl::{HitlAskRequest, HitlPresentRequest};
use serde_json::{json, Value};

fn extract_hitl_fallback_body(args: &Value) -> Option<Value> {
    if args.get("body").is_some() {
        return None;
    }
    let obj = args.as_object()?;
    let mut fallback_body = serde_json::Map::new();
    for key in [
        "blocks",
        "subtitle",
        "badge",
        "badgeTone",
        "footer",
        "metrics",
        "items",
    ] {
        if let Some(v) = obj.get(key) {
            fallback_body.insert(key.to_string(), v.clone());
        }
    }
    (!fallback_body.is_empty()).then_some(Value::Object(fallback_body))
}

impl McpServer {
    pub(super) fn ui_ask_tool_definition() -> Value {
        json!({
            "name": "ui_ask",
            "description": "Present a blocking human-in-the-loop card (confirm, choice, or form) in the inbox tray and await response or timeout.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string" },
                    "sourceAgent": { "type": "string", "default": "external-agent", "description": "Originating agent (claude-code, codex, agy, opencode, dsh)" },
                    "urgency": { "type": "string", "enum": ["silent", "normal", "attention"], "default": "normal" },
                    "timeoutSec": { "type": "number", "default": 300, "minimum": 0.05, "maximum": 86400 },
                    "body": { "type": "object", "additionalProperties": true, "description": "SchemaCard payload ({ blocks, subtitle?, badge?, footer? })" },
                    "response": {
                        "type": "object",
                        "properties": {
                            "kind": { "type": "string", "enum": ["confirm", "choice", "form"], "default": "confirm" },
                            "options": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "required": ["id", "label"],
                                    "properties": {
                                        "id": { "type": "string" },
                                        "label": { "type": "string" },
                                        "tone": { "type": "string", "enum": ["primary", "default", "danger"], "default": "default" }
                                    }
                                }
                            },
                            "fields": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "required": ["id", "type"],
                                    "additionalProperties": true,
                                    "properties": {
                                        "id": { "type": "string" },
                                        "label": { "type": "string" },
                                        "type": { "type": "string", "enum": ["text", "select", "boolean", "number"] },
                                        "required": { "type": "boolean", "default": false },
                                        "options": { "type": "array", "items": {} }
                                    }
                                }
                            },
                            "allowComment": { "type": "boolean", "default": false },
                            "submitLabel": { "type": "string" },
                            "cancelLabel": { "type": "string" }
                        }
                    }
                }
            }
        })
    }

    pub(super) fn ui_present_tool_definition() -> Value {
        json!({
            "name": "ui_present",
            "description": "Push or update a non-blocking ephemeral status/summary card by cardId in the inbox tray.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "cardId": { "type": "string" },
                    "title": { "type": "string" },
                    "sourceAgent": { "type": "string", "default": "external-agent", "description": "Originating agent (claude-code, codex, agy, opencode, dsh)" },
                    "status": { "type": "string", "enum": ["running", "success", "warning", "error"], "default": "running" },
                    "urgency": { "type": "string", "enum": ["silent", "normal", "attention"], "default": "normal" },
                    "dismissible": { "type": "boolean", "default": true },
                    "body": { "type": "object", "additionalProperties": true, "description": "SchemaCard payload ({ blocks, subtitle?, badge?, footer? })" }
                }
            }
        })
    }

    pub(super) async fn tool_ui_ask(&self, args: Value) -> Result<Value, McpError> {
        let mut req: HitlAskRequest = serde_json::from_value(args.clone())
            .map_err(|e| McpError::InvalidParams(e.to_string()))?;
        if let Some(body) = extract_hitl_fallback_body(&args) {
            req.body = body;
        }
        let result = self.services.hitl.ask(req).await?;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) fn tool_ui_present(&self, args: Value) -> Result<Value, McpError> {
        let mut req: HitlPresentRequest = serde_json::from_value(args.clone())
            .map_err(|e| McpError::InvalidParams(e.to_string()))?;
        if let Some(body) = extract_hitl_fallback_body(&args) {
            req.body = body;
        }
        let card = self.services.hitl.present(req)?;
        Ok(json!({
            "ok": true,
            "cardId": card.card_id,
            "status": card.status,
            "updatedAt": card.updated_at,
            "card": card
        }))
    }
}
