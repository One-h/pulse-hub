use super::client::AcpClient;
use super::types::{AcpAgentConfig, AcpError, AcpEvent, AcpPromptRunOutput, AcpRunOutcome};
use serde_json::Value;
use std::path::Path;
use tokio::sync::{broadcast, oneshot};
use widget_pkg::{
    strip_injected_acp_prompt_context, AcpTimelineItem, ResolvedLocale, DEFAULT_CANVAS_ID,
};

fn clean_single_line_coord(raw: &str, fallback: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        fallback.to_string()
    } else {
        collapsed
    }
}

/// Build the concise (<= 3 lines) platform default context prefix injected on the first
/// prompt of an ACP session (and on the first prompt after reset or reopen without `session/load`).
pub fn build_default_acp_context_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
) -> String {
    let cid = clean_single_line_coord(canvas_id, DEFAULT_CANVAS_ID);
    let aid = active_canvas_id
        .map(|s| clean_single_line_coord(s, &cid))
        .unwrap_or_else(|| cid.clone());
    let sid = clean_single_line_coord(session_id, "acp-session");
    format!(
        "[Pulse Hub Context]\ncanvasId: {cid} | activeCanvasId: {aid} | sessionId: {sid}\nMCP tools: acp_list, acp_read, acp_spawn, acp_send, acp_archive, acp_delete, canvas_context, canvas_deliver, canvas_graph_patch, canvas_graph_read, ui_ask."
    )
}

/// Concise, positive scenario-routing canvas artifact guidance injected when
/// `autoDeliverArtifacts == true`.
pub fn build_auto_deliver_artifacts_guidance(session_id: &str) -> String {
    let sid = clean_single_line_coord(session_id, "acp-session");
    format!(
        "Auto-Deliver Canvas Artifacts: ENABLED (sourceSessionId: \"{sid}\"; pass to canvas_deliver)\n\
         Route each task to its clearest canvas card:\n\
         - Linear tasks/releases/QA -> kind: \"rich\" (timeline + progress + checklist/status_grid).\n\
         - Bug triage/root-cause/exploration -> kind: \"graph\" (causal edges, verified/rejected branches, fileRef & evidence; patch via canvas_graph_patch).\n\
         - Perf/CI benchmarks & comparisons -> kind: \"rich\" (kpi + bar_chart + table/sparkline) or kind: \"html\" chart.\n\
         - UI changes/visual QA/prototypes -> kind: \"rich\" (media_compare slider/gallery) or kind: \"html\" prototype.\n\
         - Architecture/module data flow -> kind: \"graph\" (subsystem groups & decided nodes) or kind: \"html\" diagram.\n\
         - Code delivery/PR review -> kind: \"pr\" (branch, CI, diff stats, checklist).\n\
         - Multi-angle report -> kind: \"rich\" (tabs with KPI/table overview) or kind: \"markdown\" when prose fits.\n\
         - Quick Q&A/simple lookup -> reply directly in text."
    )
}

/// Short notice injected once when `autoDeliverArtifacts` is switched OFF mid-session so the
/// agent stops auto-creating canvas cards from earlier turn momentum.
pub const AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE: &str =
    "Auto-Deliver Canvas Artifacts: DISABLED — Stop auto-creating process graph or deliverable cards unless the user explicitly asks for one.";

/// Build the `[Pulse Hub Context]` block, optionally including the auto-deliver canvas artifact
/// guidelines when `auto_deliver_artifacts == true`.
pub fn build_acp_context_prompt_with_options(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    auto_deliver_artifacts: bool,
) -> String {
    let base = build_default_acp_context_prompt(canvas_id, active_canvas_id, session_id);
    if auto_deliver_artifacts {
        format!(
            "{base}\n{}",
            build_auto_deliver_artifacts_guidance(session_id)
        )
    } else {
        base
    }
}

/// Build a `[Pulse Hub Context]` delta block for mid-session hot toggling of
/// `autoDeliverArtifacts` (either enabling guidelines or emitting the concise deactivation notice).
pub fn build_acp_auto_deliver_delta_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    enabled: bool,
) -> String {
    let cid = clean_single_line_coord(canvas_id, DEFAULT_CANVAS_ID);
    let aid = active_canvas_id
        .map(|s| clean_single_line_coord(s, &cid))
        .unwrap_or_else(|| cid.clone());
    let sid = clean_single_line_coord(session_id, "acp-session");
    if enabled {
        format!(
            "[Pulse Hub Context]\ncanvasId: {cid} | activeCanvasId: {aid} | sessionId: {sid}\n{}",
            build_auto_deliver_artifacts_guidance(&sid)
        )
    } else {
        format!(
            "[Pulse Hub Context]\ncanvasId: {cid} | activeCanvasId: {aid} | sessionId: {sid}\n{AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE}"
        )
    }
}

