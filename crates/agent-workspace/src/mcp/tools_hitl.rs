use super::args::{mcp_input_schema, parse_mcp_args, UiAskArgs, UiPresentArgs};
use super::{McpError, McpServer};
use hub_contracts::hitl::{HitlAskRequest, HitlPresentRequest};
use serde_json::{json, Value};

impl McpServer {
    pub(super) fn ui_ask_tool_definition() -> Value {
        json!({
            "name": "ui_ask",
            "description": "Present a blocking human-in-the-loop card (confirm, choice, or form) in the inbox tray and await response or timeout.",
            "inputSchema": mcp_input_schema::<UiAskArgs>()
        })
    }

    pub(super) fn ui_present_tool_definition() -> Value {
        json!({
            "name": "ui_present",
            "description": "Push or update a non-blocking ephemeral status/summary card by cardId in the inbox tray.",
            "inputSchema": mcp_input_schema::<UiPresentArgs>()
        })
    }

    pub(super) async fn tool_ui_ask(&self, args: Value) -> Result<Value, McpError> {
        let parsed: UiAskArgs = parse_mcp_args(args)?;
        let req: HitlAskRequest = parsed.into();
        let result = self.services.hitl.ask(req).await?;
        Ok(serde_json::to_value(result)?)
    }

    pub(super) fn tool_ui_present(&self, args: Value) -> Result<Value, McpError> {
        let parsed: UiPresentArgs = parse_mcp_args(args)?;
        let req: HitlPresentRequest = parsed.into();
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
