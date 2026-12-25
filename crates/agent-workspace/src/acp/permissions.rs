use super::types::AcpModeOption;
use hub_contracts::acp::{AcpPermissionDecision, AcpPermissionMode, AcpPermissionOption};
use hub_contracts::ipc::AcpEvent;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::process::ChildStdin;
use tokio::sync::{broadcast, Mutex};

pub(super) struct PendingPermissionEntry {
    pub(super) rpc_id: Value,
    pub(super) title: String,
    pub(super) options: Vec<AcpPermissionOption>,
}

pub(super) type PendingPermissionMap =
    Arc<Mutex<std::collections::HashMap<String, PendingPermissionEntry>>>;

pub(super) fn parse_permission_options(params: &Value) -> Vec<AcpPermissionOption> {
    let mut out = Vec::new();
    if let Some(arr) = params.get("options").and_then(Value::as_array) {
        for item in arr {
            let Some(option_id) = item.get("optionId").and_then(Value::as_str) else {
                continue;
            };
            let kind = item
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("allow_once")
                .to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(option_id)
                .to_string();
            out.push(AcpPermissionOption {
                option_id: option_id.to_string(),
                name,
                kind,
            });
        }
    }
    out
}

pub(super) fn select_permission_outcome(
    options: &[AcpPermissionOption],
    decision: AcpPermissionDecision,
) -> Value {
    match decision {
        AcpPermissionDecision::AllowOnce => {
            let opt_id = options
                .iter()
                .find(|o| o.kind == "allow_once")
                .or_else(|| options.iter().find(|o| o.kind.starts_with("allow")))
                .or_else(|| options.first())
                .map(|o| o.option_id.as_str())
                .unwrap_or("allow_once");
            json!({
                "outcome": {
                    "outcome": "selected",
                    "optionId": opt_id
                }
            })
        }
        AcpPermissionDecision::AllowSession => {
            let opt_id = options
                .iter()
                .find(|o| o.kind == "allow_always" || o.kind == "allow_session")
                .or_else(|| options.iter().find(|o| o.kind.starts_with("allow")))
                .or_else(|| options.first())
                .map(|o| o.option_id.as_str())
                .unwrap_or("allow_always");
            json!({
                "outcome": {
                    "outcome": "selected",
                    "optionId": opt_id
                }
            })
        }
        AcpPermissionDecision::Reject => {
            if let Some(reject_opt) = options.iter().find(|o| o.kind.starts_with("reject")) {
                json!({
                    "outcome": {
                        "outcome": "selected",
                        "optionId": reject_opt.option_id
                    }
                })
            } else {
                json!({
                    "outcome": {
                        "outcome": "cancelled"
                    }
                })
            }
        }
    }
}

pub fn permission_mode_for_acp_mode_id(mode_id: &str) -> Option<AcpPermissionMode> {
    let lower = mode_id.trim().to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "plan" | "read-only" | "readonly" | "read_only" | "architect"
    ) {
        return Some(AcpPermissionMode::ReadOnly);
    }
    if matches!(
        lower.as_str(),
        "acceptedits"
            | "accept-edits"
            | "accept_edits"
            | "auto"
            | "auto_session"
            | "autosession"
            | "agent"
            | "agent-full-access"
            | "full-access"
            | "bypasspermissions"
            | "bypass-permissions"
            | "bypass_permissions"
            | "dontask"
    ) {
        return Some(AcpPermissionMode::AutoSession);
    }
    if matches!(
        lower.as_str(),
        "default" | "ask" | "manual" | "interactive" | "workspace-write" | "code" | "normal"
    ) {
        return Some(AcpPermissionMode::Ask);
    }
    None
}

pub fn resolve_acp_mode_id_for_permission(
    mode: AcpPermissionMode,
    available_modes: &[AcpModeOption],
) -> String {
    let preferred: &[&str] = match mode {
        AcpPermissionMode::Ask => &[
            "default",
            "ask",
            "manual",
            "interactive",
            "workspace-write",
            "code",
            "normal",
        ],
        AcpPermissionMode::AutoSession => &[
            "acceptEdits",
            "auto",
            "agent",
            "auto_session",
            "bypassPermissions",
            "agent-full-access",
            "full-access",
        ],
        AcpPermissionMode::ReadOnly => &["plan", "read-only", "readonly", "read_only", "architect"],
    };

    for candidate in preferred {
        if let Some(found) = available_modes
            .iter()
            .find(|item| item.mode_id.eq_ignore_ascii_case(candidate))
        {
            return found.mode_id.clone();
        }
    }

    if let Some(found) = available_modes
        .iter()
        .find(|item| permission_mode_for_acp_mode_id(&item.mode_id) == Some(mode))
    {
        return found.mode_id.clone();
    }

    preferred[0].to_string()
}

