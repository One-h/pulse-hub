use super::{McpError, McpServer};
use serde_json::{json, Value};
use widget_pkg::{HitlAskRequest, HitlPresentRequest};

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
        let fields_schema = json!({
            "type": "array",
            "description": "Form inputs used when kind == 'form'.",
            "items": {
                "type": "object",
                "required": ["id", "type"],
                "properties": {
                    "id": { "type": "string" },
                    "label": { "type": "string" },
                    "type": { "type": "string", "enum": ["text", "select", "boolean", "number"] },
                    "required": { "type": "boolean", "default": false },
                    "placeholder": { "type": "string" },
                    "description": { "type": "string" },
                    "defaultValue": {},
                    "options": {
                        "type": "array",
                        "items": {
                            "oneOf": [
                                { "type": "string" },
                                {
                                    "type": "object",
                                    "required": ["value", "label"],
                                    "properties": {
                                        "value": { "type": "string" },
                                        "label": { "type": "string" }
                                    }
                                }
                            ]
                        }
                    },
                    "min": { "type": "number" },
                    "max": { "type": "number" },
                    "step": { "type": "number" }
                }
            }
        });

        let response_schema = json!({
            "type": "object",
            "description": "Interactive response configuration (confirm, choice, or form).",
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
                "fields": fields_schema,
                "allowComment": { "type": "boolean", "default": false },
                "submitLabel": { "type": "string" },
                "cancelLabel": { "type": "string" }
            }
        });

        json!({
            "name": "ui_ask",
            "description": "Present a blocking Human-in-the-Loop interactive card (confirm, choice, or form) in Pulse Hub's dedicated inbox tray using SchemaCard Rich Blocks, and await the user's decision or timeout without cluttering persistent canvas layouts. Returns { requestId, status: 'answered' | 'dismissed' | 'timeout', choice?, values, comment?, answeredAt }.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string", "description": "Concise card title explaining the requested decision or input." },
                    "sourceAgent": { "type": "string", "default": "external-agent", "description": "Originating agent name (e.g. 'claude-code', 'codex', 'agy', 'opencode', 'dsh')." },
                    "urgency": { "type": "string", "enum": ["silent", "normal", "attention"], "default": "normal", "description": "Attention level; 'attention' auto-reveals the inbox tray with a gentle pulse." },
                    "timeoutSec": { "type": "number", "default": 300, "minimum": 0.05, "maximum": 86400, "description": "Seconds to wait before returning { status: 'timeout' }." },
                    "body": {
                        "type": "object",
                        "description": "SchemaCard Rich Block body payload ({ blocks: [...], subtitle?, badge?, badgeTone?, footer?, metrics?, items? })."
                    },
                    "response": response_schema
                }
            }
        })
    }

    pub(super) fn ui_present_tool_definition() -> Value {
        json!({
            "name": "ui_present",
            "description": "Push or idempotently update a non-blocking ephemeral status/progress/summary card by cardId in the dedicated inbox tray without modifying persistent canvas widgets.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "cardId": { "type": "string", "description": "Stable card identifier for idempotent create/update (auto-generated if omitted)." },
                    "title": { "type": "string", "description": "Card title." },
                    "sourceAgent": { "type": "string", "default": "external-agent", "description": "Originating agent name (e.g. 'claude-code', 'codex', 'agy', 'opencode', 'dsh')." },
                    "status": { "type": "string", "enum": ["running", "success", "warning", "error"], "default": "running" },
                    "urgency": { "type": "string", "enum": ["silent", "normal", "attention"], "default": "normal" },
                    "dismissible": { "type": "boolean", "default": true, "description": "Whether the user can manually dismiss this card." },
                    "body": {
                        "type": "object",
                        "description": "SchemaCard Rich Block body payload ({ blocks: [...], subtitle?, badge?, badgeTone?, footer?, metrics?, items? })."
                    }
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
        let result = self.bus.hitl().ask(req).await?;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) fn tool_ui_present(&self, args: Value) -> Result<Value, McpError> {
        let mut req: HitlPresentRequest = serde_json::from_value(args.clone())
            .map_err(|e| McpError::InvalidParams(e.to_string()))?;
        if let Some(body) = extract_hitl_fallback_body(&args) {
            req.body = body;
        }
        let card = self.bus.hitl().present(req)?;
        Ok(json!({
            "ok": true,
            "cardId": card.card_id,
            "status": card.status,
            "updatedAt": card.updated_at,
            "card": card
        }))
    }
}
