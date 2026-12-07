use super::super::protocol::MAX_TIMELINE_ITEMS;
use super::super::types::{AcpError, AcpEvent, AcpModelSetResult};
use super::session::ManagedAcpSession;
use super::AcpSessionPool;
use core_bus::EventBus;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tracing::info;
use widget_pkg::{AcpPermissionDecision, AcpPermissionMode, AcpSessionStatus, AcpTimelineItem};

impl AcpSessionPool {
    pub async fn respond_permission(
        &self,
        session_id: &str,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        let client =
            client_opt.ok_or_else(|| AcpError::Rpc("session process is not active".into()))?;
        client.respond_permission(request_id, decision).await?;
        if decision == AcpPermissionDecision::AllowSession {
            if let Ok(mut g) = session.permission_mode.lock() {
                *g = AcpPermissionMode::AutoSession;
            }
            let now = EventBus::now_ms();
            let _ = self.bus.store().update_acp_session_permission_mode(
                session_id,
                AcpPermissionMode::AutoSession,
                now,
            );
            let (engine, _, _) = session.snapshot_meta();
            let (mid, avail, sup) = session.current_model_state();
            self.emit_event(
                session_id,
                &engine,
                AcpEvent::SessionMetaUpdated {
                    remote_session_id: session.current_remote_session_id(),
                    model_id: mid,
                    available_models: avail,
                    model_switch_supported: sup,
                    permission_mode: Some(AcpPermissionMode::AutoSession),
                    mode_id: client.capabilities_snapshot().current_mode_id,
                },
            );
        }
        Ok(())
    }

    pub async fn set_session_model(
        &self,
        session_id: &str,
        model_id: &str,
    ) -> Result<AcpModelSetResult, AcpError> {
        let clean_model = model_id.trim().to_string();
        if clean_model.is_empty() {
            return Err(AcpError::Rpc("modelId must not be empty".into()));
        }
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        let (_, avail, existing_sup) = session.current_model_state();
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());

        let result = if let Some(client) = client_opt {
            match client.set_model(&clean_model).await {
                Ok(res) => res,
                Err(err) => AcpModelSetResult {
                    supported: false,
                    applied_live: false,
                    current_model_id: session.model_id.lock().ok().and_then(|g| g.clone()),
                    message: Some(err.to_string()),
                },
            }
        } else {
            AcpModelSetResult {
                supported: existing_sup.unwrap_or(true),
                applied_live: false,
                current_model_id: Some(clean_model.clone()),
                message: None,
            }
        };

