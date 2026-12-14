use super::{AcpSessionError, AcpSessionService};
use crate::acp::types::ACP_DRAWER_SESSION_ID;
use hub_contracts::acp::{
    AcpDispatchSource, AcpPermissionDecision, AcpPromptAttachment, AcpTimelineItem,
};
use hub_contracts::ipc::{AcpCancelOutcome, AcpSendOutcome};
use serde_json::Value;

impl AcpSessionService {
    pub fn resolve_dispatch_source(
        &self,
        raw_source: Option<&Value>,
        default_kind: &str,
    ) -> Result<AcpDispatchSource, AcpSessionError> {
        let store = &self.store;
        match raw_source {
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: None,
                        label: None,
                    });
                }
                let stripped = trimmed.strip_prefix("session:").map(str::trim);
                let candidate = stripped.unwrap_or(trimmed);
                if let Some(rec) = store.get_acp_session_with_timeline_limit(candidate, 0)? {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(rec.session_id),
                        label: Some(rec.title),
                    });
                }
                if stripped.is_some() || candidate.starts_with("acp-") {
                    return Ok(AcpDispatchSource {
                        kind: default_kind.to_string(),
                        session_id: Some(candidate.to_string()),
                        label: None,
                    });
                }
                Ok(AcpDispatchSource {
                    kind: default_kind.to_string(),
                    session_id: None,
                    label: Some(trimmed.to_string()),
                })
            }
            Some(Value::Object(map)) => {
                let kind = map
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_kind)
                    .to_string();
                let session_id = map
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let explicit_label = map
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let label = match (explicit_label, session_id.as_deref()) {
                    (Some(lbl), _) => Some(lbl),
                    (None, Some(sid)) => store
                        .get_acp_session_with_timeline_limit(sid, 0)?
                        .map(|rec| rec.title),
                    (None, None) => None,
                };
                Ok(AcpDispatchSource {
                    kind,
                    session_id,
                    label,
                })
            }
            _ => Ok(AcpDispatchSource {
                kind: default_kind.to_string(),
                session_id: None,
                label: None,
            }),
        }
    }

    pub async fn sync_timeline(
        &self,
        session_id: &str,
        timeline: Vec<AcpTimelineItem>,
    ) -> Result<(), AcpSessionError> {
        self.acp_pool
            .sync_session_timeline(session_id, timeline)
            .await?;
        Ok(())
    }

    pub async fn prompt_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
        fallback_cwd: Option<&str>,
    ) -> Result<Value, AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        Ok(self
            .acp_pool
            .prompt_session_with_attachments(session_id, text, display_text, attachments)
            .await?)
    }

    pub async fn prompt_with_display(
        &self,
        session_id: Option<&str>,
        text: &str,
        display_text: Option<&str>,
        fallback_cwd: Option<&str>,
    ) -> Result<Value, AcpSessionError> {
        let sid = session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ACP_DRAWER_SESSION_ID);
        self.ensure_drawer_if_needed(sid, fallback_cwd).await?;
        Ok(self
            .acp_pool
            .prompt_session_with_display(sid, text, display_text)
            .await?)
    }

    pub async fn send_prompt_with_attachments(
        &self,
        session_id: &str,
        text: &str,
        display_text: Option<&str>,
        attachments: Vec<AcpPromptAttachment>,
        source: Option<AcpDispatchSource>,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSendOutcome, AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        Ok(self
            .acp_pool
            .send_prompt_with_attachments(session_id, text, display_text, attachments, source)
            .await?)
    }

    pub async fn send_prompt(
        &self,
        session_id: &str,
        prompt: &str,
        source: Option<AcpDispatchSource>,
    ) -> Result<AcpSendOutcome, AcpSessionError> {
        Ok(self
            .acp_pool
            .send_prompt(session_id, prompt, source)
            .await?)
    }

    pub async fn remove_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
    ) -> Result<bool, AcpSessionError> {
        Ok(self
            .acp_pool
            .remove_queued_prompt(session_id, index)
            .await?)
    }

    pub async fn run_queued_prompt(
        &self,
        session_id: &str,
        index: usize,
        force: bool,
    ) -> Result<Option<AcpSendOutcome>, AcpSessionError> {
        Ok(self
            .acp_pool
            .run_queued_prompt_with_force(session_id, index, force)
            .await?)
    }

    pub async fn cancel(&self, session_id: &str) -> Result<bool, AcpSessionError> {
        Ok(self.acp_pool.cancel_session(session_id).await?)
    }

    pub async fn cancel_with_outcome(
        &self,
        session_id: &str,
    ) -> Result<AcpCancelOutcome, AcpSessionError> {
        Ok(self
            .acp_pool
            .cancel_session_with_outcome(session_id)
            .await?)
    }

    pub async fn respond_permission(
        &self,
        session_id: &str,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), AcpSessionError> {
        self.acp_pool
            .respond_permission(session_id, request_id, decision)
            .await?;
        Ok(())
    }
}