/// Merge the platform default context prefix, optional persisted `systemPrompt`,
/// optional restored timeline context, and the current user prompt for wire delivery.
pub fn build_acp_initial_wire_prompt(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
) -> String {
    build_acp_initial_wire_prompt_with_options(
        canvas_id,
        active_canvas_id,
        session_id,
        system_prompt,
        prior_timeline,
        user_prompt,
        false,
    )
}

/// Merge platform context (optionally including auto-deliver canvas artifact guidelines),
/// optional persisted `systemPrompt`, optional restored timeline context, and the user prompt.
pub fn build_acp_initial_wire_prompt_with_options(
    canvas_id: &str,
    active_canvas_id: Option<&str>,
    session_id: &str,
    system_prompt: Option<&str>,
    prior_timeline: Option<&[AcpTimelineItem]>,
    user_prompt: &str,
    auto_deliver_artifacts: bool,
) -> String {
    let clean_user = user_prompt.trim();
    let mut sections = vec![build_acp_context_prompt_with_options(
        canvas_id,
        active_canvas_id,
        session_id,
        auto_deliver_artifacts,
    )];
    if let Some(sp) = system_prompt.map(str::trim).filter(|s| !s.is_empty()) {
        sections.push(format!("[System Prompt]\n{sp}"));
    }
    if let Some(tl) = prior_timeline.filter(|items| !items.is_empty()) {
        let resumed = build_restored_context_prompt(tl, clean_user);
        if resumed != clean_user {
            sections.push(resumed);
            return sections.join("\n\n");
        }
    }
    sections.push(format!("User request: {clean_user}"));
    sections.join("\n\n")
}

pub fn build_restored_context_prompt(timeline: &[AcpTimelineItem], user_prompt: &str) -> String {
    let entries: Vec<String> = timeline
        .iter()
        .filter_map(|item| match item {
            AcpTimelineItem::User {
                text, attachments, ..
            } => {
                let clean = strip_injected_acp_prompt_context(text);
                let trimmed = clean.trim();
                let att_summary = if attachments.is_empty() {
                    String::new()
                } else {
                    let names: Vec<String> = attachments
                        .iter()
                        .map(|a| match a.path.as_deref() {
                            Some(p) => format!("{} ({p})", a.name),
                            None => a.name.clone(),
                        })
                        .collect();
                    format!("[Attachments: {}]", names.join(", "))
                };
                match (trimmed.is_empty(), att_summary.is_empty()) {
                    (true, true) => None,
                    (false, true) => Some(format!("User: {trimmed}")),
                    (true, false) => Some(format!("User: {att_summary}")),
                    (false, false) => Some(format!("User: {trimmed}\n{att_summary}")),
                }
            }
            AcpTimelineItem::Assistant { text, .. } => {
                let clean = text.trim();
                (!clean.is_empty()).then(|| format!("Assistant: {clean}"))
            }
            AcpTimelineItem::Tool { title, status, .. } => {
                let clean = title.trim();
                (!clean.is_empty()).then(|| format!("[Tool: {clean} ({status})]"))
            }
            AcpTimelineItem::Thought { .. }
            | AcpTimelineItem::Permission { .. }
            | AcpTimelineItem::Error { .. } => None,
        })
        .collect();

    if entries.is_empty() {
        return user_prompt.to_string();
    }

    let recent_start = entries.len().saturating_sub(8);
    let mut history = entries[recent_start..].join("\n\n");
    const MAX_CONTEXT_CHARS: usize = 3600;
    if history.chars().count() > MAX_CONTEXT_CHARS {
        let skipped = history.chars().count() - MAX_CONTEXT_CHARS;
        history = format!("…{}", history.chars().skip(skipped).collect::<String>());
    }

    format!(
        "[Resumed session context from earlier messages]\n{history}\n\n[Current user request]\n{user_prompt}"
    )
}

