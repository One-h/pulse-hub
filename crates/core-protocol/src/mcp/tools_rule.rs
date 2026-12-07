use super::{McpError, McpServer};
use core_bus::{notifications::topic_matches, HUB_NOTIFICATION_RULES_UPDATED_TOPIC};
use serde_json::{json, Value};
use widget_pkg::NotificationRule;

const ALLOWED_RULE_FIELDS: &[&str] = &[
    "id",
    "name",
    "enabled",
    "topic",
    "matchMode",
    "conditions",
    "forSec",
    "cooldownSec",
    "dedupKeyTemplate",
    "dedupTtlSec",
    "actions",
    "sourceWidgetId",
    "createdAt",
    "updatedAt",
];

const ALLOWED_CONDITION_FIELDS: &[&str] = &["path", "op", "value"];
const ALLOWED_CONDITION_OPS: &[&str] =
    &["eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists"];
const ALLOWED_ACTION_FIELDS: &[&str] = &[
    "osNotification",
    "highlightWidgetId",
    "summonEdge",
    "routeToAcpSession",
];
const ALLOWED_OS_NOTIFICATION_FIELDS: &[&str] = &["enabled", "title", "body"];
const ALLOWED_ROUTE_ACP_FIELDS: &[&str] = &["enabled", "targetSessionId", "promptTemplate"];
const ALLOWED_SUMMON_EDGES: &[&str] = &["left", "right", "top", "bottom"];
const ALLOWED_RULE_LIST_FIELDS: &[&str] = &["topic", "targetSessionId"];
const ALLOWED_RULE_DELETE_FIELDS: &[&str] = &["id", "confirmed"];

fn reject_unknown_keys(
    obj: &serde_json::Map<String, Value>,
    allowed: &[&str],
    context: &str,
) -> Result<(), McpError> {
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            let hint = match (context, key.as_str()) {
                ("rule_upsert", "dedupKey") => " (use 'dedupKeyTemplate')",
                ("rule_upsert", "targetSessionId") => {
                    " (place inside 'actions.routeToAcpSession.targetSessionId')"
                }
                (
                    "rule_upsert",
                    "autoRoutingPaused" | "notificationsMuted" | "quietHours" | "settings",
                ) => " (global mute/pause settings cannot be modified by agents)",
                (_, "operator") if context.starts_with("conditions[") => " (use 'op')",
                _ => "",
            };
            return Err(McpError::InvalidParams(format!(
                "unknown field '{key}' in {context}{hint}"
            )));
        }
    }
    Ok(())
}