pub(super) fn is_readonly_safe_tool(
    title: &str,
    tool_kind: Option<&str>,
    raw_input: Option<&Value>,
) -> bool {
    let kind_lower = tool_kind.unwrap_or_default().trim().to_ascii_lowercase();
    if matches!(
        kind_lower.as_str(),
        "edit" | "write" | "delete" | "move" | "execute"
    ) {
        return false;
    }
    if matches!(kind_lower.as_str(), "read" | "search" | "fetch" | "think") {
        return true;
    }
    let title_lower = title.trim().to_ascii_lowercase();
    let has_mutating_keyword = [
        "write", "edit", "delete", "remove", "rm ", "mv ", "cp ", "mkdir", "bash", "shell",
        "terminal", "command", "exec", "run ", "patch", "apply",
    ]
    .iter()
    .any(|kw| title_lower.contains(kw));
    if has_mutating_keyword {
        return false;
    }
    let _ = raw_input;
    matches!(
        title_lower.as_str(),
        s if s.starts_with("read")
            || s.starts_with("search")
            || s.starts_with("grep")
            || s.starts_with("glob")
            || s.starts_with("list")
            || s.starts_with("find")
            || s.starts_with("view")
    )
}

const OBSERVER_ALLOWED_MCP_PERMISSION_TOOLS: &[&str] = &[
    "canvas_context",
    "canvas_deliver",
    "canvas_rich_patch",
    "canvas_graph_patch",
    "canvas_graph_read",
    "acp_read",
    "acp_list",
    "canvas_list",
    "widget_list",
    "widget_read",
    "topic_list",
    "topic_inspect",
    "rule_list",
];

const OBSERVER_FORBIDDEN_MCP_PERMISSION_TOOLS: &[&str] = &[
    "acp_send",
    "acp_spawn",
    "acp_cancel",
    "acp_archive",
    "acp_delete",
    "widget_delete",
    "widget_write",
    "widget_verify",
    "widget_export",
    "canvas_create",
    "canvas_layout",
    "canvas_auto_layout",
    "ui_ask",
    "ui_present",
    "rule_upsert",
    "rule_delete",
    "schedule_upsert",
    "schedule_delete",
];

/// Strict permission gate for sidecar observer sessions: allows only observer-whitelisted
/// Pulse Hub MCP tools and strictly read-only inspection tools; rejects all shell execution,
/// local file writes/edits/deletes, and scheduling/session-mutation tools.
pub(super) fn is_observer_safe_tool(
    title: &str,
    tool_kind: Option<&str>,
    raw_input: Option<&Value>,
) -> bool {
    let title_lower = title.trim().to_ascii_lowercase();
    if OBSERVER_FORBIDDEN_MCP_PERMISSION_TOOLS
        .iter()
        .any(|name| title_lower.contains(name))
    {
        return false;
    }
    if OBSERVER_ALLOWED_MCP_PERMISSION_TOOLS
        .iter()
        .any(|name| title_lower.contains(name))
    {
        return true;
    }
    is_readonly_safe_tool(title, tool_kind, raw_input)
}

pub(super) async fn write_permission_outcome(
    stdin: &Arc<Mutex<ChildStdin>>,
    rpc_id: Value,
    options: &[AcpPermissionOption],
    decision: AcpPermissionDecision,
) {
    let outcome = select_permission_outcome(options, decision);
    let reply = json!({
        "jsonrpc": "2.0",
        "id": rpc_id,
        "result": outcome
    });
    if let Ok(mut raw) = serde_json::to_string(&reply) {
        raw.push('\n');
        let mut guard = stdin.lock().await;
        let _ = guard.write_all(raw.as_bytes()).await;
        let _ = guard.flush().await;
    }
}

pub(super) async fn drain_and_resolve_pending_permissions(
    pending_permissions: &PendingPermissionMap,
    stdin: &Arc<Mutex<ChildStdin>>,
    events_tx: Option<&broadcast::Sender<AcpEvent>>,
    decision: AcpPermissionDecision,
) {
    let entries: Vec<(String, PendingPermissionEntry)> = {
        let mut guard = pending_permissions.lock().await;
        guard.drain().collect()
    };
    for (request_id, entry) in entries {
        write_permission_outcome(stdin, entry.rpc_id, &entry.options, decision).await;
        if let Some(tx) = events_tx {
            let _ = tx.send(AcpEvent::PermissionResolved {
                request_id,
                decision,
                title: entry.title,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{is_observer_safe_tool, is_readonly_safe_tool};

    #[test]
    fn enforces_readonly_tool_classification() {
        assert!(is_readonly_safe_tool(
            "Read package.json",
            Some("read"),
            None
        ));
        assert!(!is_readonly_safe_tool(
            "Edit src/main.rs",
            Some("edit"),
            None
        ));
        assert!(!is_readonly_safe_tool(
            "Run bash command",
            Some("execute"),
            None
        ));
        assert!(!is_readonly_safe_tool("Write output.txt", None, None));
    }

    #[test]
    fn enforces_observer_zero_write_and_mcp_allowlist() {
        assert!(is_observer_safe_tool(
            "mcp__pulse-hub__canvas_deliver",
            None,
            None
        ));
        assert!(is_observer_safe_tool(
            "mcp__pulse-hub__canvas_graph_patch",
            Some("other"),
            None
        ));
        assert!(is_observer_safe_tool("Read src/lib.rs", Some("read"), None));
        assert!(!is_observer_safe_tool(
            "mcp__pulse-hub__acp_send",
            None,
            None
        ));
        assert!(!is_observer_safe_tool(
            "mcp__pulse-hub__acp_spawn",
            None,
            None
        ));
        assert!(!is_observer_safe_tool(
            "Run shell command",
            Some("execute"),
            None
        ));
        assert!(!is_observer_safe_tool("Edit file", Some("edit"), None));
        assert!(!is_observer_safe_tool("Write file", Some("write"), None));
    }
}
