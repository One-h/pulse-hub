use super::super::host::AcpHostKey;
use super::super::live_state::AcpLiveStore;
use super::super::protocol::infer_turn_finished_status;
use super::super::session::AcpSessionClient;
use super::super::types::{
    derive_default_acp_title, extract_cwd_basename, AcpClientOptions, AcpDrawerEnsureParams,
    AcpError, AcpSessionSpec, AcpSessionStatusInfo, AcpSpawnParams, ACP_DRAWER_SESSION_ID,
};
use super::super::{AcpPermissionDelta, AcpToolCallDelta};
use super::session::{ActiveClientHandle, ManagedAcpSession};
use super::AcpSessionPool;
use core_bus::{normalize_engine_id, EventBus};
use hub_app::canvas_geometry::compute_acp_card_rendered_box;
use hub_app::{AppPaths, CanvasService, CardParentAnchor, CardPlacementKind, CardPlacementRequest};
use hub_contracts::acp::{
    AcpDispatchSource, AcpPermissionMode, AcpSessionCardRecord, AcpSessionStatus, AcpTimelineEntry,
    AcpTimelineItem, DEFAULT_ACP_CARD_HEIGHT, DEFAULT_ACP_CARD_WIDTH,
    DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::events::{HubAcpUpdatedPayload, HubEvent};
use hub_contracts::ipc::{AcpEvent, AcpSessionEvent, AcpSpawnLayout, AcpSpawnOutcome};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tracing::{debug, warn};
use uuid::Uuid;

impl AcpSessionPool {
    fn apply_protocol_title_update(
        acp_state: &AcpLiveStore,
        bus: &EventBus,
        session: &ManagedAcpSession,
        raw_title: &str,
        now_ms: i64,
    ) -> Option<String> {
        let applied = session.try_apply_protocol_title(raw_title)?;
        acp_state.update_title(&session.session_id, &applied, now_ms);
        bus.publish_hub(
            HubEvent::AcpUpdated(HubAcpUpdatedPayload {
                action: Some("titleUpdated".to_string()),
                session_id: Some(session.session_id.clone()),
                canvas_id: Some(session.snapshot_canvas_id()),
                title: Some(applied.clone()),
                ..Default::default()
            }),
            "acp:session_info_update",
        );
        Some(applied)
    }

    pub(super) async fn ensure_started(
        &self,
        session: &Arc<ManagedAcpSession>,
    ) -> Result<Arc<AcpSessionClient>, AcpError> {
        let mut client_guard = session.client.lock().await;
        if let Some(existing) = client_guard.as_ref() {
            if !existing.forwarder.is_finished() && existing.client.is_alive() {
                return Ok(existing.client.clone());
            }
            existing.forwarder.abort();
            existing.client.detach().await;
            *client_guard = None;
        }

        let (engine, _, cwd) = session.snapshot_meta();
        if !Path::new(&cwd).is_dir() {
            return Err(AcpError::InvalidCwd(cwd));
        }

        let (raw_cmd, raw_args) = self.resolve_session_command(session, &engine)?;
        let host_key = AcpHostKey::new(&engine, &raw_cmd, raw_args);
        let host = self.host_pool.get_or_start(&host_key).await?;
        let perm_mode = session.current_permission_mode();
        let client = AcpSessionClient::attach(
            host,
            AcpClientOptions {
                interactive_permissions: perm_mode.is_interactive(),
                permission_mode: Some(perm_mode),
                observer_zero_write: false,
            },
        );
        session.set_mcp_delivered_instructions(None);
        let existing_remote = session.current_remote_session_id();
        let tl_snapshot = session.timeline_snapshot();
        let has_timeline = tl_snapshot.len() > 1
            || tl_snapshot
                .iter()
                .any(|item| !matches!(item, AcpTimelineItem::User { .. }));
        let mut used_load = false;
        let pulse_sid = Some(session.session_id.as_str());
        let snap = if let Some(ref rid) = existing_remote {
            let mut restored: Option<crate::acp::AcpSessionCapabilitiesSnapshot> = None;
            if client.supports_load_session() {
                client.set_suppress_replay_updates(has_timeline);
                let loaded = client
                    .load_session_for_session(rid, &cwd, &self.mcp_url, &self.mcp_token, pulse_sid)
                    .await;
                client.set_suppress_replay_updates(false);
                match loaded {
                    Ok(s) => {
                        used_load = true;
                        restored = Some(s);
                    }
                    Err(err) => {
                        debug!(
                            session_id = %session.session_id,
                            remote_session_id = %rid,
                            error = %err,
                            "session/load unavailable or rejected"
                        );
                    }
                }
            }
            if restored.is_none() && client.supports_resume_session() {
                client.set_suppress_replay_updates(has_timeline);
                let resumed = client
                    .resume_session_for_session(
                        rid,
                        &cwd,
                        &self.mcp_url,
                        &self.mcp_token,
                        pulse_sid,
                    )
                    .await;
                client.set_suppress_replay_updates(false);
                match resumed {
                    Ok(s) => {
                        used_load = true;
                        restored = Some(s);
                    }
                    Err(err) => {
                        debug!(
                            session_id = %session.session_id,
                            remote_session_id = %rid,
                            error = %err,
                            "session/resume unavailable or rejected; starting fresh remote session with context"
                        );
                    }
                }
            }
            match restored {
                Some(s) => s,
                None => {
                    client
                        .start_session_with_snapshot_for_session(
                            &cwd,
                            &self.mcp_url,
                            &self.mcp_token,
                            pulse_sid,
                        )
                        .await?
                }
            }
        } else {
            client
                .start_session_with_snapshot_for_session(
                    &cwd,
                    &self.mcp_url,
                    &self.mcp_token,
                    pulse_sid,
                )
                .await?
        };

        if !used_load && has_timeline {
            session
                .needs_context_bootstrap
                .store(true, Ordering::SeqCst);
        } else if used_load {
            session
                .needs_context_bootstrap
                .store(false, Ordering::SeqCst);
        }
        if !used_load || !has_timeline || session.session_id == ACP_DRAWER_SESSION_ID {
            session.needs_prompt_context.store(true, Ordering::SeqCst);
        } else {
            session.needs_prompt_context.store(false, Ordering::SeqCst);
        }

        // Apply previously persisted/chosen model preference if the agent supports it.
        let desired_model = session.model_id.lock().ok().and_then(|g| g.clone());
        let mut final_model = snap.current_model_id.clone();
        let mut final_switch_supported =
            if snap.available_models.is_empty() && snap.model_config_id.is_none() {
                session.model_switch_supported.lock().ok().and_then(|g| *g)
            } else {
                Some(snap.available_models.len() > 1 || snap.model_config_id.is_some())
            };

        if let Some(pref_model) = desired_model {
            let differs = final_model.as_deref() != Some(pref_model.as_str());
            let in_list = snap.available_models.is_empty()
                || snap
                    .available_models
                    .iter()
                    .any(|m| m.model_id == pref_model);
            if differs && in_list {
                match client.set_model(&pref_model).await {
                    Ok(res) if res.supported => {
                        final_model = res.current_model_id.or(Some(pref_model));
                    }
                    Ok(res) => {
                        final_switch_supported = Some(false);
                        if res.current_model_id.is_some() {
                            final_model = res.current_model_id;
                        }
                    }
                    Err(err) => {
                        debug!(
                            session_id = %session.session_id,
                            model_id = %pref_model,
                            error = %err,
                            "initial model preference could not be applied"
                        );
                    }
                }
            } else if final_model.is_none() {
                final_model = Some(pref_model);
            }
        }

        // Apply previously persisted/chosen thought level preference if the agent advertises it.
        let caps_after_model = client.capabilities_snapshot();
        let desired_thought_level = session.thought_level.lock().ok().and_then(|g| g.clone());
        let mut final_thought_level = caps_after_model.current_thought_level.clone();
        let mut final_thought_levels = caps_after_model.available_thought_levels.clone();
        let mut final_thought_supported = !final_thought_levels.is_empty()
            && (caps_after_model.thought_level_config_id.is_some()
                || final_thought_levels.len() > 1);

        if let Some(pref_level) = desired_thought_level {
            let can_apply = caps_after_model.thought_level_config_id.is_some()
                || !final_thought_levels.is_empty();
            let differs = final_thought_level.as_deref() != Some(pref_level.as_str());
            let in_list = final_thought_levels.is_empty()
                || final_thought_levels.iter().any(|o| o.value == pref_level);
            if can_apply && differs && in_list {
                match client.set_thought_level(&pref_level).await {
                    Ok(res) if res.supported => {
                        let refreshed = client.capabilities_snapshot();
                        final_thought_level = res.current_thought_level.or(Some(pref_level));
                        if !refreshed.available_thought_levels.is_empty() {
                            final_thought_levels = refreshed.available_thought_levels;
                        }
                        final_thought_supported = !final_thought_levels.is_empty()
                            && (refreshed.thought_level_config_id.is_some()
                                || final_thought_levels.len() > 1);
                    }
                    Ok(res) => {
                        final_thought_supported = false;
                        if res.current_thought_level.is_some() {
                            final_thought_level = res.current_thought_level;
                        }
                    }
                    Err(err) => {
                        debug!(
                            session_id = %session.session_id,
                            thought_level = %pref_level,
                            error = %err,
                            "initial thought level preference could not be applied"
                        );
                    }
                }
            }
        }

        // Apply permission mode to engine if not default Ask or agent supports modes.
        let mut active_mode_id = snap.current_mode_id.clone();
        if perm_mode != AcpPermissionMode::Ask
            || !snap.available_modes.is_empty()
            || snap.mode_config_id.is_some()
        {
            if let Ok(Some(applied_mode)) = client.set_permission_mode(perm_mode).await {
                active_mode_id = Some(applied_mode);
            }
        }

        let prompt_caps = client.prompt_capabilities();
        let now = EventBus::now_ms();
        if let Ok(mut g) = session.prompt_capabilities.lock() {
            *g = Some(prompt_caps.clone());
        }
        if let Ok(mut g) = session.remote_session_id.lock() {
            *g = Some(snap.remote_session_id.clone());
        }
        if final_model.is_some() {
            if let Ok(mut g) = session.model_id.lock() {
                *g = final_model.clone();
            }
        }
        let latest_models = if !caps_after_model.available_models.is_empty() {
            caps_after_model.available_models.clone()
        } else {
            snap.available_models.clone()
        };
        if !latest_models.is_empty() {
            if let Ok(mut g) = session.available_models.lock() {
                *g = latest_models;
            }
        }
        if let Ok(mut g) = session.model_switch_supported.lock() {
            *g = final_switch_supported;
        }
        if let Ok(mut g) = session.thought_level.lock() {
            *g = final_thought_level.clone();
        }
        if let Ok(mut g) = session.available_thought_levels.lock() {
            *g = final_thought_levels.clone();
        }
        if let Ok(mut g) = session.thought_level_switch_supported.lock() {
            *g = Some(final_thought_supported);
        }
        let persisted_models = session
            .available_models
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let _ = self.store.update_acp_session_remote_id(
            &session.session_id,
            Some(&snap.remote_session_id),
            now,
        );
        let _ = self.store.update_acp_session_model(
            &session.session_id,
            final_model.as_deref(),
            &persisted_models,
            final_switch_supported.unwrap_or(true),
            now,
        );
        let _ = self.store.update_acp_session_thought_level(
            &session.session_id,
            final_thought_level.as_deref(),
            &final_thought_levels,
            final_thought_supported,
            now,
        );
        let _ = self.store.update_acp_session_prompt_capabilities(
            &session.session_id,
            Some(&prompt_caps),
            now,
        );
        self.emit_event(
            &session.session_id,
            &engine,
            AcpEvent::SessionMetaUpdated {
                remote_session_id: Some(snap.remote_session_id.clone()),
                model_id: final_model.clone(),
                available_models: persisted_models,
                model_switch_supported: final_switch_supported,
                thought_level: final_thought_level,
                available_thought_levels: Some(final_thought_levels),
                thought_level_switch_supported: Some(final_thought_supported),
                permission_mode: Some(perm_mode),
                mode_id: active_mode_id,
                prompt_capabilities: Some(prompt_caps),
                auto_deliver_artifacts: Some(session.current_auto_deliver_artifacts()),
                observer_paused: Some(session.current_observer_paused()),
            },
        );

        let started_ts = EventBus::now_ms();
        if self
            .acp_state
            .get_live_session(&session.session_id)
            .is_none()
        {
            let meta = self.build_live_meta(session, true, None);
            self.acp_state.register_session(meta);
        } else {
            self.acp_state
                .set_connected(&session.session_id, true, started_ts);
        }
        let client_model = client.model();
        self.acp_state.update_remote_meta(
            &session.session_id,
            client.remote_session_id().as_deref(),
            final_model.as_deref().or(client_model.as_deref()),
            started_ts,
        );
        self.acp_state
            .set_permission_mode(&session.session_id, perm_mode, started_ts);

        let initial_protocol_title = client.capabilities_snapshot().title.or(snap.title.clone());
        if let Some(ref proto_title) = initial_protocol_title {
            if let Some(applied_title) = Self::apply_protocol_title_update(
                &self.acp_state,
                &self.bus,
                session,
                proto_title,
                started_ts,
            ) {
                self.emit_event(
                    &session.session_id,
                    &engine,
                    AcpEvent::TitleUpdated {
                        title: applied_title,
                    },
                );
            }
        }

        let client_arc = Arc::new(client);
        session.clear_pending_forwarder_epochs();
        let mut rx = client_arc.subscribe();
        let fwd_pool = self.clone();
        let fwd_session = session.clone();
        let fwd_client = client_arc.clone();
        let fwd_store = self.store.clone();
        let fwd_acp_state = self.acp_state.clone();
        let fwd_bus = self.bus.clone();
        let pool_events_tx = self.events_tx.clone();
        let seq_counter = self.event_seq.clone();
        let fwd_settled_notify = self.session_settled_notify.clone();
        let fwd_delay_ms = self.forwarder_turn_finished_delay_ms.clone();
        let fwd_suppress_turn_finished = self.suppress_forwarder_turn_finished.clone();

        let forwarder = tokio::spawn(async move {
            let mut saw_broadcast_lag = false;
            loop {
                let evt = match rx.recv().await {
                    Ok(evt) => evt,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        saw_broadcast_lag = true;
                        warn!(
                            session_id = %fwd_session.session_id,
                            skipped,
                            "ACP event forwarder lagged behind broadcast stream"
                        );
                        continue;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                if fwd_session.destroyed.load(Ordering::SeqCst) {
                    break;
                }
                if matches!(&evt, AcpEvent::TurnFinished { .. })
                    && fwd_suppress_turn_finished.load(Ordering::SeqCst)
                {
                    continue;
                }
                let seq = seq_counter.fetch_add(1, Ordering::Relaxed);
                let (cur_engine, _, _) = fwd_session.snapshot_meta();
                let now_ms = EventBus::now_ms();

                match &evt {
                    AcpEvent::TextChunk { text } => {
                        if let Ok(mut buf) = fwd_session.turn_text.lock() {
                            buf.push_str(text);
                        }
                        fwd_acp_state.append_text_chunk(&fwd_session.session_id, text, now_ms);
                    }
                    AcpEvent::ThoughtChunk { text } => {
                        fwd_acp_state.append_thought_chunk(&fwd_session.session_id, text, now_ms);
                    }
                    AcpEvent::ToolCall {
                        tool_call_id,
                        title,
                        status,
                        tool_kind,
                        detail,
                        raw_input,
                        raw_output,
                        locations,
                    } => {
                        let title_explicit =
                            title != "tool" && tool_call_id.as_deref() != Some(title.as_str());
                        fwd_acp_state.record_tool_call(
                            &fwd_session.session_id,
                            AcpToolCallDelta {
                                tool_call_id: tool_call_id.clone(),
                                title: title.clone(),
                                title_explicit,
                                status: status.clone(),
                                tool_kind: tool_kind.clone(),
                                detail: detail.clone(),
                                raw_input: raw_input.clone(),
                                raw_output: raw_output.clone(),
                                locations: locations.clone(),
                            },
                            now_ms,
                        );
                    }
                    AcpEvent::PermissionRequest {
                        request_id,
                        tool_call_id,
                        title,
                        tool_kind,
                        raw_input,
                        options,
                    } => {
                        fwd_acp_state.record_permission_request(
                            &fwd_session.session_id,
                            AcpPermissionDelta {
                                request_id: request_id.clone(),
                                tool_call_id: tool_call_id.clone(),
                                title: title.clone(),
                                tool_kind: tool_kind.clone(),
                                raw_input: raw_input.clone(),
                                options: options.clone(),
                            },
                            now_ms,
                        );
                        Self::sync_status(
                            &fwd_store,
                            &fwd_acp_state,
                            &fwd_bus,
                            &pool_events_tx,
                            &seq_counter,
                            &fwd_session,
                            AcpSessionStatus::Waiting,
                            None,
                            true,
                        );
                        fwd_pool.notify_observer_event(
                            &fwd_session.session_id,
                            &AcpEvent::StatusChanged {
                                status: AcpSessionStatus::Waiting,
                                message: None,
                            },
                        );
                        fwd_settled_notify.notify_waiters();
                        if let Ok(settings) = fwd_bus.notifications().get_settings() {
                            if settings.away_approval_timeout_enabled {
                                let threshold_sec =
                                    settings.away_approval_timeout_threshold_sec.max(1);
                                if let Some(cancel_rx) =
                                    fwd_session.register_permission_alert(request_id.clone())
                                {
                                    let req_id_copy = request_id.clone();
                                    let tool_kind_copy = tool_kind.clone();
                                    let alert_session = fwd_session.clone();
                                    let alert_bus = fwd_bus.clone();
                                    tokio::spawn(async move {
                                        tokio::select! {
                                            _ = cancel_rx => {}
                                            _ = tokio::time::sleep(Duration::from_secs(threshold_sec)) => {
                                                let still_pending = alert_session
                                                    .take_permission_alert(&req_id_copy)
                                                    .is_some();
                                                let still_enabled = alert_bus
                                                    .notifications()
                                                    .get_settings()
                                                    .map(|s| s.away_approval_timeout_enabled)
                                                    .unwrap_or(true);
                                                if still_pending
                                                    && still_enabled
                                                    && !alert_session.destroyed.load(Ordering::SeqCst)
                                                {
                                                    let (eng, title, cwd) =
                                                        alert_session.snapshot_meta();
                                                    let clean_title: String =
                                                        if title.trim().is_empty() {
                                                            derive_default_acp_title(&eng, &cwd)
                                                        } else {
                                                            title.trim().chars().take(48).collect()
                                                        };
                                                    alert_bus.publish(
                                                        hub_contracts::webhooks::AWAY_APPROVAL_TIMEOUT_TOPIC,
                                                        serde_json::json!({
                                                            "eventType": "approval_timeout",
                                                            "kind": "acp_permission",
                                                            "requestId": req_id_copy,
                                                            "sessionId": alert_session.session_id,
                                                            "title": clean_title,
                                                            "toolKind": tool_kind_copy,
                                                            "waitSec": threshold_sec,
                                                            "timedOutAt": EventBus::now_ms(),
                                                        }),
                                                        format!("acp:{}", alert_session.session_id),
                                                    );
                                                }
                                            }
                                        }
                                    });
                                }
                            }
                        }
                    }
                    AcpEvent::PermissionResolved {
                        request_id,
                        decision,
                        ..
                    } => {
                        fwd_session.cancel_permission_alert(request_id);
                        fwd_acp_state.record_permission_resolved(
                            &fwd_session.session_id,
                            request_id,
                            *decision,
                            now_ms,
                        );
                        if !fwd_client.has_pending_permissions().await
                            && fwd_session.current_status() == AcpSessionStatus::Waiting
                        {
                            Self::sync_status(
                                &fwd_store,
                                &fwd_acp_state,
                                &fwd_bus,
                                &pool_events_tx,
                                &seq_counter,
                                &fwd_session,
                                AcpSessionStatus::Running,
                                None,
                                true,
                            );
                        }
                    }
                    AcpEvent::ModelUpdated { model } => {
                        fwd_acp_state.update_remote_meta(
                            &fwd_session.session_id,
                            None,
                            Some(model),
                            now_ms,
                        );
                    }
                    AcpEvent::TitleUpdated { title } => {
                        let Some(applied_title) = Self::apply_protocol_title_update(
                            &fwd_acp_state,
                            &fwd_bus,
                            &fwd_session,
                            title,
                            now_ms,
                        ) else {
                            continue;
                        };
                        fwd_session.last_recorded_seq.store(seq, Ordering::SeqCst);
                        let _ = pool_events_tx.send(AcpSessionEvent {
                            session_id: fwd_session.session_id.clone(),
                            engine: cur_engine,
                            seq,
                            ts: now_ms,
                            event: AcpEvent::TitleUpdated {
                                title: applied_title,
                            },
                        });
                        continue;
                    }
                    AcpEvent::SessionMetaUpdated {
                        remote_session_id,
                        model_id,
                        available_models,
                        model_switch_supported,
                        thought_level,
                        available_thought_levels,
                        thought_level_switch_supported,
                        permission_mode,
                        prompt_capabilities,
                        auto_deliver_artifacts,
                        observer_paused,
                        ..
                    } => {
                        if let Some(flag) = auto_deliver_artifacts {
                            fwd_session.set_auto_deliver_artifacts(*flag);
                            fwd_acp_state.set_auto_deliver_artifacts(
                                &fwd_session.session_id,
                                *flag,
                                now_ms,
                            );
                        }
                        if let Some(flag) = observer_paused {
                            fwd_session.set_observer_paused(*flag);
                            fwd_acp_state.set_observer_paused(
                                &fwd_session.session_id,
                                *flag,
                                now_ms,
                            );
                        }
                        if let Some(pc) = prompt_capabilities {
                            if let Ok(mut g) = fwd_session.prompt_capabilities.lock() {
                                *g = Some(pc.clone());
                            }
                            let _ = fwd_store.update_acp_session_prompt_capabilities(
                                &fwd_session.session_id,
                                Some(pc),
                                now_ms,
                            );
                        }
                        if let Some(rid) = remote_session_id {
                            if let Ok(mut g) = fwd_session.remote_session_id.lock() {
                                *g = Some(rid.clone());
                            }
                            let _ = fwd_store.update_acp_session_remote_id(
                                &fwd_session.session_id,
                                Some(rid),
                                now_ms,
                            );
                        }
                        if model_id.is_some()
                            || !available_models.is_empty()
                            || model_switch_supported.is_some()
                        {
                            if let Some(mid) = model_id {
                                if let Ok(mut g) = fwd_session.model_id.lock() {
                                    *g = Some(mid.clone());
                                }
                            }
                            if !available_models.is_empty() {
                                if let Ok(mut g) = fwd_session.available_models.lock() {
                                    *g = available_models.clone();
                                }
                            }
                            if let Some(sup) = model_switch_supported {
                                if let Ok(mut g) = fwd_session.model_switch_supported.lock() {
                                    *g = Some(*sup);
                                }
                            }
                            let cur_avail = fwd_session
                                .available_models
                                .lock()
                                .map(|g| g.clone())
                                .unwrap_or_default();
                            let cur_mid = fwd_session.model_id.lock().ok().and_then(|g| g.clone());
                            let cur_sup = fwd_session
                                .model_switch_supported
                                .lock()
                                .ok()
                                .and_then(|g| *g);
                            let _ = fwd_store.update_acp_session_model(
                                &fwd_session.session_id,
                                cur_mid.as_deref(),
                                &cur_avail,
                                cur_sup.unwrap_or(true),
                                now_ms,
                            );
                        }
                        if thought_level.is_some()
                            || available_thought_levels.is_some()
                            || thought_level_switch_supported.is_some()
                        {
                            if let Some(avail_tl) = available_thought_levels {
                                if let Ok(mut g) = fwd_session.available_thought_levels.lock() {
                                    *g = avail_tl.clone();
                                }
                                if avail_tl.is_empty() && thought_level.is_none() {
                                    if let Ok(mut g) = fwd_session.thought_level.lock() {
                                        *g = None;
                                    }
                                }
                            }
                            if let Some(tl) = thought_level {
                                if let Ok(mut g) = fwd_session.thought_level.lock() {
                                    *g = Some(tl.clone());
                                }
                            }
                            if let Some(sup) = thought_level_switch_supported {
                                if let Ok(mut g) = fwd_session.thought_level_switch_supported.lock()
                                {
                                    *g = Some(*sup);
                                }
                            }
                            let (cur_tl, cur_tl_avail, cur_tl_sup) =
                                fwd_session.current_thought_level_state();
                            let _ = fwd_store.update_acp_session_thought_level(
                                &fwd_session.session_id,
                                cur_tl.as_deref(),
                                &cur_tl_avail,
                                cur_tl_sup.unwrap_or(false),
                                now_ms,
                            );
                        }
                        fwd_acp_state.update_remote_meta(
                            &fwd_session.session_id,
                            remote_session_id.as_deref(),
                            model_id.as_deref(),
                            now_ms,
                        );
                        if let Some(pm) = permission_mode {
                            if let Ok(mut g) = fwd_session.permission_mode.lock() {
                                *g = *pm;
                            }
                            fwd_acp_state.set_permission_mode(&fwd_session.session_id, *pm, now_ms);
                        }
                    }
                    AcpEvent::Error { message } => {
                        fwd_acp_state.record_error(
                            &fwd_session.session_id,
                            message,
                            message,
                            now_ms,
                        );
                    }
                    AcpEvent::TurnFinished { .. } => {
                        fwd_acp_state.flush_session(&fwd_session.session_id);
                    }
                    AcpEvent::PermissionApproved { .. }
                    | AcpEvent::StatusChanged { .. }
                    | AcpEvent::UserPrompt { .. }
                    | AcpEvent::QueueUpdated { .. }
                    | AcpEvent::ObserverStatusChanged { .. } => {}
                }

                fwd_session.apply_timeline_event(&evt, seq, now_ms);
                let should_flush_timeline = matches!(
                    &evt,
                    AcpEvent::TurnFinished { .. }
                        | AcpEvent::PermissionRequest { .. }
                        | AcpEvent::PermissionResolved { .. }
                        | AcpEvent::Error { .. }
                );

                let is_turn_finished = matches!(&evt, AcpEvent::TurnFinished { .. });
                let stop_reason_copy = match &evt {
                    AcpEvent::TurnFinished { stop_reason } => Some(stop_reason.clone()),
                    _ => None,
                };

                fwd_session.last_recorded_seq.store(seq, Ordering::SeqCst);
                fwd_pool.notify_observer_event(&fwd_session.session_id, &evt);
                let _ = pool_events_tx.send(AcpSessionEvent {
                    session_id: fwd_session.session_id.clone(),
                    engine: cur_engine,
                    seq,
                    ts: now_ms,
                    event: evt,
                });

                if is_turn_finished {
                    let delay_ms = fwd_delay_ms.load(Ordering::SeqCst);
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                        if fwd_session.destroyed.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                    let has_pending_perm = fwd_client.has_pending_permissions().await;
                    let mut settled_status = None;
                    let settled = fwd_session.settle_turn_from_forwarder(saw_broadcast_lag, || {
                        let was_cancelled = fwd_session.turn_cancelled.load(Ordering::SeqCst);
                        let turn_text = fwd_session
                            .turn_text
                            .lock()
                            .map(|mut g| std::mem::take(&mut *g))
                            .unwrap_or_default();
                        let next_status = if was_cancelled {
                            AcpSessionStatus::Idle
                        } else if has_pending_perm {
                            AcpSessionStatus::Waiting
                        } else {
                            infer_turn_finished_status(
                                stop_reason_copy.as_deref().unwrap_or("end_turn"),
                                &turn_text,
                            )
                        };
                        Self::sync_status(
                            &fwd_store,
                            &fwd_acp_state,
                            &fwd_bus,
                            &pool_events_tx,
                            &seq_counter,
                            &fwd_session,
                            next_status,
                            None,
                            true,
                        );
                        fwd_pool.notify_observer_event(
                            &fwd_session.session_id,
                            &AcpEvent::StatusChanged {
                                status: next_status,
                                message: None,
                            },
                        );
                        if !was_cancelled && next_status != AcpSessionStatus::Error {
                            let _ = fwd_store
                                .reset_acp_session_auto_resume_attempts(&fwd_session.session_id);
                        }
                        settled_status = Some(next_status);
                    });
                    if settled {
                        saw_broadcast_lag = false;
                        fwd_settled_notify.notify_waiters();
                        if settled_status == Some(AcpSessionStatus::Done) && !has_pending_perm {
                            fwd_pool
                                .drain_queued_prompt_if_settled_done(&fwd_session)
                                .await;
                        }
                    }
                }

                if should_flush_timeline {
                    fwd_acp_state.flush_session(&fwd_session.session_id);
                }
            }
            let disconnect_ts = EventBus::now_ms();
            fwd_session.cancel_all_permission_alerts();
            fwd_acp_state.set_connected(&fwd_session.session_id, false, disconnect_ts);
            fwd_acp_state.flush_session(&fwd_session.session_id);

            {
                let mut guard = fwd_session.client.lock().await;
                if guard
                    .as_ref()
                    .is_some_and(|h| Arc::ptr_eq(&h.client, &fwd_client))
                {
                    *guard = None;
                }
            }

            if !fwd_session.destroyed.load(Ordering::SeqCst) && !fwd_client.is_detached() {
                let cur_status = fwd_session.current_status();
                if !matches!(
                    cur_status,
                    AcpSessionStatus::Running | AcpSessionStatus::Waiting
                ) {
                    Self::sync_status(
                        &fwd_store,
                        &fwd_acp_state,
                        &fwd_bus,
                        &pool_events_tx,
                        &seq_counter,
                        &fwd_session,
                        AcpSessionStatus::Idle,
                        Some("Shared ACP engine process exited unexpectedly".into()),
                        true,
                    );
                    fwd_pool.notify_observer_event(
                        &fwd_session.session_id,
                        &AcpEvent::StatusChanged {
                            status: AcpSessionStatus::Idle,
                            message: None,
                        },
                    );
                }
                fwd_session.turn_settled_notify.notify_waiters();
                fwd_settled_notify.notify_waiters();
            }
        });

        *client_guard = Some(ActiveClientHandle {
            client: client_arc.clone(),
            forwarder,
        });

        Ok(client_arc)
    }

    pub async fn connect_session(
        &self,
        spec: AcpSessionSpec,
    ) -> Result<AcpSessionStatusInfo, AcpError> {
        self.connect_session_in_canvas(spec, None).await
    }

    pub async fn connect_session_in_canvas(
        &self,
        spec: AcpSessionSpec,
        canvas_id: Option<&str>,
    ) -> Result<AcpSessionStatusInfo, AcpError> {
        let desired_mode =
            if !spec.interactive_permissions && spec.permission_mode == AcpPermissionMode::Ask {
                AcpPermissionMode::AutoSession
            } else {
                spec.permission_mode
            };
        let info = self.register_session_in_canvas(spec, canvas_id).await;
        let session = self.get_or_load_session(&info.session_id).await?;
        if let Ok(mut g) = session.permission_mode.lock() {
            *g = desired_mode;
        }
        if let Ok(mut g) = session.interactive_permissions.lock() {
            *g = desired_mode.is_interactive();
        }
        self.acp_state
            .set_permission_mode(&info.session_id, desired_mode, EventBus::now_ms());
        let _ = self.ensure_started(&session).await?;
        Self::sync_status(
            &self.store,
            &self.acp_state,
            &self.bus,
            &self.events_tx,
            &self.event_seq,
            &session,
            AcpSessionStatus::Idle,
            None,
            true,
        );
        Ok(session.to_status_info(true, &self.mcp_url))
    }

    pub async fn active_running_session_count(&self) -> usize {
        let mut running_ids = HashSet::new();
        {
            let guard = self.sessions.lock().await;
            for (sid, sess) in guard.iter() {
                if sid == ACP_DRAWER_SESSION_ID
                    || hub_contracts::acp::is_acp_observer_session_id(sid)
                    || sess.destroyed.load(Ordering::SeqCst)
                {
                    continue;
                }
                if sess.current_status() == AcpSessionStatus::Running {
                    running_ids.insert(sid.clone());
                }
            }
        }
        if let Ok(records) = self.store.list_acp_sessions_with_timeline_limit(None, 0) {
            let live_guard = self.sessions.lock().await;
            for rec in records {
                if rec.session_id == ACP_DRAWER_SESSION_ID
                    || hub_contracts::acp::is_acp_observer_session_id(&rec.session_id)
                    || live_guard.contains_key(&rec.session_id)
                {
                    continue;
                }
                if rec.status == AcpSessionStatus::Running {
                    running_ids.insert(rec.session_id);
                }
            }
        }
        running_ids.len()
    }

    /// Spawn a new ACP session card on `params.canvas_id`, placing it cleanly via outer
    /// `RenderedBox` geometry and enforcing `DesktopSettings.max_concurrent_acp_sessions`.
    pub async fn spawn_session_card(
        &self,
        params: AcpSpawnParams,
    ) -> Result<AcpSpawnOutcome, AcpError> {
        let _gate = self.spawn_gate.lock().await;

        let settings = self.store.load_desktop_settings().unwrap_or_default();
        let limit = settings.max_concurrent_acp_sessions.max(1) as usize;
        let running = self.active_running_session_count().await;
        if running >= limit {
            return Err(AcpError::ConcurrencyLimitReached { running, limit });
        }

        let store = &self.store;
        let parent_anchor = params
            .parent_session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != ACP_DRAWER_SESSION_ID)
            .map(|pid| CardParentAnchor::Session {
                session_id: pid.to_string(),
            });
        let placement = CanvasService::new(
            store.clone(),
            self.bus.clone(),
            AppPaths::from_data_dir(std::env::temp_dir()),
        )
        .place_card(
            &params.canvas_id,
            CardPlacementRequest {
                kind: CardPlacementKind::AcpSession,
                size: (DEFAULT_ACP_CARD_WIDTH, DEFAULT_ACP_CARD_HEIGHT),
                parent_anchor,
                pinned: false,
                extra_chrome_height: None,
                exclude_widget_id: None,
                ..Default::default()
            },
        )
        .map_err(|e| AcpError::Rpc(e.to_string()))?;
        let (x, y) = (placement.x, placement.y);
        let z_index = placement.z_index;

        let initial_prompt = params
            .initial_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let system_prompt = params
            .system_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let model = params
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let thought_level = params
            .thought_level
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let initial_status = if initial_prompt.is_some() {
            AcpSessionStatus::Running
        } else {
            AcpSessionStatus::Idle
        };

        let session_id = format!("acp-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = EventBus::now_ms();
        let perm_mode = params.permission_mode.unwrap_or_else(|| {
            settings
                .default_acp_permission_mode
                .to_acp_permission_mode()
        });
        let auto_deliver_artifacts = params
            .auto_deliver_artifacts
            .unwrap_or(settings.auto_deliver_canvas_artifacts);
        let record = hub_contracts::acp::AcpSessionCardRecord {
            session_id: session_id.clone(),
            canvas_id: params.canvas_id.clone(),
            title: params.title.clone(),
            engine: params.engine.clone(),
            command: None,
            args: Vec::new(),
            cwd: params.cwd.clone(),
            remote_session_id: None,
            model: model.clone(),
            system_prompt: system_prompt.clone(),
            parent_session_id: params.parent_session_id.clone(),
            archived: false,
            x,
            y,
            w: DEFAULT_ACP_CARD_WIDTH,
            h: DEFAULT_ACP_CARD_HEIGHT,
            visible: true,
            z_index,
            pinned: false,
            status: initial_status,
            last_error: None,
            model_id: model.clone(),
            available_models: Vec::new(),
            model_switch_supported: true,
            thought_level: thought_level.clone(),
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: false,
            permission_mode: perm_mode,
            auto_deliver_artifacts,
            observer_paused: false,
            prompt_capabilities: None,
            timeline: Vec::new(),
            total_timeline_count: Some(0),
            has_more_history: Some(false),
            oldest_timeline_seq: None,
            archived_at: None,
            created_at: now,
            updated_at: now,
        };
        record
            .validate()
            .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
        store
            .upsert_acp_session(&record)
            .map_err(|e| AcpError::Rpc(e.to_string()))?;

        let interactive = perm_mode.is_interactive();
        let session = Arc::new(ManagedAcpSession::new(AcpSessionSpec {
            session_id: session_id.clone(),
            canvas_id: params.canvas_id.clone(),
            engine: params.engine.clone(),
            title: params.title.clone(),
            command: None,
            args: Vec::new(),
            cwd: params.cwd.clone(),
            system_prompt,
            interactive_permissions: interactive,
            permission_mode: perm_mode,
            auto_deliver_artifacts,
            observer_paused: false,
            model_id: model,
            available_models: Vec::new(),
            model_switch_supported: None,
            thought_level,
            available_thought_levels: Vec::new(),
            thought_level_switch_supported: None,
            remote_session_id: None,
            prompt_capabilities: None,
            timeline: Vec::new(),
            parent_session_id: params.parent_session_id.clone(),
        }));
        session.set_status_state(initial_status, None);

        let live_meta = self.build_live_meta(&session, false, Some(&params.canvas_id));
        self.acp_state.register_session(live_meta);

        if let Some(ref prompt_text) = initial_prompt {
            let mut ts = session.turn_state.lock().await;
            session.begin_turn_locked(&mut ts);
            drop(ts);
            let _ = self
                .store
                .reset_acp_session_auto_resume_attempts(&session_id);
            let source = AcpDispatchSource {
                kind: "acp_spawn".to_string(),
                session_id: params.parent_session_id.clone(),
                label: params.parent_label.clone(),
            };
            let prompt_id = format!("prompt-{}", &Uuid::new_v4().simple().to_string()[..12]);
            self.emit_user_prompt_recorded(
                &session,
                &params.engine,
                prompt_id,
                prompt_text.clone(),
                Some(source),
                Vec::new(),
            );
            let fallback_title = derive_default_acp_title(&params.engine, &params.cwd);
            let cwd_name = extract_cwd_basename(&params.cwd);
            self.bus.publish_acp_session_status(
                &session_id,
                &params.engine,
                &params.cwd,
                &cwd_name,
                &params.title,
                &fallback_title,
                AcpSessionStatus::Running,
                None,
            );
            self.emit_event(
                &session_id,
                &params.engine,
                AcpEvent::StatusChanged {
                    status: AcpSessionStatus::Running,
                    message: None,
                },
            );
            self.notify_observer_turn_started(&session_id);
        }

        self.sessions
            .lock()
            .await
            .insert(session_id.clone(), session.clone());

        self.bus.publish_hub(
            HubEvent::AcpUpdated(HubAcpUpdatedPayload {
                action: Some("spawned".to_string()),
                session_id: Some(session_id.clone()),
                canvas_id: Some(params.canvas_id.clone()),
                parent_session_id: params.parent_session_id.clone(),
                ..Default::default()
            }),
            "mcp:acp_spawn",
        );
        if let Some(ref parent_id) = params.parent_session_id {
            self.publish_dispatch_bus_event(
                &params.canvas_id,
                &session_id,
                "acp_spawn",
                Some(parent_id),
            );
        }

        let rendered_box = compute_acp_card_rendered_box(&record);

        if let Some(prompt_text) = initial_prompt {
            let pool = self.clone();
            tokio::spawn(async move {
                pool.run_turn_loop(session, prompt_text, Vec::new()).await;
            });
        }

        Ok(AcpSpawnOutcome {
            session_id: record.session_id,
            canvas_id: record.canvas_id,
            status: initial_status,
            layout: AcpSpawnLayout {
                canvas_id: params.canvas_id,
                x: record.x,
                y: record.y,
                w: record.w,
                h: record.h,
                visible: record.visible,
                z_index: record.z_index,
                rendered_box,
            },
        })
    }

    /// Ensure the built-in sidebar drawer ACP session (`acp-drawer`) exists in SQLite,
    /// `AcpLiveStore`, and `AcpSessionPool` without eagerly spawning an agent subprocess.
    /// Existing persisted configuration/timeline are preserved while `canvas_id` stays
    /// synced to the active canvas.
    pub async fn ensure_drawer_session(
        &self,
        params: AcpDrawerEnsureParams,
    ) -> Result<AcpSessionCardRecord, AcpError> {
        let store = &self.store;
        let settings = store.load_desktop_settings().unwrap_or_default();
        let now = EventBus::now_ms();

        let requested_canvas = params
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                let active = settings.active_canvas_id.trim();
                (!active.is_empty()).then(|| active.to_string())
            })
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());

        self.acp_state.flush_session(ACP_DRAWER_SESSION_ID);
        let mut record = match store
            .get_acp_session(ACP_DRAWER_SESSION_ID)
            .map_err(|e| AcpError::Rpc(e.to_string()))?
        {
            Some(mut existing) => {
                let mut changed = false;
                if existing.canvas_id != requested_canvas {
                    existing.canvas_id = requested_canvas.clone();
                    changed = true;
                }
                if existing.visible {
                    existing.visible = false;
                    changed = true;
                }
                if existing.archived {
                    existing.archived = false;
                    existing.archived_at = None;
                    changed = true;
                }
                if changed {
                    existing.updated_at = now;
                    store
                        .upsert_acp_session(&existing)
                        .map_err(|e| AcpError::Rpc(e.to_string()))?;
                }
                existing
            }
            None => {
                let engine = params
                    .engine
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|e| normalize_engine_id(e).unwrap_or(e).to_string())
                    .unwrap_or_else(|| "claude".to_string());
                let raw_cwd = params
                    .cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .or_else(|| {
                        settings
                            .default_cwd
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                    })
                    .unwrap_or_else(|| ".".to_string());
                let title = params
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| derive_default_acp_title(&engine, &raw_cwd));
                let perm = params.permission_mode.unwrap_or_else(|| {
                    settings
                        .default_acp_permission_mode
                        .to_acp_permission_mode()
                });
                let auto_deliver_artifacts = params
                    .auto_deliver_artifacts
                    .unwrap_or(settings.auto_deliver_canvas_artifacts);
                let model_id = params
                    .model_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let system_prompt = params
                    .system_prompt
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let fresh = AcpSessionCardRecord {
                    session_id: ACP_DRAWER_SESSION_ID.to_string(),
                    canvas_id: requested_canvas.clone(),
                    title,
                    engine,
                    model: model_id.clone(),
                    model_id,
                    available_models: Vec::new(),
                    model_switch_supported: true,
                    thought_level: None,
                    available_thought_levels: Vec::new(),
                    thought_level_switch_supported: false,
                    command: None,
                    args: Vec::new(),
                    cwd: raw_cwd,
                    system_prompt,
                    permission_mode: perm,
                    auto_deliver_artifacts,
                    observer_paused: false,
                    prompt_capabilities: None,
                    remote_session_id: None,
                    status: AcpSessionStatus::Idle,
                    last_error: None,
                    timeline: Vec::new(),
                    total_timeline_count: Some(0),
                    has_more_history: Some(false),
                    oldest_timeline_seq: None,
                    parent_session_id: None,
                    x: 0.0,
                    y: 0.0,
                    w: DEFAULT_ACP_CARD_WIDTH,
                    h: DEFAULT_ACP_CARD_HEIGHT,
                    visible: false,
                    pinned: false,
                    archived: false,
                    archived_at: None,
                    z_index: 0,
                    created_at: now,
                    updated_at: now,
                };
                fresh
                    .validate()
                    .map_err(|e| AcpError::InvalidParams(e.to_string()))?;
                store
                    .upsert_acp_session(&fresh)
                    .map_err(|e| AcpError::Rpc(e.to_string()))?;
                fresh
            }
        };

        let mut sessions_guard = self.sessions.lock().await;
        let session = match sessions_guard.get(ACP_DRAWER_SESSION_ID).cloned() {
            Some(existing_sess) => {
                if let Ok(mut g) = existing_sess.canvas_id.lock() {
                    *g = record.canvas_id.clone();
                }
                existing_sess
            }
            None => {
                let created = Arc::new(ManagedAcpSession::from_record(record.clone()));
                sessions_guard.insert(ACP_DRAWER_SESSION_ID.to_string(), created.clone());
                created
            }
        };
        drop(sessions_guard);

        let connected = session.is_connected().await;
        let meta = self.build_live_meta(&session, connected, Some(&record.canvas_id));
        self.acp_state.register_session(meta);

        if let Ok(page) = self.acp_state.get_timeline_page(
            ACP_DRAWER_SESSION_ID,
            None,
            DEFAULT_ACP_TIMELINE_WINDOW_LIMIT,
        ) {
            record.total_timeline_count = Some(page.total_count);
            record.has_more_history = Some(page.has_more);
            record.oldest_timeline_seq = page.oldest_seq;
            record.timeline = page
                .entries
                .into_iter()
                .map(AcpTimelineEntry::into_timeline_item)
                .collect();
        }
        record.status = session.current_status();
        record.last_error = session.current_error();
        if let Some(live_remote) = session.current_remote_session_id() {
            record.remote_session_id = Some(live_remote);
        }
        if let Some(live_prompt_caps) = session.current_prompt_capabilities() {
            record.prompt_capabilities = Some(live_prompt_caps);
        }
        Ok(record)
    }
}
