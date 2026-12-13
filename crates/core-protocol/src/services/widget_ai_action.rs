use crate::acp::{
    detect_available_agents, infer_acp_engine, run_acp_prompt_once, AcpAgentConfig, AcpEvent,
    AcpRunOutcome,
};
use core_bus::{AgentTaskState, AiActionBackfillOutcome, BusError, EventBus};
use hub_app::AppError;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use uuid::Uuid;
use widget_pkg::{render_ai_prompt_template, resolve_action_cwd, BusEvent};

#[derive(Debug, Clone)]
pub struct StartWidgetAiActionInput {
    pub widget_id: String,
    pub action_id: String,
    pub confirmed: bool,
    pub payload: Option<Value>,
    pub current_state: Option<Value>,
    pub agent_command: Option<String>,
    pub agent_args: Vec<String>,
    pub fallback_cwd: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartWidgetAiActionOutcome {
    pub run_id: String,
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub cwd: String,
}

#[derive(Debug, Clone)]
pub struct AdoptWidgetAiActionInput {
    pub widget_id: String,
    pub action_id: String,
    pub cwd: String,
    pub text: String,
    pub structured: Option<Value>,
    pub current_state: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetAiActionStreamEvent {
    pub run_id: String,
    pub widget_id: String,
    pub action_id: String,
    pub label: String,
    pub cwd: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structured: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_topic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backfilled_state: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_event: Option<BusEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Application service orchestrating card-triggered `ai_prompt` ACP runs, cancellation,
/// and result adoption/backfill.
#[derive(Clone)]
pub struct WidgetAiActionService {
    bus: EventBus,
    runs: Arc<AsyncMutex<HashMap<String, oneshot::Sender<()>>>>,
    mcp_url: String,
    mcp_token: String,
}

impl WidgetAiActionService {
    pub fn new(
        bus: EventBus,
        runs: Arc<AsyncMutex<HashMap<String, oneshot::Sender<()>>>>,
        mcp_url: String,
        mcp_token: String,
    ) -> Self {
        Self {
            bus,
            runs,
            mcp_url,
            mcp_token,
        }
    }

    pub async fn start<F>(
        &self,
        input: StartWidgetAiActionInput,
        emit_event: F,
    ) -> Result<StartWidgetAiActionOutcome, AppError>
    where
        F: Fn(WidgetAiActionStreamEvent) + Send + Sync + 'static,
    {
        let pkg = self
            .bus
            .store()
            .get_widget(&input.widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(input.widget_id.clone())))?;

        let action = pkg
            .manifest
            .actions
            .iter()
            .find(|a| a.id == input.action_id)
            .cloned()
            .ok_or_else(|| {
                AppError::Bus(BusError::ActionNotFound(
                    input.widget_id.clone(),
                    input.action_id.clone(),
                ))
            })?;

        if action.effective_kind() != "ai_prompt" {
            return Err(AppError::InvalidInput(format!(
                "action '{}' has type '{}', expected 'ai_prompt'",
                action.id,
                action.effective_kind()
            )));
        }

        if action.requires_confirm && !input.confirmed {
            return Err(AppError::InvalidInput(format!(
                "confirmation required before executing action '{}'",
                action.id
            )));
        }

        let tpl = action
            .prompt_template
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "ai_prompt action '{}' missing promptTemplate",
                    action.id
                ))
            })?;

        let effective_config = self.bus.load_effective_config(&pkg)?;
        let desktop_settings = self.bus.store().load_desktop_settings().unwrap_or_default();

        let cwd = resolve_action_cwd(
            &action,
            &pkg.manifest.config_schema,
            &effective_config,
            desktop_settings.default_cwd.as_deref(),
            &input.fallback_cwd,
        )?;

        if !Path::new(&cwd).is_dir() {
            return Err(AppError::InvalidInput(format!("工作目录不存在：{cwd}")));
        }

        let state_val = match input.current_state {
            Some(val) if val.is_object() => val,
            _ => self
                .bus
                .store()
                .get_widget_state(&input.widget_id)?
                .map(|rec| rec.state)
                .unwrap_or_else(|| json!({})),
        };

        let rendered_prompt = render_ai_prompt_template(
            tpl,
            &pkg.manifest,
            &state_val,
            &pkg.manifest.config_schema,
            &effective_config,
            &cwd,
            input.payload.as_ref(),
        )?;

        let (agent_cmd, agent_args) = if let Some(cmd) = input
            .agent_command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            (cmd.to_string(), input.agent_args)
        } else if let Some(installed) = detect_available_agents().into_iter().find(|a| a.installed)
        {
            (installed.command, installed.args)
        } else {
            return Err(AppError::InvalidInput(
                "未检测到可用的本地 ACP Agent，请在「设置 → Agent (ACP)」中配置命令".into(),
            ));
        };

        let acp_engine = infer_acp_engine(&agent_cmd, &agent_args);
        let run_id = format!("ai-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        self.runs.lock().await.insert(run_id.clone(), cancel_tx);

        let resp = StartWidgetAiActionOutcome {
            run_id: run_id.clone(),
            widget_id: input.widget_id.clone(),
            action_id: action.id.clone(),
            label: action.label.clone(),
            cwd: cwd.clone(),
        };

        let bus = self.bus.clone();
        let runs_map = self.runs.clone();
        let mcp_url = self.mcp_url.clone();
        let mcp_token = self.mcp_token.clone();
        let widget_id = input.widget_id;
        let action_label = action.label.clone();
        let action_id = action.id.clone();
        let result_topic = action.result_topic.clone();
        let result_target = action.result_target.clone();
        let emit_event = Arc::new(emit_event);

        tokio::spawn(async move {
            let make_base = |kind: &str| WidgetAiActionStreamEvent {
                run_id: run_id.clone(),
                widget_id: widget_id.clone(),
                action_id: action_id.clone(),
                label: action_label.clone(),
                cwd: cwd.clone(),
                kind: kind.to_string(),
                text: None,
                title: None,
                status: None,
                structured: None,
                stop_reason: None,
                result_topic: result_topic.clone(),
                result_target: result_target.clone(),
                backfilled_state: None,
                published_event: None,
                message: None,
            };

            emit_event(make_base("started"));

            let session_key = format!("card-action:{run_id}");
            if let Some(engine) = acp_engine {
                bus.update_in_app_acp_session(
                    engine,
                    &session_key,
                    AgentTaskState::Running,
                    Some(&action_label),
                );
            }

            let (acp_tx, mut acp_rx) = tokio::sync::mpsc::unbounded_channel::<AcpEvent>();
            let stream_emit = Arc::clone(&emit_event);
            let stream_run_id = run_id.clone();
            let stream_widget_id = widget_id.clone();
            let stream_action_id = action_id.clone();
            let stream_label = action_label.clone();
            let stream_cwd = cwd.clone();
            let forwarder = tokio::spawn(async move {
                while let Some(evt) = acp_rx.recv().await {
                    let mut payload = WidgetAiActionStreamEvent {
                        run_id: stream_run_id.clone(),
                        widget_id: stream_widget_id.clone(),
                        action_id: stream_action_id.clone(),
                        label: stream_label.clone(),
                        cwd: stream_cwd.clone(),
                        kind: String::new(),
                        text: None,
                        title: None,
                        status: None,
                        structured: None,
                        stop_reason: None,
                        result_topic: None,
                        result_target: None,
                        backfilled_state: None,
                        published_event: None,
                        message: None,
                    };
                    match evt {
                        AcpEvent::TextChunk { text } => {
                            payload.kind = "textChunk".into();
                            payload.text = Some(text);
                        }
                        AcpEvent::ThoughtChunk { text } => {
                            payload.kind = "thoughtChunk".into();
                            payload.text = Some(text);
                        }
                        AcpEvent::ToolCall { title, status, .. } => {
                            payload.kind = "toolCall".into();
                            payload.title = Some(title);
                            payload.status = Some(status);
                        }
                        AcpEvent::PermissionApproved { title } => {
                            payload.kind = "permissionApproved".into();
                            payload.title = Some(title);
                        }
                        AcpEvent::Error { message } => {
                            payload.kind = "error".into();
                            payload.message = Some(message);
                        }
                        AcpEvent::UserPrompt { .. }
                        | AcpEvent::TurnFinished { .. }
                        | AcpEvent::PermissionRequest { .. }
                        | AcpEvent::PermissionResolved { .. }
                        | AcpEvent::SessionMetaUpdated { .. }
                        | AcpEvent::ModelUpdated { .. }
                        | AcpEvent::TitleUpdated { .. }
                        | AcpEvent::StatusChanged { .. }
                        | AcpEvent::QueueUpdated { .. }
                        | AcpEvent::ObserverStatusChanged { .. } => continue,
                    }
                    stream_emit(payload);
                }
            });

            let acp_cfg = AcpAgentConfig {
                command: agent_cmd,
                args: agent_args,
                cwd: cwd.clone(),
            };
            let run_res = run_acp_prompt_once(
                &acp_cfg,
                &mcp_url,
                &mcp_token,
                &rendered_prompt,
                cancel_rx,
                acp_tx,
            )
            .await;

            let _ = forwarder.await;
            runs_map.lock().await.remove(&run_id);
            if let Some(engine) = acp_engine {
                bus.update_in_app_acp_session(engine, &session_key, AgentTaskState::Done, None);
            }

            match run_res {
                Ok(AcpRunOutcome::Cancelled) => {
                    emit_event(make_base("cancelled"));
                }
                Ok(AcpRunOutcome::Completed(output)) => {
                    match bus.apply_widget_ai_action_result(
                        &widget_id,
                        &action,
                        &cwd,
                        &output.text,
                        output.structured.as_ref(),
                        Some(state_val),
                        false,
                        false,
                    ) {
                        Ok(backfill) => {
                            let mut done = make_base("completed");
                            done.text = Some(output.text);
                            done.structured = output.structured;
                            done.stop_reason = Some(output.stop_reason);
                            done.backfilled_state = backfill.backfilled_state;
                            done.published_event = backfill.published_event;
                            emit_event(done);
                        }
                        Err(err) => {
                            let mut fail = make_base("error");
                            fail.message = Some(err.to_string());
                            emit_event(fail);
                        }
                    }
                }
                Err(err) => {
                    let mut fail = make_base("error");
                    fail.message = Some(err.to_string());
                    emit_event(fail);
                }
            }
        });

        Ok(resp)
    }

    pub async fn cancel(&self, run_id: &str) -> bool {
        let tx = self.runs.lock().await.remove(run_id);
        if let Some(sender) = tx {
            let _ = sender.send(());
            return true;
        }
        false
    }

    pub fn adopt(
        &self,
        input: AdoptWidgetAiActionInput,
    ) -> Result<AiActionBackfillOutcome, AppError> {
        let pkg = self
            .bus
            .store()
            .get_widget(&input.widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(input.widget_id.clone())))?;

        let action = pkg
            .manifest
            .actions
            .iter()
            .find(|a| a.id == input.action_id)
            .cloned()
            .ok_or_else(|| {
                AppError::Bus(BusError::ActionNotFound(
                    input.widget_id.clone(),
                    input.action_id.clone(),
                ))
            })?;

        Ok(self.bus.apply_widget_ai_action_result(
            &input.widget_id,
            &action,
            &input.cwd,
            &input.text,
            input.structured.as_ref(),
            input.current_state,
            true,
            true,
        )?)
    }
}
