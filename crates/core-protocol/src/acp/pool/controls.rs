use super::super::attachments::remove_managed_session_attachments;
use super::super::protocol::{sanitize_acp_session_title, MAX_TIMELINE_ITEMS};
use super::super::types::{
    AcpError, AcpEvent, AcpModelSetResult, AcpSessionConfigPatch, AcpSessionSpec,
    ACP_DRAWER_SESSION_ID,
};
use super::session::ManagedAcpSession;
use super::AcpSessionPool;
use core_bus::{normalize_engine_id, CanvasDeleteOutcome, EventBus};
use serde_json::json;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tracing::info;
use widget_pkg::{
    acp_permission_mode_is_interactive, derive_default_acp_title, expand_tilde_path,
    AcpPermissionDecision, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus,
    AcpThoughtLevelSetResult, AcpTimelineItem,
};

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
                    thought_level: None,
                    available_thought_levels: None,
                    thought_level_switch_supported: None,
                    permission_mode: Some(AcpPermissionMode::AutoSession),
                    mode_id: client.capabilities_snapshot().current_mode_id,
                    prompt_capabilities: None,
                    auto_deliver_artifacts: None,
                    observer_paused: None,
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
        let (_, mut avail, existing_sup) = session.current_model_state();
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());

        let mut refreshed_thought_meta: Option<(
            Option<String>,
            Vec<widget_pkg::AcpThoughtLevelOption>,
            bool,
        )> = None;

        let result = if let Some(client) = client_opt {
            match client.set_model(&clean_model).await {
                Ok(res) => {
                    let caps = client.capabilities_snapshot();
                    if !caps.available_models.is_empty() {
                        avail = caps.available_models.clone();
                        if let Ok(mut g) = session.available_models.lock() {
                            *g = avail.clone();
                        }
                    }
                    let (prev_tl, prev_tl_avail, prev_tl_sup) =
                        session.current_thought_level_state();
                    let next_tl_sup = !caps.available_thought_levels.is_empty()
                        && (caps.thought_level_config_id.is_some()
                            || caps.available_thought_levels.len() > 1);
                    let tl_changed = caps.current_thought_level != prev_tl
                        || caps.available_thought_levels != prev_tl_avail
                        || Some(next_tl_sup) != prev_tl_sup;
                    if tl_changed {
                        if let Ok(mut g) = session.thought_level.lock() {
                            *g = caps.current_thought_level.clone();
                        }
                        if let Ok(mut g) = session.available_thought_levels.lock() {
                            *g = caps.available_thought_levels.clone();
                        }
                        if let Ok(mut g) = session.thought_level_switch_supported.lock() {
                            *g = Some(next_tl_sup);
                        }
                        refreshed_thought_meta = Some((
                            caps.current_thought_level,
                            caps.available_thought_levels,
                            next_tl_sup,
                        ));
                    }
                    res
                }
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
        let (emit_tl, emit_tl_avail, emit_tl_sup) =
            if let Some((tl, tl_avail, tl_sup)) = refreshed_thought_meta {
                let _ = self.bus.store().update_acp_session_thought_level(
                    session_id,
                    tl.as_deref(),
                    &tl_avail,
                    tl_sup,
                    now,
                );
                (tl, Some(tl_avail), Some(tl_sup))
            } else {
                (None, None, None)
            };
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
                thought_level: emit_tl,
                available_thought_levels: emit_tl_avail,
                thought_level_switch_supported: emit_tl_sup,
                permission_mode: Some(session.current_permission_mode()),
                mode_id: None,
                prompt_capabilities: None,
                auto_deliver_artifacts: None,
                observer_paused: None,
            },
        );
        Ok(AcpModelSetResult {
            current_model_id: next_model,
            ..result
        })
    }

    pub async fn set_session_thought_level(
        &self,
        session_id: &str,
        thought_level: &str,
    ) -> Result<AcpThoughtLevelSetResult, AcpError> {
        let clean_level = thought_level.trim().to_string();
        if clean_level.is_empty() {
            return Err(AcpError::Rpc("thoughtLevel must not be empty".into()));
        }
        let session = self.get_or_load_session(session_id).await?;
        let (engine, _, _) = session.snapshot_meta();
        let (existing_level, mut avail_levels, existing_sup) =
            session.current_thought_level_state();
        let client_opt = session
            .client
            .lock()
            .await
            .as_ref()
            .map(|h| h.client.clone());

        let (result, next_sup) = if let Some(client) = client_opt {
            match client.set_thought_level(&clean_level).await {
                Ok(res) => {
                    let caps = client.capabilities_snapshot();
                    if !caps.available_thought_levels.is_empty() {
                        avail_levels = caps.available_thought_levels.clone();
                    }
                    let supported = if res.supported {
                        !avail_levels.is_empty()
                            && (caps.thought_level_config_id.is_some() || avail_levels.len() > 1)
                    } else {
                        false
                    };
                    (res, supported)
                }
                Err(err) => (
                    AcpThoughtLevelSetResult {
                        supported: false,
                        applied_live: false,
                        current_thought_level: existing_level.clone(),
                        message: Some(err.to_string()),
                    },
                    false,
                ),
            }
        } else if !avail_levels.is_empty() && existing_sup == Some(false) {
            (
                AcpThoughtLevelSetResult {
                    supported: false,
                    applied_live: false,
                    current_thought_level: existing_level.clone(),
                    message: Some(
                        "thought level switching is not supported by this session".into(),
                    ),
                },
                false,
            )
        } else {
            let sup_flag = if !avail_levels.is_empty() {
                existing_sup.unwrap_or(avail_levels.len() > 1)
            } else {
                existing_sup.unwrap_or(false)
            };
            (
                AcpThoughtLevelSetResult {
                    supported: true,
                    applied_live: false,
                    current_thought_level: Some(clean_level.clone()),
                    message: None,
                },
                sup_flag,
            )
        };

        let now = EventBus::now_ms();
        let next_level = if result.supported {
            Some(
                result
                    .current_thought_level
                    .clone()
                    .unwrap_or_else(|| clean_level.clone()),
            )
        } else {
            result.current_thought_level.clone()
        };
        if let Ok(mut g) = session.thought_level.lock() {
            *g = next_level.clone();
        }
        if let Ok(mut g) = session.available_thought_levels.lock() {
            *g = avail_levels.clone();
        }
        if let Ok(mut g) = session.thought_level_switch_supported.lock() {
            *g = Some(next_sup);
        }
        let _ = self.bus.store().update_acp_session_thought_level(
            session_id,
            next_level.as_deref(),
            &avail_levels,
            next_sup,
            now,
        );
        let (mid, models, model_sup) = session.current_model_state();
        self.emit_event(
            session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: session.current_remote_session_id(),
                model_id: mid,
                available_models: models,
                model_switch_supported: model_sup,
                thought_level: next_level.clone(),
                available_thought_levels: Some(avail_levels),
                thought_level_switch_supported: Some(next_sup),
                permission_mode: Some(session.current_permission_mode()),
                mode_id: None,
                prompt_capabilities: None,
                auto_deliver_artifacts: None,
                observer_paused: None,
            },
        );
        Ok(AcpThoughtLevelSetResult {
            current_thought_level: next_level,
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
        let _ = self
            .bus
            .store()
            .update_acp_session_permission_mode(session_id, mode, now);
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
                thought_level: None,
                available_thought_levels: None,
                thought_level_switch_supported: None,
                permission_mode: Some(mode),
                mode_id: applied_mode_id,
                prompt_capabilities: None,
                auto_deliver_artifacts: None,
                observer_paused: None,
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
        self.bus
            .acp_state()
            .sync_timeline_items(session_id, &bounded, EventBus::now_ms())
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        Ok(())
    }

    /// Update persisted session configuration (`engine`, `cwd`, `title`, optional command/systemPrompt/pinned).
    /// When `engine` or `cwd` changes, disconnects any active process, clears stale `remote_session_id`
    /// (and clears model fields on engine changes), persists SQLite, and notifies live subscribers.
    pub async fn update_session_config(
        &self,
        session_id: &str,
        patch: AcpSessionConfigPatch,
    ) -> Result<AcpSessionCardRecord, AcpError> {
        let existing = self
            .bus
            .store()
            .get_acp_session(session_id)
            .map_err(|e| AcpError::Rpc(e.to_string()))?
            .ok_or_else(|| AcpError::SessionNotFound(session_id.to_string()))?;

        let next_engine = patch
            .engine
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|raw| normalize_engine_id(raw).unwrap_or(raw).to_string())
            .unwrap_or_else(|| existing.engine.clone());

        let next_cwd = patch
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(expand_tilde_path)
            .unwrap_or_else(|| existing.cwd.clone());
        if !Path::new(&next_cwd).is_dir() {
            return Err(AcpError::InvalidCwd(next_cwd));
        }

        let engine_changed = next_engine != existing.engine;
        let cwd_changed = next_cwd != existing.cwd;
        let env_changed = engine_changed || cwd_changed;

        let explicit_title = patch.title.as_deref().and_then(sanitize_acp_session_title);
        let next_title = explicit_title.clone().unwrap_or_else(|| {
            if env_changed || existing.title.trim().is_empty() {
                derive_default_acp_title(&next_engine, &next_cwd)
            } else {
                existing.title.clone()
            }
        });

        if env_changed {
            let _ = self.disconnect_session(session_id).await;
        }

        let (next_cmd, next_args) = if patch.command.is_some() || patch.args.is_some() {
            (
                patch
                    .command
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string),
                patch.args.unwrap_or_default(),
            )
        } else if !engine_changed {
            (existing.command.clone(), existing.args.clone())
        } else {
            (None, Vec::new())
        };

        let now = EventBus::now_ms();
        let mut updated = existing.clone();
        updated.title = next_title.clone();
        updated.engine = next_engine.clone();
        updated.cwd = next_cwd.clone();
        updated.command = next_cmd.clone();
        updated.args = next_args.clone();
        if patch.clear_system_prompt {
            updated.system_prompt = None;
        } else if let Some(ref sp) = patch.system_prompt {
            let clean = sp.trim();
            updated.system_prompt = (!clean.is_empty()).then(|| clean.to_string());
        }
        if let Some(pinned) = patch.pinned {
            updated.pinned = pinned;
        }
        if let Some(auto_deliver) = patch.auto_deliver_artifacts {
            updated.auto_deliver_artifacts = auto_deliver;
        }
        if let Some(observer_paused) = patch.observer_paused {
            updated.observer_paused = observer_paused;
        }
        updated.updated_at = now;
        if env_changed {
            updated.status = AcpSessionStatus::Idle;
            updated.last_error = None;
            updated.remote_session_id = None;
        }
        if engine_changed {
            updated.model = None;
            updated.model_id = None;
            updated.available_models = Vec::new();
            updated.model_switch_supported = true;
            updated.thought_level = None;
            updated.available_thought_levels = Vec::new();
            updated.thought_level_switch_supported = false;
            updated.prompt_capabilities = None;
        }

        self.bus
            .store()
            .upsert_acp_session(&updated)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;
        if cwd_changed {
            let _ = self.bus.store().record_acp_recent_cwd(&next_cwd, now);
        }

        if let Some(sess) = self.sessions.lock().await.get(session_id).cloned() {
            sess.update_config(&AcpSessionSpec {
                session_id: session_id.to_string(),
                canvas_id: updated.canvas_id.clone(),
                engine: next_engine.clone(),
                title: next_title,
                command: next_cmd,
                args: next_args,
                cwd: next_cwd,
                system_prompt: updated.system_prompt.clone(),
                interactive_permissions: acp_permission_mode_is_interactive(
                    updated.permission_mode,
                ),
                permission_mode: updated.permission_mode,
                auto_deliver_artifacts: updated.auto_deliver_artifacts,
                observer_paused: updated.observer_paused,
                model_id: updated.model_id.clone(),
                available_models: updated.available_models.clone(),
                model_switch_supported: Some(updated.model_switch_supported),
                thought_level: updated.thought_level.clone(),
                available_thought_levels: updated.available_thought_levels.clone(),
                thought_level_switch_supported: Some(updated.thought_level_switch_supported),
                remote_session_id: updated.remote_session_id.clone(),
                prompt_capabilities: updated.prompt_capabilities.clone(),
                timeline: updated.timeline.clone(),
                parent_session_id: updated.parent_session_id.clone(),
            });
            if explicit_title.is_some() {
                sess.set_title_customized(true);
            } else if env_changed {
                sess.set_title_customized(false);
            }
            if env_changed {
                if let Ok(mut g) = sess.remote_session_id.lock() {
                    *g = None;
                }
                sess.set_last_sent_canvas_id(None);
                sess.set_last_sent_auto_deliver_artifacts(None);
                sess.set_last_sent_locale(None);
                sess.set_mcp_delivered_instructions(None);
                sess.set_status_state(AcpSessionStatus::Idle, None);
                sess.needs_prompt_context.store(true, Ordering::SeqCst);
                sess.needs_context_bootstrap
                    .store(!updated.timeline.is_empty(), Ordering::SeqCst);
            }
            if engine_changed {
                if let Ok(mut g) = sess.model_id.lock() {
                    *g = None;
                }
                if let Ok(mut g) = sess.available_models.lock() {
                    g.clear();
                }
                if let Ok(mut g) = sess.model_switch_supported.lock() {
                    *g = Some(true);
                }
                if let Ok(mut g) = sess.thought_level.lock() {
                    *g = None;
                }
                if let Ok(mut g) = sess.available_thought_levels.lock() {
                    g.clear();
                }
                if let Ok(mut g) = sess.thought_level_switch_supported.lock() {
                    *g = Some(false);
                }
                if let Ok(mut g) = sess.prompt_capabilities.lock() {
                    *g = None;
                }
            }
            let connected = sess.is_connected().await;
            let meta = self.build_live_meta(&sess, connected, Some(&updated.canvas_id));
            self.bus.acp_state().register_session(meta);
        } else {
            if let Some(auto_deliver) = patch.auto_deliver_artifacts {
                self.bus
                    .acp_state()
                    .set_auto_deliver_artifacts(session_id, auto_deliver, now);
            }
            if let Some(observer_paused) = patch.observer_paused {
                self.bus
                    .acp_state()
                    .set_observer_paused(session_id, observer_paused, now);
            }
            self.bus.acp_state().clear_session_runtime_meta(
                session_id,
                env_changed,
                engine_changed,
                now,
            );
        }

        self.bus.acp_state().clear_session_runtime_meta(
            session_id,
            env_changed,
            engine_changed,
            now,
        );

        self.emit_event(
            session_id,
            &next_engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: updated.remote_session_id.clone(),
                model_id: updated.model_id.clone(),
                available_models: updated.available_models.clone(),
                model_switch_supported: Some(updated.model_switch_supported),
                thought_level: updated.thought_level.clone(),
                available_thought_levels: Some(updated.available_thought_levels.clone()),
                thought_level_switch_supported: Some(updated.thought_level_switch_supported),
                permission_mode: Some(updated.permission_mode),
                mode_id: None,
                prompt_capabilities: updated.prompt_capabilities.clone(),
                auto_deliver_artifacts: Some(updated.auto_deliver_artifacts),
                observer_paused: Some(updated.observer_paused),
            },
        );
        if patch.observer_paused.is_some() {
            self.notify_observer_paused_changed(session_id, &next_engine, updated.observer_paused)
                .await;
        } else if patch.auto_deliver_artifacts == Some(false) {
            self.notify_observer_session_removed(session_id).await;
        }
        if updated.title != existing.title {
            self.bus.publish(
                "hub.acp.updated",
                json!({
                    "action": "titleUpdated",
                    "sessionId": session_id,
                    "canvasId": updated.canvas_id,
                    "title": updated.title,
                }),
                "acp:config_update",
            );
        }
        if env_changed {
            self.emit_event(
                session_id,
                &next_engine,
                AcpEvent::StatusChanged {
                    status: AcpSessionStatus::Idle,
                    message: None,
                },
            );
        }

        Ok(updated)
    }

    /// Clear conversation timeline and remote session binding so the next message starts
    /// a fresh round while preserving persisted session configuration such as `system_prompt`.
    pub async fn reset_session(&self, session_id: &str) -> Result<(), AcpError> {
        let _ = self.disconnect_session(session_id).await?;
        let now = EventBus::now_ms();
        let existing = self.sessions.lock().await.get(session_id).cloned();
        let sess_opt = match existing {
            Some(s) => Some(s),
            None => self.get_or_load_session(session_id).await.ok(),
        };
        let mut cleared_queue = false;
        let mut engine_opt = None;
        if let Some(ref sess) = sess_opt {
            {
                let mut ts = sess.turn_state.lock().await;
                if !ts.queue.is_empty() {
                    ts.queue.clear();
                    cleared_queue = true;
                }
                ts.active = false;
                ts.force_continue_prompt_id = None;
            }
            sess.turn_cancelled.store(false, Ordering::SeqCst);
            sess.set_last_sent_canvas_id(None);
            sess.set_last_sent_auto_deliver_artifacts(None);
            sess.set_last_sent_locale(None);
            sess.set_mcp_delivered_instructions(None);
            sess.set_status_state(AcpSessionStatus::Idle, None);
            if let Ok(mut g) = sess.timeline.lock() {
                g.clear();
            }
            if let Ok(mut g) = sess.remote_session_id.lock() {
                *g = None;
            }
            sess.needs_context_bootstrap.store(false, Ordering::SeqCst);
            sess.needs_prompt_context.store(true, Ordering::SeqCst);
            engine_opt = Some(sess.snapshot_meta().0);
        }
        self.bus.acp_state().reset_session_timeline(session_id, now);
        let _ = self
            .bus
            .store()
            .reset_acp_session_auto_resume_attempts(session_id);
        if let Some(attachments_dir) = self.acp_attachments_dir.as_deref() {
            remove_managed_session_attachments(attachments_dir, session_id);
        }
        if let Some(engine) = engine_opt {
            if cleared_queue {
                self.emit_event(
                    session_id,
                    &engine,
                    AcpEvent::QueueUpdated {
                        queued_prompts: Vec::new(),
                    },
                );
            }
            self.emit_event(
                session_id,
                &engine,
                AcpEvent::StatusChanged {
                    status: AcpSessionStatus::Idle,
                    message: None,
                },
            );
        }
        self.notify_observer_session_removed(session_id).await;
        Ok(())
    }

    pub async fn archive_session(
        &self,
        session_id: &str,
        timeline_override: Option<Vec<AcpTimelineItem>>,
    ) -> Result<Option<widget_pkg::AcpSessionCardRecord>, AcpError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpError::InvalidParams(
                "acp-drawer cannot be archived as a canvas card".into(),
            ));
        }
        if let Some(session) = self.sessions.lock().await.get(session_id).cloned() {
            session.turn_cancelled.store(true, Ordering::SeqCst);
            session.auto_resume_suppressed.store(true, Ordering::SeqCst);
            let mut ts = session.turn_state.lock().await;
            ts.queue.clear();
            ts.force_continue_prompt_id = None;
        }
        let _ = self.disconnect_session(session_id).await?;
        let removed = self.sessions.lock().await.remove(session_id);
        if let Some(ref session) = removed {
            session.destroyed.store(true, Ordering::SeqCst);
        }
        let final_tl = timeline_override.map(|tl| {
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
        self.notify_observer_session_removed(session_id).await;
        Ok(archived)
    }

    pub async fn restore_session(
        &self,
        session_id: &str,
        fallback_canvas_id: Option<&str>,
    ) -> Result<Option<widget_pkg::AcpSessionCardRecord>, AcpError> {
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpError::InvalidParams(
                "acp-drawer cannot be restored as a canvas card".into(),
            ));
        }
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
        if let Some(tx) = session.take_cancel_sender_for_generation(None) {
            let _ = tx.send(());
        }
        let handle = session.client.lock().await.take();
        session.set_mcp_delivered_instructions(None);
        let was_connected = if let Some(h) = handle {
            if let Some(rid) = h.client.remote_session_id() {
                if let Ok(mut g) = session.remote_session_id.lock() {
                    *g = Some(rid);
                }
            }
            h.forwarder.abort();
            h.client.detach().await;
            true
        } else {
            false
        };
        let now = EventBus::now_ms();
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
            if let Some(attachments_dir) = self.acp_attachments_dir.as_deref() {
                remove_managed_session_attachments(attachments_dir, session_id);
            }
            return Ok(false);
        };
        session.destroyed.store(true, Ordering::SeqCst);
        session.turn_cancelled.store(true, Ordering::SeqCst);
        session.auto_resume_suppressed.store(true, Ordering::SeqCst);
        session.turn_settled_notify.notify_waiters();
        {
            let mut ts = session.turn_state.lock().await;
            ts.queue.clear();
            ts.force_continue_prompt_id = None;
        }
        if let Ok(mut g) = session.route_tx.lock() {
            *g = None;
        }
        if let Some(tx) = session.take_cancel_sender_for_generation(None) {
            let _ = tx.send(());
        }
        if let Some(h) = session.client.lock().await.take() {
            h.forwarder.abort();
            h.client.detach().await;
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
        if let Some(attachments_dir) = self.acp_attachments_dir.as_deref() {
            remove_managed_session_attachments(attachments_dir, session_id);
        }
        self.notify_observer_session_removed(session_id).await;
        self.session_settled_notify.notify_waiters();
        Ok(true)
    }

    /// Gracefully shut down all shared background ACP engine host subprocesses (returning
    /// idle footprint to 0 MB) while keeping registered session cards and timelines intact
    /// so subsequent prompts transparently spawn a fresh shared host and restore via `session/load`.
    pub async fn shutdown_all_hosts(&self) -> usize {
        let sessions: Vec<Arc<ManagedAcpSession>> =
            self.sessions.lock().await.values().cloned().collect();
        for session in sessions {
            session.turn_settled_notify.notify_waiters();
            if let Some(tx) = session.take_cancel_sender_for_generation(None) {
                let _ = tx.send(());
            }
            if let Some(handle) = session.client.lock().await.take() {
                if let Some(rid) = handle.client.remote_session_id() {
                    if let Ok(mut g) = session.remote_session_id.lock() {
                        *g = Some(rid);
                    }
                }
                handle.forwarder.abort();
                handle.client.detach().await;
                let now = EventBus::now_ms();
                if let Some(rid) = session.current_remote_session_id() {
                    let _ = self.bus.store().update_acp_session_remote_id(
                        &session.session_id,
                        Some(&rid),
                        now,
                    );
                }
                let (engine, _, _) = session.snapshot_meta();
                self.bus
                    .remove_in_app_acp_session(&engine, &session.session_id);
                self.bus
                    .acp_state()
                    .set_connected(&session.session_id, false, now);
                self.bus.acp_state().flush_session(&session.session_id);
                Self::sync_status(
                    &self.bus,
                    &self.events_tx,
                    &self.event_seq,
                    &session,
                    AcpSessionStatus::Idle,
                    None,
                    true,
                );
            }
        }
        self.observer_manager.sleep_all().await;
        let terminated = self.host_pool.shutdown_all().await;
        self.session_settled_notify.notify_waiters();
        info!(terminated, "shut down all shared ACP engine host processes");
        terminated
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
            session.turn_settled_notify.notify_waiters();
            if let Ok(mut g) = session.route_tx.lock() {
                *g = None;
            }
            if let Some(handle) = session.client.lock().await.take() {
                if let Some(rid) = handle.client.remote_session_id() {
                    if let Ok(mut g) = session.remote_session_id.lock() {
                        *g = Some(rid);
                    }
                }
                handle.forwarder.abort();
                handle.client.detach().await;
            }
            let now = EventBus::now_ms();
            if let Some(rid) = session.current_remote_session_id() {
                let _ = self.bus.store().update_acp_session_remote_id(
                    &session.session_id,
                    Some(&rid),
                    now,
                );
            }
            self.bus
                .acp_state()
                .set_connected(&session.session_id, false, now);
            self.bus.acp_state().flush_session(&session.session_id);
        }
        self.observer_manager.shutdown();
        let _ = self.host_pool.shutdown_all().await;
        self.bus.clear_in_app_acp_sessions();
    }
}

#[async_trait::async_trait]
impl hub_app::CanvasDeletionHook for AcpSessionPool {
    async fn on_canvas_deleted(&self, canvas_id: &str, outcome: &CanvasDeleteOutcome) {
        if !outcome.deleted {
            return;
        }
        for session_id in &outcome.deleted_session_ids {
            if session_id == ACP_DRAWER_SESSION_ID {
                continue;
            }
            let _ = self.destroy_session(session_id).await;
            if let Some(attachments_dir) = self.acp_attachments_dir.as_deref() {
                remove_managed_session_attachments(attachments_dir, session_id);
            }
        }
        let drawer_on_deleted = self
            .bus
            .acp_state()
            .get_live_session(ACP_DRAWER_SESSION_ID)
            .is_some_and(|m| m.canvas_id == canvas_id);
        if drawer_on_deleted {
            self.sync_drawer_canvas_id_sync(widget_pkg::DEFAULT_CANVAS_ID);
        }
    }
}