fn validate_and_prepare_rule_upsert_payload(args: Value) -> Result<NotificationRule, McpError> {
    let mut root = match args {
        Value::Object(map) => map,
        _ => {
            return Err(McpError::InvalidParams(
                "rule_upsert arguments must be a JSON object".into(),
            ));
        }
    };

    reject_unknown_keys(&root, ALLOWED_RULE_FIELDS, "rule_upsert")?;

    let has_name = root
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if !has_name {
        return Err(McpError::InvalidParams("missing 'name'".into()));
    }

    let has_topic = root
        .get("topic")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if !has_topic {
        return Err(McpError::InvalidParams("missing 'topic'".into()));
    }

    if let Some(match_mode) = root.get("matchMode").filter(|v| !v.is_null()) {
        let mode_str = match_mode
            .as_str()
            .ok_or_else(|| McpError::InvalidParams("'matchMode' must be a string".into()))?;
        if !matches!(mode_str, "all" | "any") {
            return Err(McpError::InvalidParams(format!(
                "invalid matchMode '{mode_str}'; expected 'all' or 'any'"
            )));
        }
    }

    if let Some(conditions_val) = root.get("conditions").filter(|v| !v.is_null()) {
        let conditions = conditions_val
            .as_array()
            .ok_or_else(|| McpError::InvalidParams("'conditions' must be an array".into()))?;
        for (idx, item) in conditions.iter().enumerate() {
            let cond_obj = item.as_object().ok_or_else(|| {
                McpError::InvalidParams(format!("conditions[{idx}] must be a JSON object"))
            })?;
            let ctx = format!("conditions[{idx}]");
            reject_unknown_keys(cond_obj, ALLOWED_CONDITION_FIELDS, &ctx)?;

            let op_val = cond_obj.get("op").ok_or_else(|| {
                McpError::InvalidParams(format!("missing 'op' at conditions[{idx}]"))
            })?;
            let op_str = op_val.as_str().ok_or_else(|| {
                McpError::InvalidParams(format!("'op' at conditions[{idx}] must be a string"))
            })?;
            if !ALLOWED_CONDITION_OPS.contains(&op_str) {
                return Err(McpError::InvalidParams(format!(
                    "invalid condition operator '{op_str}' at conditions[{idx}].op; expected one of: {}",
                    ALLOWED_CONDITION_OPS.join(", ")
                )));
            }
        }
    }

    if let Some(actions_val) = root.get_mut("actions").filter(|v| !v.is_null()) {
        let actions_obj = actions_val
            .as_object_mut()
            .ok_or_else(|| McpError::InvalidParams("'actions' must be a JSON object".into()))?;
        reject_unknown_keys(actions_obj, ALLOWED_ACTION_FIELDS, "actions")?;

        if let Some(edge_val) = actions_obj.get("summonEdge").filter(|v| !v.is_null()) {
            let edge_str = edge_val.as_str().ok_or_else(|| {
                McpError::InvalidParams("'actions.summonEdge' must be a string".into())
            })?;
            if !ALLOWED_SUMMON_EDGES.contains(&edge_str) {
                return Err(McpError::InvalidParams(format!(
                    "invalid actions.summonEdge '{edge_str}'; expected one of: {}",
                    ALLOWED_SUMMON_EDGES.join(", ")
                )));
            }
        }

        if let Some(os_val) = actions_obj
            .get_mut("osNotification")
            .filter(|v| !v.is_null())
        {
            let os_obj = os_val.as_object_mut().ok_or_else(|| {
                McpError::InvalidParams("'actions.osNotification' must be a JSON object".into())
            })?;
            reject_unknown_keys(
                os_obj,
                ALLOWED_OS_NOTIFICATION_FIELDS,
                "actions.osNotification",
            )?;
            if !os_obj.contains_key("title") || os_obj.get("title") == Some(&Value::Null) {
                os_obj.insert("title".into(), Value::String(String::new()));
            }
            if !os_obj.contains_key("body") || os_obj.get("body") == Some(&Value::Null) {
                os_obj.insert("body".into(), Value::String(String::new()));
            }
        }

        if let Some(acp_val) = actions_obj
            .get("routeToAcpSession")
            .filter(|v| !v.is_null())
        {
            let acp_obj = acp_val.as_object().ok_or_else(|| {
                McpError::InvalidParams("'actions.routeToAcpSession' must be a JSON object".into())
            })?;
            reject_unknown_keys(
                acp_obj,
                ALLOWED_ROUTE_ACP_FIELDS,
                "actions.routeToAcpSession",
            )?;
        }
    }

    let parsed: NotificationRule = serde_json::from_value(Value::Object(root))
        .map_err(|e| McpError::InvalidParams(format!("invalid rule payload: {e}")))?;
    parsed
        .normalized()
        .map_err(|e| McpError::InvalidParams(e.to_string()))
}