/// Build a localized prompt that asks an auto-resumed ACP session to inspect workspace
/// progress and avoid repeating completed external side effects before continuing its task.
pub fn build_auto_resume_prompt(locale: ResolvedLocale) -> String {
    match locale {
        ResolvedLocale::ZhCn => "应用刚刚重启恢复：上一轮任务在执行过程中被中断。请先核对当前工作区状态、文件改动与既有进度，确认哪些步骤已完成、避免重复执行外部写操作或已落地的提交，然后继续完成原任务。".to_string(),
        ResolvedLocale::EnUs => "App restarted and auto-resumed: the previous turn was interrupted mid-run. Please check the current workspace state, recent changes, and existing progress first, avoid repeating already-completed external write operations, and continue completing the original task.".to_string(),
    }
}

/// Extract a structured JSON object or array from raw agent text (direct JSON or fenced ````json` block).
pub fn extract_structured_json(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
    {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if matches!(val, Value::Object(_) | Value::Array(_)) {
                return Some(val);
            }
        }
    }

    let mut search_from = 0;
    while let Some(rel_start) = trimmed[search_from..].find("```") {
        let fence_start = search_from + rel_start + 3;
        let Some(rel_newline) = trimmed[fence_start..].find('\n') else {
            break;
        };
        let lang = trimmed[fence_start..fence_start + rel_newline]
            .trim()
            .to_ascii_lowercase();
        let body_start = fence_start + rel_newline + 1;
        let Some(rel_end) = trimmed[body_start..].find("```") else {
            break;
        };
        if lang.is_empty() || lang == "json" {
            let candidate = trimmed[body_start..body_start + rel_end].trim();
            if let Ok(val) = serde_json::from_str::<Value>(candidate) {
                if matches!(val, Value::Object(_) | Value::Array(_)) {
                    return Some(val);
                }
            }
        }
        search_from = body_start + rel_end + 3;
    }

    None
}

/// Execute a single one-shot ACP prompt inside `config.cwd` (with injected local MCP Server),
/// streaming all `AcpEvent` updates through `event_tx`, supporting immediate subprocess cancellation,
/// and returning the process to 0 MB idle footprint upon completion.
pub async fn run_acp_prompt_once(
    config: &AcpAgentConfig,
    mcp_url: &str,
    mcp_token: &str,
    prompt: &str,
    mut cancel_rx: oneshot::Receiver<()>,
    event_tx: tokio::sync::mpsc::UnboundedSender<AcpEvent>,
) -> Result<AcpRunOutcome, AcpError> {
    if config.cwd.trim().is_empty() || !Path::new(&config.cwd).is_dir() {
        return Err(AcpError::Rpc(format!(
            "working directory does not exist: {}",
            config.cwd
        )));
    }

    let mut client = AcpClient::spawn(config).await?;
    let mut evt_rx = client.subscribe();

    let collector = tokio::spawn(async move {
        let mut collected_text = String::new();
        loop {
            match evt_rx.recv().await {
                Ok(evt) => {
                    let is_finished = matches!(evt, AcpEvent::TurnFinished { .. });
                    if let AcpEvent::TextChunk { ref text } = evt {
                        collected_text.push_str(text);
                    }
                    let _ = event_tx.send(evt);
                    if is_finished {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
        collected_text
    });

    let exec_res = tokio::select! {
        _ = &mut cancel_rx => {
            collector.abort();
            let _ = client.shutdown().await;
            return Ok(AcpRunOutcome::Cancelled);
        }
        res = async {
            client.initialize().await?;
            client.start_session(&config.cwd, mcp_url, mcp_token).await?;
            client.prompt(prompt).await
        } => res,
    };

    match exec_res {
        Ok(result) => {
            let streamed_text =
                tokio::time::timeout(std::time::Duration::from_millis(500), collector)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_default();
            let _ = client.shutdown().await;

            let text = if !streamed_text.trim().is_empty() {
                streamed_text
            } else {
                result
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| result.get("content").and_then(Value::as_str))
                    .unwrap_or_default()
                    .to_string()
            };
            let stop_reason = result
                .get("stopReason")
                .and_then(Value::as_str)
                .unwrap_or("end_turn")
                .to_string();
            let structured = extract_structured_json(&text);
            Ok(AcpRunOutcome::Completed(AcpPromptRunOutput {
                text,
                structured,
                stop_reason,
            }))
        }
        Err(err) => {
            let _ = client.shutdown().await;
            let _ = tokio::time::timeout(std::time::Duration::from_millis(200), collector).await;
            Err(err)
        }
    }
}