        let now = EventBus::now_ms();
        let next_model = if result.supported {
            Some(
                result
                    .current_model_id
                    .clone()
                    .unwrap_or_else(|| clean_model.clone()),
            )
        } else {
            result.current_model_id.clone()
        };
        let next_sup = if result.supported {
            existing_sup.or(Some(true))
        } else {
            Some(false)
        };
        if let Ok(mut g) = session.model_id.lock() {
            *g = next_model.clone();
        }
        if let Ok(mut g) = session.model_switch_supported.lock() {
            *g = next_sup;
        }
        let _ = self.bus.store().update_acp_session_model(
            session_id,
            next_model.as_deref(),
            &avail,
            next_sup.unwrap_or(true),
            now,
        );
        self.bus
            .acp_state()
            .update_remote_meta(session_id, None, next_model.as_deref(), now);
        self.emit_event(
            session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: session.current_remote_session_id(),
                model_id: next_model.clone(),
                available_models: avail,
                model_switch_supported: next_sup,
                permission_mode: Some(session.current_permission_mode()),
                mode_id: None,
            },
        );
        Ok(AcpModelSetResult {
            current_model_id: next_model,
            ..result
        })
    }

    pub async fn set_session_permission_mode(
        &self,
        session_id: &str,
        mode: AcpPermissionMode,
    ) -> Result<(), AcpError> {
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        if let Ok(mut g) = session.permission_mode.lock() {
            *g = mode;
        }
        if let Ok(mut g) = session.interactive_permissions.lock() {
            *g = mode != AcpPermissionMode::AutoSession;
        }

        let now = EventBus::now_ms();
        self.bus
            .acp_state()
            .set_permission_mode(session_id, mode, now);

        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());
        let mut applied_mode_id = None;
        if let Some(client) = client_opt {
            applied_mode_id = client.set_permission_mode(mode).await?;
            if !client.has_pending_permissions().await
                && session.current_status() == AcpSessionStatus::Waiting
            {
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Running,
                    None,
                    true,
                );
            }
        }

        let (mid, avail, sup) = session.current_model_state();
        self.emit_event(
            session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: session.current_remote_session_id(),
                model_id: mid,
                available_models: avail,
                model_switch_supported: sup,
                permission_mode: Some(mode),
                mode_id: applied_mode_id,
            },
        );
        Ok(())
    }

    pub async fn sync_session_timeline(
        &self,
        session_id: &str,
        timeline: Vec<AcpTimelineItem>,
    ) -> Result<(), AcpError> {
        if timeline.is_empty() {
            self.reset_session(session_id).await?;
            return Ok(());
        }
        let bounded: Vec<AcpTimelineItem> = if timeline.len() > MAX_TIMELINE_ITEMS {
            timeline[timeline.len() - MAX_TIMELINE_ITEMS..].to_vec()
        } else {
            timeline
        };
        if let Some(sess) = self.sessions.lock().await.get(session_id).cloned() {
            if let Ok(mut g) = sess.timeline.lock() {
                *g = bounded.clone();
            }
        }
        let _ =
            self.bus
                .store()
                .update_acp_session_timeline(session_id, &bounded, EventBus::now_ms());
        Ok(())
    }

    /// Clear conversation timeline and remote session binding so the next message starts
    /// a fresh round while preserving persisted session configuration such as `system_prompt`.
    pub async fn reset_session(&self, session_id: &str) -> Result<(), AcpError> {
        let _ = self.disconnect_session(session_id).await?;
        let now = EventBus::now_ms();
        if let Some(sess) = self.sessions.lock().await.get(session_id).cloned() {
            if let Ok(mut g) = sess.timeline.lock() {
                g.clear();
            }
            if let Ok(mut g) = sess.remote_session_id.lock() {
                *g = None;
            }
            sess.needs_context_bootstrap.store(false, Ordering::SeqCst);
            sess.needs_prompt_context.store(true, Ordering::SeqCst);
        }
        self.bus.acp_state().reset_session_timeline(session_id, now);
        let _ = self
            .bus
            .store()
            .reset_acp_session_auto_resume_attempts(session_id);
        Ok(())
    }

    pub async fn archive_session(
        &self,
        session_id: &str,
        timeline_override: Option<Vec<AcpTimelineItem>>,
    ) -> Result<Option<widget_pkg::AcpSessionCardRecord>, AcpError> {
        let _ = self.disconnect_session(session_id).await?;
        let removed = self.sessions.lock().await.remove(session_id);
        let fallback_tl = removed.as_ref().map(|s| s.timeline_snapshot());
        let final_tl = timeline_override.or(fallback_tl).map(|tl| {
            if tl.len() > MAX_TIMELINE_ITEMS {
                tl[tl.len() - MAX_TIMELINE_ITEMS..].to_vec()
            } else {
                tl
            }
        });
        let now = EventBus::now_ms();
        let archived = self
            .bus
            .store()
            .archive_acp_session(session_id, final_tl.as_deref(), now)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        if archived.is_some() {
            self.bus
                .acp_state()
                .set_archived_state(session_id, None, false, true, now);
        }
        Ok(archived)
    }

    pub async fn restore_session(
        &self,
        session_id: &str,
        fallback_canvas_id: Option<&str>,
    ) -> Result<Option<widget_pkg::AcpSessionCardRecord>, AcpError> {
        let now = EventBus::now_ms();
        let restored = self
            .bus
            .store()
            .restore_acp_session(session_id, fallback_canvas_id, now)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        if let Some(ref rec) = restored {
            let _ = self
                .bus
                .store()
                .reset_acp_session_auto_resume_attempts(&rec.session_id);
            self.bus.acp_state().set_archived_state(
                session_id,
                Some(&rec.canvas_id),
                true,
                false,
                rec.updated_at,
            );
            let sess = Arc::new(ManagedAcpSession::from_record(rec.clone()));
            self.sessions
                .lock()
                .await
                .insert(rec.session_id.clone(), sess);
        }
        Ok(restored)
    }

    pub async fn disconnect_session(&self, session_id: &str) -> Result<bool, AcpError> {
        let session = match self.sessions.lock().await.get(session_id).cloned() {
            Some(s) => s,
            None => return Ok(false),
        };
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        if let Ok(mut g) = session.cancel_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        let handle = session.client.lock().await.take();
        let was_connected = if let Some(h) = handle {
            if let Some(rid) = h.client.remote_session_id() {
                if let Ok(mut g) = session.remote_session_id.lock() {
                    *g = Some(rid);
                }
            }
            h.forwarder.abort();
            let _ = h.client.shutdown_ref().await;
            true
        } else {
            false
        };
        let now = EventBus::now_ms();
        let tl = session.timeline_snapshot();
        let _ = self
            .bus
            .store()
            .update_acp_session_timeline(session_id, &tl, now);
        let _ = self.bus.store().update_acp_session_remote_id(
            session_id,
            session.current_remote_session_id().as_deref(),
            now,
        );
        let (engine, _, _) = session.snapshot_meta();
        self.bus.remove_in_app_acp_session(&engine, session_id);
        self.bus
            .acp_state()
            .set_connected(session_id, false, EventBus::now_ms());
        self.bus.acp_state().flush_session(session_id);
        Self::sync_status(
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Idle,
            None,
            true,
        );
        self.session_settled_notify.notify_waiters();
        Ok(was_connected)
    }

    pub async fn destroy_session(&self, session_id: &str) -> Result<bool, AcpError> {
        let removed = self.sessions.lock().await.remove(session_id);
        let Some(session) = removed else {
            self.bus.acp_state().remove_session(session_id);
            return Ok(false);
        };
        session.destroyed.store(true, Ordering::SeqCst);
        session.turn_cancelled.store(true, Ordering::SeqCst);
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        if let Ok(mut g) = session.route_tx.lock() {
            *g = None;
        }
        if let Ok(mut g) = session.cancel_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        if let Some(h) = session.client.lock().await.take() {
            h.forwarder.abort();
            let _ = h.client.shutdown_ref().await;
        }
        let (engine, title, cwd) = session.snapshot_meta();
        self.bus.publish_acp_session_status(
            session_id,
            &engine,
            &cwd,
            &title,
            AcpSessionStatus::Done,
            None,
        );
        self.bus.remove_in_app_acp_session(&engine, session_id);
        self.bus.acp_state().remove_session(session_id);
        self.session_settled_notify.notify_waiters();
        Ok(true)
    }

    pub async fn reap_idle_sessions(&self, max_idle: Duration) -> usize {
        let sessions: Vec<Arc<ManagedAcpSession>> =
            self.sessions.lock().await.values().cloned().collect();
        let mut reaped = 0usize;
        for session in sessions {
            let status = session.current_status();
            if matches!(
                status,
                AcpSessionStatus::Running | AcpSessionStatus::Waiting
            ) {
                continue;
            }
            let elapsed = session
                .last_active
                .lock()
                .map(|t| t.elapsed())
                .unwrap_or(Duration::ZERO);
            if elapsed <= max_idle {
                continue;
            }
            if let Some(handle) = session.client.lock().await.take() {
                let (engine, _, _) = session.snapshot_meta();
                info!(
                    session_id = %session.session_id,
                    engine = %engine,
                    "reaping idle ACP agent subprocess"
                );
                if let Some(rid) = handle.client.remote_session_id() {
                    if let Ok(mut g) = session.remote_session_id.lock() {
                        *g = Some(rid);
                    }
                }
                handle.forwarder.abort();
                let _ = handle.client.shutdown_ref().await;
                let now = EventBus::now_ms();
                let tl = session.timeline_snapshot();
                let _ = self
                    .bus
                    .store()
                    .update_acp_session_timeline(&session.session_id, &tl, now);
                let _ = self.bus.store().update_acp_session_remote_id(
                    &session.session_id,
                    session.current_remote_session_id().as_deref(),
                    now,
                );
                self.bus
                    .remove_in_app_acp_session(&engine, &session.session_id);
                self.bus
                    .acp_state()
                    .set_connected(&session.session_id, false, EventBus::now_ms());
                self.bus.acp_state().flush_session(&session.session_id);
                reaped += 1;
            }
        }
        reaped
    }

    pub async fn shutdown_all(&self) {
        self.shutdown_requested.store(true, Ordering::SeqCst);
        self.session_settled_notify.notify_waiters();
        let sessions: Vec<Arc<ManagedAcpSession>> = {
            let mut guard = self.sessions.lock().await;
            guard.drain().map(|(_, v)| v).collect()
        };
        for session in sessions {
            session.destroyed.store(true, Ordering::SeqCst);
            session.auto_resume_suppressed.store(true, Ordering::SeqCst);
            if let Ok(mut g) = session.route_tx.lock() {
                *g = None;
            }
            if let Some(handle) = session.client.lock().await.take() {
                handle.forwarder.abort();
                let _ = handle.client.shutdown_ref().await;
            }
            let now = EventBus::now_ms();
            let tl = session.timeline_snapshot();
            if !tl.is_empty() {
                let _ = self
                    .bus
                    .store()
                    .update_acp_session_timeline(&session.session_id, &tl, now);
            }
            self.bus
                .acp_state()
                .set_connected(&session.session_id, false, now);
            self.bus.acp_state().flush_session(&session.session_id);
        }
        self.bus.clear_in_app_acp_sessions();
    }
}
