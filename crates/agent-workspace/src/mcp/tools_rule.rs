use super::args::{
    mcp_input_schema, parse_mcp_args, req_trimmed_field, RuleDeleteArgs, RuleListArgs,
    RuleUpsertArgs,
};
use super::{McpError, McpServer};
use core_bus::notifications::topic_matches;
use hub_app::Origin;
use hub_contracts::notifications::NotificationRule;
use serde_json::{json, Value};

impl McpServer {
    pub(super) fn rule_tool_definitions() -> Vec<Value> {
        vec![
            json!({
                "name": "rule_list",
                "description": "List notification and event-routing rules with global mute/auto-routing state.",
                "inputSchema": mcp_input_schema::<RuleListArgs>()
            }),
            json!({
                "name": "rule_upsert",
                "description": "Create or update an Event Bus notification/routing rule and hot-reload the rule engine.",
                "inputSchema": mcp_input_schema::<RuleUpsertArgs>()
            }),
            json!({
                "name": "rule_delete",
                "description": "Delete a notification/routing rule by id (requires confirmed=true).",
                "inputSchema": mcp_input_schema::<RuleDeleteArgs>()
            }),
        ]
    }

    pub(super) fn tool_rule_list(&self, args: Value) -> Result<Value, McpError> {
        let parsed: RuleListArgs = parse_mcp_args(args)?;

        let topic_filter = match parsed.topic {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else if trimmed.chars().any(char::is_whitespace) {
                    return Err(McpError::InvalidParams(format!(
                        "topic filter '{trimmed}' cannot contain whitespace"
                    )));
                } else {
                    Some(trimmed.to_string())
                }
            }
            None => None,
        };

        let target_session_filter = parsed.target_session_id.and_then(|raw| {
            let trimmed = raw.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        });

        let all_rules = self.services.settings.list_notification_rules()?;
        let settings = self.services.settings.get_notification_settings()?;

        let filtered: Vec<NotificationRule> = all_rules
            .into_iter()
            .filter(|rule| {
                if let Some(ref tf) = topic_filter {
                    let matches = rule.topic == *tf
                        || topic_matches(&rule.topic, tf)
                        || topic_matches(tf, &rule.topic);
                    if !matches {
                        return false;
                    }
                }
                if let Some(ref sid) = target_session_filter {
                    let matches_session =
                        rule.actions
                            .route_to_acp_session
                            .as_ref()
                            .is_some_and(|acp| {
                                let target = acp.target_session_id.trim();
                                !target.is_empty() && target == sid
                            });
                    if !matches_session {
                        return false;
                    }
                }
                true
            })
            .collect();

        Ok(json!({
            "count": filtered.len(),
            "rules": filtered,
            "settings": settings,
            "notificationsMuted": settings.notifications_muted,
            "autoRoutingPaused": settings.auto_routing_paused,
        }))
    }

    pub(super) fn tool_rule_upsert(&self, args: Value) -> Result<Value, McpError> {
        let parsed: RuleUpsertArgs = parse_mcp_args(args)?;
        let rule_val = serde_json::to_value(parsed)?;
        let outcome = self
            .services
            .settings
            .upsert_notification_rule_from_json(rule_val, Origin::McpRuleUpsert)?;

        Ok(json!({
            "ok": true,
            "created": outcome.created,
            "id": outcome.rule.id,
            "rule": outcome.rule,
            "notificationsMuted": outcome.settings.notifications_muted,
            "autoRoutingPaused": outcome.settings.auto_routing_paused,
        }))
    }

    pub(super) fn tool_rule_delete(&self, args: Value) -> Result<Value, McpError> {
        let parsed: RuleDeleteArgs = parse_mcp_args(args)?;
        let id = req_trimmed_field(&parsed.id, "id")?;
        if !parsed.confirmed.unwrap_or(false) {
            return Err(McpError::ConfirmationRequired(format!(
                "rule_delete('{id}') requires explicit confirmed: true"
            )));
        }

        let deleted = self
            .services
            .settings
            .delete_notification_rule_with_event(&id, Origin::McpRuleDelete)?;

        Ok(json!({
            "ok": true,
            "id": id,
            "deleted": deleted,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hub_app::validate_rule_upsert_payload;

    #[test]
    fn rule_tool_definitions_use_underscore_names_without_dots() {
        let defs = McpServer::rule_tool_definitions();
        let names: Vec<&str> = defs.iter().filter_map(|d| d["name"].as_str()).collect();
        assert_eq!(names, vec!["rule_list", "rule_upsert", "rule_delete"]);
        for def in defs {
            assert!(def["inputSchema"]["properties"].is_object());
        }
    }

    #[test]
    fn validate_rule_upsert_rejects_unknown_fields_and_invalid_operators() {
        let err_unknown = validate_rule_upsert_payload(json!({
            "name": "Test",
            "topic": "alerts.*",
            "dedupKey": "{{id}}"
        }))
        .expect_err("unknown dedupKey field must fail");
        assert!(err_unknown.to_string().contains("dedupKeyTemplate"));

        let err_pause = validate_rule_upsert_payload(json!({
            "name": "Bypass",
            "topic": "alerts.*",
            "autoRoutingPaused": false
        }))
        .expect_err("autoRoutingPaused bypass field must fail");
        assert!(err_pause.to_string().contains("autoRoutingPaused"));

        let err_op = validate_rule_upsert_payload(json!({
            "name": "Bad Op",
            "topic": "alerts.*",
            "conditions": [{ "path": "msg", "op": "regex", "value": ".*" }]
        }))
        .expect_err("invalid operator must fail");
        assert!(err_op.to_string().contains("regex"));

        let err_dedup = validate_rule_upsert_payload(json!({
            "name": "Bad Dedup",
            "topic": "alerts.*",
            "dedupKeyTemplate": "{{unclosed"
        }))
        .expect_err("invalid dedupKeyTemplate must fail");
        assert!(err_dedup.to_string().contains("dedupKeyTemplate"));
    }
}