impl McpServer {
    pub(super) fn rule_tool_definitions() -> Vec<Value> {
        vec![
            json!({
                "name": "rule_list",
                "description": "List all notification and event-routing rules along with global mute and auto-routing pause state (notificationsMuted, autoRoutingPaused, settings). Supports optional filtering by topic pattern or ACP targetSessionId.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "topic": {
                            "type": "string",
                            "description": "Optional topic or wildcard pattern filter (matches exact rule topic or overlapping wildcard pattern)"
                        },
                        "targetSessionId": {
                            "type": "string",
                            "description": "Optional ACP targetSessionId filter for rules configured with actions.routeToAcpSession"
                        }
                    }
                }
            }),
            json!({
                "name": "rule_upsert",
                "description": "Create or update a deterministic Event Bus notification/routing rule by optional id. Validates topic, matchMode, conditions, forSec, cooldownSec, dedupKeyTemplate, dedupTtlSec, and actions (osNotification, highlightWidgetId, summonEdge, routeToAcpSession), writes to SQLite, immediately hot-reloads the in-memory NotificationRuleEngine without restart, and broadcasts hub.notification.rules.updated for real-time Settings UI sync. Global autoRoutingPaused cannot be bypassed.",
                "inputSchema": {
                    "type": "object",
                    "required": ["name", "topic"],
                    "properties": {
                        "id": {
                            "type": "string",
                            "description": "Optional rule ID; omit or leave empty to create a new rule with a generated ID, or specify an existing ID to update it"
                        },
                        "name": {
                            "type": "string",
                            "description": "Display name of the rule"
                        },
                        "enabled": {
                            "type": "boolean",
                            "default": true,
                            "description": "Whether the rule is enabled (defaults to true)"
                        },
                        "topic": {
                            "type": "string",
                            "description": "Target Event Bus topic or wildcard pattern (e.g. 'system.pulse', 'alerts.*')"
                        },
                        "matchMode": {
                            "type": "string",
                            "enum": ["all", "any"],
                            "default": "all",
                            "description": "Logical condition aggregation mode ('all' for AND, 'any' for OR)"
                        },
                        "conditions": {
                            "type": "array",
                            "description": "List of deterministic payload field conditions",
                            "items": {
                                "type": "object",
                                "required": ["path", "op"],
                                "properties": {
                                    "path": {
                                        "type": "string",
                                        "description": "JSON payload dot/bracket path (e.g. 'cpuPercent', 'engines[0].status', '$.meta.owner') or '$topic'/'$source'/'$ts'"
                                    },
                                    "op": {
                                        "type": "string",
                                        "enum": ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists"],
                                        "description": "Condition comparison operator"
                                    },
                                    "value": {
                                        "description": "Comparison operand (finite number for gt/gte/lt/lte, comparison JSON value for eq/neq/contains, optional boolean for exists)"
                                    }
                                }
                            }
                        },
                        "forSec": {
                            "type": "integer",
                            "minimum": 0,
                            "default": 0,
                            "description": "Seconds conditions must remain continuously satisfied before triggering (0 = immediate)"
                        },
                        "cooldownSec": {
                            "type": "integer",
                            "minimum": 0,
                            "default": 300,
                            "description": "Minimum cooldown seconds between repeated triggers of this rule"
                        },
                        "dedupKeyTemplate": {
                            "type": "string",
                            "description": "Optional SQLite-persisted deduplication key template (e.g. '{{item.id}}' or '{{topic}}-{{status}}')"
                        },
                        "dedupTtlSec": {
                            "type": "integer",
                            "minimum": 0,
                            "default": 0,
                            "description": "Deduplication TTL in seconds when dedupKeyTemplate is set (0 = dedup disabled)"
                        },
                        "actions": {
                            "type": "object",
                            "description": "Actions triggered when the rule matches",
                            "properties": {
                                "osNotification": {
                                    "type": "object",
                                    "properties": {
                                        "enabled": { "type": "boolean", "default": true },
                                        "title": { "type": "string" },
                                        "body": { "type": "string" }
                                    }
                                },
                                "highlightWidgetId": {
                                    "type": "string",
                                    "description": "Optional canvas widget ID to highlight when triggered"
                                },
                                "summonEdge": {
                                    "type": "string",
                                    "enum": ["left", "right", "top", "bottom"],
                                    "description": "Optional desktop edge drawer direction to summon"
                                },
                                "routeToAcpSession": {
                                    "type": "object",
                                    "properties": {
                                        "enabled": { "type": "boolean", "default": false },
                                        "targetSessionId": {
                                            "type": "string",
                                            "description": "Target ACP sessionId (required when enabled is true)"
                                        },
                                        "promptTemplate": {
                                            "type": "string",
                                            "description": "Prompt template rendered for the target ACP session (defaults to '[{{topic}}] {{payload}}')"
                                        }
                                    }
                                }
                            }
                        },
                        "sourceWidgetId": {
                            "type": "string",
                            "description": "Optional source widget ID associated with this rule"
                        }
                    }
                }
            }),
            json!({
                "name": "rule_delete",
                "description": "Delete a notification/routing rule by id (requires confirmed=true), immediately hot-reloading the NotificationRuleEngine and broadcasting hub.notification.rules.updated.",
                "inputSchema": {
                    "type": "object",
                    "required": ["id", "confirmed"],
                    "properties": {
                        "id": { "type": "string", "description": "ID of the rule to delete" },
                        "confirmed": { "type": "boolean", "description": "Must be explicitly set to true to confirm deletion" }
                    }
                }
            }),
        ]
    }

    pub(super) fn tool_rule_list(&self, args: Value) -> Result<Value, McpError> {
        let obj = match &args {
            Value::Null => None,
            Value::Object(map) => {
                reject_unknown_keys(map, ALLOWED_RULE_LIST_FIELDS, "rule_list")?;
                Some(map)
            }
            _ => {
                return Err(McpError::InvalidParams(
                    "rule_list arguments must be a JSON object".into(),
                ));
            }
        };

        let topic_filter = match obj.and_then(|m| m.get("topic")).filter(|v| !v.is_null()) {
            Some(val) => {
                let raw = val
                    .as_str()
                    .ok_or_else(|| McpError::InvalidParams("'topic' must be a string".into()))?;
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

        let target_session_filter = match obj
            .and_then(|m| m.get("targetSessionId"))
            .filter(|v| !v.is_null())
        {
            Some(val) => {
                let raw = val.as_str().ok_or_else(|| {
                    McpError::InvalidParams("'targetSessionId' must be a string".into())
                })?;
                let trimmed = raw.trim();
                (!trimmed.is_empty()).then(|| trimmed.to_string())
            }
            None => None,
        };

        let engine = self.bus.notifications();
        let all_rules = engine.list_rules()?;
        let settings = engine.get_settings()?;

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
        let normalized = validate_and_prepare_rule_upsert_payload(args)?;
        let engine = self.bus.notifications();
        let existed_before =
            !normalized.id.is_empty() && engine.get_rule(&normalized.id)?.is_some();
        let saved = engine.save_rule(&normalized)?;
        let settings = engine.get_settings()?;

        self.bus.publish(
            HUB_NOTIFICATION_RULES_UPDATED_TOPIC,
            json!({
                "action": "upsert",
                "created": !existed_before,
                "ruleId": saved.id,
                "topic": saved.topic,
                "enabled": saved.enabled,
                "updatedAt": saved.updated_at,
            }),
            "mcp:rule_upsert",
        );

        Ok(json!({
            "ok": true,
            "created": !existed_before,
            "id": saved.id,
            "rule": saved,
            "notificationsMuted": settings.notifications_muted,
            "autoRoutingPaused": settings.auto_routing_paused,
        }))
    }

    pub(super) fn tool_rule_delete(&self, args: Value) -> Result<Value, McpError> {
        let obj = args.as_object().ok_or_else(|| {
            McpError::InvalidParams("rule_delete arguments must be a JSON object".into())
        })?;
        reject_unknown_keys(obj, ALLOWED_RULE_DELETE_FIELDS, "rule_delete")?;

        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'id'".into()))?;

        let confirmed = match obj.get("confirmed") {
            None => false,
            Some(val) => val
                .as_bool()
                .ok_or_else(|| McpError::InvalidParams("'confirmed' must be a boolean".into()))?,
        };
        if !confirmed {
            return Err(McpError::ConfirmationRequired(format!(
                "rule_delete('{id}') requires explicit confirmed: true"
            )));
        }

        let deleted = self.bus.notifications().delete_rule(id)?;
        if deleted {
            self.bus.publish(
                HUB_NOTIFICATION_RULES_UPDATED_TOPIC,
                json!({
                    "action": "delete",
                    "ruleId": id,
                }),
                "mcp:rule_delete",
            );
        }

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
        let err_unknown = validate_and_prepare_rule_upsert_payload(json!({
            "name": "Test",
            "topic": "alerts.*",
            "dedupKey": "{{id}}"
        }))
        .expect_err("unknown dedupKey field must fail");
        assert!(err_unknown.to_string().contains("dedupKeyTemplate"));

        let err_pause = validate_and_prepare_rule_upsert_payload(json!({
            "name": "Bypass",
            "topic": "alerts.*",
            "autoRoutingPaused": false
        }))
        .expect_err("autoRoutingPaused bypass field must fail");
        assert!(err_pause.to_string().contains("autoRoutingPaused"));

        let err_op = validate_and_prepare_rule_upsert_payload(json!({
            "name": "Bad Op",
            "topic": "alerts.*",
            "conditions": [{ "path": "msg", "op": "regex", "value": ".*" }]
        }))
        .expect_err("invalid operator must fail");
        assert!(err_op.to_string().contains("regex"));

        let err_dedup = validate_and_prepare_rule_upsert_payload(json!({
            "name": "Bad Dedup",
            "topic": "alerts.*",
            "dedupKeyTemplate": "{{unclosed"
        }))
        .expect_err("invalid dedupKeyTemplate must fail");
        assert!(err_dedup.to_string().contains("dedupKeyTemplate"));
    }
}
