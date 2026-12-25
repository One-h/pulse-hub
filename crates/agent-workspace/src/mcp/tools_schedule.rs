use super::args::{
    mcp_input_schema, parse_mcp_args, req_trimmed_field, ScheduleDeleteArgs, ScheduleListArgs,
    ScheduleUpsertArgs,
};
use super::{McpError, McpServer};
use hub_app::Origin;
use hub_contracts::schedules::{default_schedule_payload, ScheduledTrigger};
use serde_json::{json, Value};

impl McpServer {
    pub(super) fn schedule_tool_definitions() -> Vec<Value> {
        vec![
            json!({
                "name": "schedule_list",
                "description": "List persisted wall-clock scheduled triggers with next/last fire timestamps.",
                "inputSchema": mcp_input_schema::<ScheduleListArgs>()
            }),
            json!({
                "name": "schedule_upsert",
                "description": "Create or update a local wall-clock scheduled trigger (daily_time, weekdays_time, 5-field cron, or on_wake_once_daily; >=60s interval).",
                "inputSchema": mcp_input_schema::<ScheduleUpsertArgs>()
            }),
            json!({
                "name": "schedule_delete",
                "description": "Delete a scheduled trigger by id (requires confirmed=true).",
                "inputSchema": mcp_input_schema::<ScheduleDeleteArgs>()
            }),
        ]
    }

    pub(super) fn tool_schedule_list(&self, args: Value) -> Result<Value, McpError> {
        let parsed: ScheduleListArgs = parse_mcp_args(args)?;
        let enabled_only = parsed.enabled_only.unwrap_or(false);
        let triggers: Vec<ScheduledTrigger> = self
            .services
            .settings
            .list_scheduled_triggers()?
            .into_iter()
            .filter(|t| !enabled_only || t.enabled)
            .collect();
        Ok(json!({
            "count": triggers.len(),
            "schedules": triggers,
        }))
    }

    pub(super) fn tool_schedule_upsert(&self, args: Value) -> Result<Value, McpError> {
        let parsed: ScheduleUpsertArgs = parse_mcp_args(args)?;
        let id = parsed.id.trim().to_string();
        let existed =
            !id.is_empty() && self.services.settings.get_scheduled_trigger(&id)?.is_some();
        let candidate = ScheduledTrigger {
            id,
            name: parsed.name,
            enabled: parsed.enabled,
            topic: parsed.topic,
            payload_json: parsed.payload_json.unwrap_or_else(default_schedule_payload),
            schedule_kind: parsed.schedule_kind,
            schedule_expr: parsed.schedule_expr,
            timezone: parsed.timezone,
            missed_policy: parsed.missed_policy,
            last_fired_at: None,
            next_fire_at: None,
            created_at: 0,
            updated_at: 0,
        };
        let saved = self
            .services
            .settings
            .save_scheduled_trigger(&candidate, Origin::McpScheduleUpsert)?;
        Ok(json!({
            "ok": true,
            "created": !existed,
            "id": saved.id,
            "schedule": saved,
        }))
    }

    pub(super) fn tool_schedule_delete(&self, args: Value) -> Result<Value, McpError> {
        let parsed: ScheduleDeleteArgs = parse_mcp_args(args)?;
        let id = req_trimmed_field(&parsed.id, "id")?;
        if !parsed.confirmed.unwrap_or(false) {
            return Err(McpError::ConfirmationRequired(format!(
                "schedule_delete('{id}') requires explicit confirmed: true"
            )));
        }
        let deleted = self
            .services
            .settings
            .delete_scheduled_trigger(&id, Origin::McpScheduleDelete)?;
        Ok(json!({
            "ok": true,
            "id": id,
            "deleted": deleted,
        }))
    }
}
