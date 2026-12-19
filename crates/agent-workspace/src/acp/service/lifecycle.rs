use super::{
    record_recent_cwd_in_store, AcpArchiveBatchParams, AcpArchiveOutcome, AcpArchiveSessionParams,
    AcpConnectSessionParams, AcpCreateSessionParams, AcpDeleteOutcome, AcpDeleteSessionParams,
    AcpRestoreSessionParams, AcpSessionError, AcpSessionService, AcpSessionStatusSnapshot,
    CardRecordSeed,
};
use crate::acp::attachments::remove_managed_session_attachments;
use crate::acp::protocol::{infer_acp_engine, resolve_agent_command_for_engine};
use crate::acp::types::{
    derive_default_acp_title, AcpDrawerEnsureParams, AcpSessionConfigPatch, AcpSessionSpec,
    AcpSpawnParams, ACP_DRAWER_SESSION_ID,
};
use core_bus::{expand_tilde_path, normalize_engine_id, EventBus};
use hub_app::task_zone_id_for_session;
use hub_contracts::acp::{
    is_acp_observer_session_id, AcpSessionCardRecord, AcpSessionStatus, DEFAULT_ACP_CARD_HEIGHT,
    DEFAULT_ACP_CARD_WIDTH,
};
use hub_contracts::artifact::{AffectedArtifactsSummary, CascadeArtifactsPolicy};
use hub_contracts::canvas::DEFAULT_CANVAS_ID;
use hub_contracts::events::{HubAcpUpdatedPayload, HubEvent, HubZonesUpdatedPayload};
use hub_contracts::ipc::{
    AcpArchiveBatchResult, AcpAutoResumeNotice, AcpEngineCapabilitiesProbe, AcpSpawnOutcome,
};
use std::collections::HashSet;
use std::path::Path;
use uuid::Uuid;

impl AcpSessionService {
    pub async fn ensure_drawer(
        &self,
        args: AcpDrawerEnsureParams,
        fallback_cwd: Option<&str>,
    ) -> Result<AcpSessionCardRecord, AcpSessionError> {
        let settings = self.store.load_desktop_settings().unwrap_or_default();
        let cwd = args
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(expand_tilde_path)
            .or_else(|| {
                settings
                    .default_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(expand_tilde_path)
            })
            .or_else(|| {
                fallback_cwd
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| ".".to_string());
        let canvas_id = args
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| settings.active_canvas_id.clone());
        let rec = self
            .acp_pool
            .ensure_drawer_session(AcpDrawerEnsureParams {
                canvas_id: Some(canvas_id),
                engine: args.engine,
                title: args.title,
                cwd: Some(cwd),
                permission_mode: args.permission_mode,
                model_id: args.model_id,
                system_prompt: args.system_prompt,
                auto_deliver_artifacts: args.auto_deliver_artifacts,
            })
            .await?;
        Ok(self.merge_record(rec).await)
    }

    pub async fn create(
        &self,
        params: AcpCreateSessionParams,
    ) -> Result<AcpSessionCardRecord, AcpSessionError> {
        let cwd = expand_tilde_path(&params.cwd);
        if cwd.is_empty() || !Path::new(&cwd).is_dir() {
            return Err(AcpSessionError::InvalidCwd(cwd));
        }

        let engine = normalize_engine_id(&params.engine)
            .map(ToString::to_string)
            .unwrap_or_else(|| params.engine.trim().to_string());
        if engine.is_empty() {
            return Err(AcpSessionError::EmptyEngine);
        }

        let canvas_id = params
            .canvas_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_CANVAS_ID)
            .to_string();

        let session_id = params
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("acp-{}", &Uuid::new_v4().simple().to_string()[..8]));
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpSessionError::InvalidParams(
                "acp-drawer is reserved for the built-in sidebar drawer".into(),
            ));
        }

        let title = params
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| derive_default_acp_title(&engine, &cwd));

        let store = &self.store;
        let existing = store
            .list_acp_sessions_with_timeline_limit(Some(&canvas_id), 0)
            .unwrap_or_default();
        let next_z = params.z_index.unwrap_or_else(|| {
            existing
                .iter()
                .filter(|s| {
                    s.session_id != ACP_DRAWER_SESSION_ID
                        && !is_acp_observer_session_id(&s.session_id)
                })
                .map(|s| s.z_index)
                .max()
                .unwrap_or(0)
                + 1
        });
        let now = EventBus::now_ms();
        let settings = store.load_desktop_settings().unwrap_or_default();
        let perm_mode = params.permission_mode.unwrap_or_else(|| {
            settings
                .default_acp_permission_mode
                .to_acp_permission_mode()
        });
        let auto_deliver_artifacts = params
            .auto_deliver_artifacts
            .unwrap_or(settings.auto_deliver_canvas_artifacts);
        let initial_model = params
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let initial_thought_level = params
            .thought_level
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

        let mut record = Self::default_card_record(CardRecordSeed {
            session_id: session_id.clone(),
            canvas_id: canvas_id.clone(),
            title: title.clone(),
            engine: engine.clone(),
            cwd: cwd.clone(),
            visible: true,
            created_at: now,
            updated_at: now,
        });
        record.command = params.command.clone().filter(|s| !s.trim().is_empty());
        record.args = params.args.clone();
        record.model = initial_model.clone();
        record.system_prompt = system_prompt.clone();
        record.x = params.x.unwrap_or(60.0);
        record.y = params.y.unwrap_or(80.0);
        record.w = params.w.unwrap_or(DEFAULT_ACP_CARD_WIDTH).max(220);
        record.h = params.h.unwrap_or(DEFAULT_ACP_CARD_HEIGHT).max(140);
        record.z_index = next_z;
        record.pinned = params.pinned.unwrap_or(false);
        record.model_id = initial_model;
        record.thought_level = initial_thought_level;
        record.permission_mode = perm_mode;
        record.auto_deliver_artifacts = auto_deliver_artifacts;
        record.total_timeline_count = Some(0);
        record.has_more_history = Some(false);

        record.validate()?;
        store.upsert_acp_session(&record)?;
        let _ = record_recent_cwd_in_store(store, &cwd, now);

        self.acp_pool
            .register_session_in_canvas(
                AcpSessionSpec {
                    session_id,
                    canvas_id: canvas_id.clone(),
                    engine,
                    title,
                    command: record.command.clone(),
                    args: record.args.clone(),
                    cwd,
                    system_prompt,
                    interactive_permissions: perm_mode.is_interactive(),
                    permission_mode: perm_mode,
                    auto_deliver_artifacts,
                    model_id: record.model_id.clone(),
                    thought_level: record.thought_level.clone(),
                    ..AcpSessionSpec::default()
                },
                Some(&canvas_id),
            )
            .await;

        Ok(record)
    }

    pub async fn spawn(
        &self,
        mut params: AcpSpawnParams,
    ) -> Result<AcpSpawnOutcome, AcpSessionError> {
        if params.permission_mode.is_none() {
            let settings = self.store.load_desktop_settings()?;
            params.permission_mode = Some(
                settings
                    .default_acp_permission_mode
                    .to_acp_permission_mode(),
            );
        }
        if params.parent_label.is_none() {
            if let Some(pid) = params.parent_session_id.as_deref() {
                params.parent_label = self
                    .store
                    .get_acp_session_with_timeline_limit(pid, 0)?
                    .map(|rec| rec.title)
                    .or_else(|| {
                        self.acp_pool
                            .acp_state()
                            .get_live_session(pid)
                            .map(|m| m.title)
                    });
            }
        }
        Ok(self.acp_pool.spawn_session_card(params).await?)
    }

    pub async fn archive(
        &self,
        params: AcpArchiveSessionParams,
    ) -> Result<AcpArchiveOutcome, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams("missing 'sessionId'".into()));
        }
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpSessionError::InvalidParams(
                "acp-drawer cannot be archived".into(),
            ));
        }
        if params.cascade_artifacts == CascadeArtifactsPolicy::Delete {
            return Err(AcpSessionError::InvalidParams(
                "cascadeArtifacts 'delete' is not supported when archiving a session".into(),
            ));
        }

        let store = &self.store;
        let Some(stored) = store.get_acp_session_with_timeline_limit(session_id, 0)? else {
            return Err(AcpSessionError::SessionNotFound(session_id.to_string()));
        };

        if stored.archived || stored.archived_at.is_some() {
            let _ = self
                .artifact_service
                .disable_feedback_rules_for_target_session(&stored.session_id, &params.origin)?;
            let affected_artifacts = self.artifact_service.apply_session_artifact_cascade(
                &stored.session_id,
                params.cascade_artifacts,
                &params.origin,
            )?;
            return Ok(AcpArchiveOutcome {
                record: stored,
                already_archived: true,
                affected_artifacts,
            });
        }

        let pool_status = self
            .acp_pool
            .session_status(session_id)
            .await
            .map(|info| info.status);
        let live_status = self
            .acp_pool
            .acp_state()
            .get_live_session(session_id)
            .map(|meta| meta.status);
        let effective_status = pool_status.or(live_status).unwrap_or(stored.status);
        require_inactive_or_force("archive", session_id, effective_status, params.force)?;

        let archived = self
            .acp_pool
            .archive_session(session_id, params.timeline)
            .await?
            .ok_or_else(|| AcpSessionError::SessionNotFound(session_id.to_string()))?;

        let _ = self
            .artifact_service
            .disable_feedback_rules_for_target_session(&archived.session_id, &params.origin)?;

        let affected_artifacts = self.artifact_service.apply_session_artifact_cascade(
            &archived.session_id,
            params.cascade_artifacts,
            &params.origin,
        )?;

        self.bus.publish_hub(
            HubEvent::AcpUpdated(HubAcpUpdatedPayload {
                action: Some("archived".to_string()),
                session_id: Some(archived.session_id.clone()),
                canvas_id: Some(archived.canvas_id.clone()),
                affected_artifacts: Some(affected_artifacts.clone()),
                ..Default::default()
            }),
            params.origin.clone(),
        );

        tracing::info!(
            session_id = %archived.session_id,
            canvas_id = %archived.canvas_id,
            force = params.force,
            cascade_artifacts = %params.cascade_artifacts.as_str(),
            affected_artifact_count = affected_artifacts.count,
            origin = %params.origin,
            "archived ACP session"
        );

        Ok(AcpArchiveOutcome {
            record: archived,
            already_archived: false,
            affected_artifacts,
        })
    }

    /// Batch-archive completed/idle ACP sessions with strict active-session guardrails
    /// (skips `running` / `waiting` sessions without interrupting them) and optional
    /// linked-artifact cascade + empty auto-managed `zone-task-<sessionId>` cleanup.
    pub async fn archive_batch(
        &self,
        params: AcpArchiveBatchParams,
    ) -> Result<AcpArchiveBatchResult, AcpSessionError> {
        if params.cascade_artifacts == CascadeArtifactsPolicy::Delete {
            return Err(AcpSessionError::InvalidParams(
                "cascadeArtifacts 'delete' is not supported when archiving sessions".into(),
            ));
        }

        let mut seen = HashSet::new();
        let mut archived_session_ids = Vec::new();
        let mut archived_artifact_set = HashSet::new();
        let mut archived_artifact_ids = Vec::new();
        let mut skipped_running_ids = Vec::new();
        let mut skipped_session_ids = Vec::new();
        let mut removed_zone_ids = Vec::new();
        let mut last_canvas_id: Option<String> = None;

        for raw_id in params.session_ids {
            let sid = raw_id.trim().to_string();
            if sid.is_empty() || !seen.insert(sid.clone()) {
                continue;
            }
            if sid == ACP_DRAWER_SESSION_ID || is_acp_observer_session_id(&sid) {
                skipped_session_ids.push(sid);
                continue;
            }

            match self
                .archive(AcpArchiveSessionParams {
                    session_id: sid.clone(),
                    timeline: None,
                    cascade_artifacts: params.cascade_artifacts,
                    force: false,
                    origin: params.origin.clone(),
                })
                .await
            {
                Ok(outcome) => {
                    if outcome.already_archived {
                        skipped_session_ids.push(sid);
                        continue;
                    }
                    last_canvas_id = Some(outcome.record.canvas_id.clone());
                    archived_session_ids.push(outcome.record.session_id.clone());
                    for wid in outcome.affected_artifacts.widget_ids {
                        if archived_artifact_set.insert(wid.clone()) {
                            archived_artifact_ids.push(wid);
                        }
                    }
                    if let Some(removed_zone_id) = self.cleanup_empty_task_zone(
                        &outcome.record.session_id,
                        params.cascade_artifacts,
                        &params.origin,
                    )? {
                        removed_zone_ids.push(removed_zone_id);
                    }
                }
                Err(AcpSessionError::ActiveSessionRequiresForce { .. }) => {
                    skipped_running_ids.push(sid.clone());
                    skipped_session_ids.push(sid);
                }
                Err(AcpSessionError::SessionNotFound(_)) => {
                    skipped_session_ids.push(sid);
                }
                Err(err) => return Err(err),
            }
        }

        if !archived_session_ids.is_empty() {
            self.bus.publish_hub(
                HubEvent::AcpUpdated(HubAcpUpdatedPayload {
                    action: Some("batch_archived".to_string()),
                    canvas_id: last_canvas_id,
                    session_ids: Some(archived_session_ids.clone()),
                    ..Default::default()
                }),
                params.origin.clone(),
            );
            tracing::info!(
                archived_sessions = archived_session_ids.len(),
                archived_artifacts = archived_artifact_ids.len(),
                skipped_running = skipped_running_ids.len(),
                removed_zones = removed_zone_ids.len(),
                cascade_artifacts = %params.cascade_artifacts.as_str(),
                origin = %params.origin,
                "batch archived ACP sessions"
            );
        }

        Ok(AcpArchiveBatchResult {
            archived_session_ids,
            archived_artifact_ids,
            skipped_running_ids,
            skipped_session_ids,
            removed_zone_ids,
        })
    }

    fn cleanup_empty_task_zone(
        &self,
        session_id: &str,
        cascade_artifacts: CascadeArtifactsPolicy,
        origin: &str,
    ) -> Result<Option<String>, AcpSessionError> {
        let zone_id = task_zone_id_for_session(session_id);
        let Some(zone) = self.store.get_canvas_zone(&zone_id)? else {
            return Ok(None);
        };

        let has_remaining_active_artifact = if cascade_artifacts == CascadeArtifactsPolicy::Archive
        {
            false
        } else {
            let layouts = self.store.list_layouts_for_canvas(&zone.canvas_id)?;
            let visible_ids: HashSet<&str> = layouts
                .iter()
                .filter(|l| l.visible && !l.pinned)
                .map(|l| l.widget_id.as_str())
                .collect();
            self.store.list_widgets()?.into_iter().any(|pkg| {
                let Some(art) = pkg.manifest.artifact.as_ref() else {
                    return false;
                };
                art.archived_at.is_none()
                    && art.source_session_id.as_deref().map(str::trim) == Some(session_id)
                    && visible_ids.contains(pkg.manifest.id.as_str())
            })
        };

        if has_remaining_active_artifact {
            return Ok(None);
        }

        if self.store.delete_canvas_zone(&zone_id)? {
            self.bus.publish_hub(
                HubEvent::ZonesUpdated(HubZonesUpdatedPayload {
                    canvas_id: zone.canvas_id,
                    zone: None,
                    deleted_id: Some(zone_id.clone()),
                }),
                origin.to_string(),
            );
            return Ok(Some(zone_id));
        }

        Ok(None)
    }

    pub async fn restore(
        &self,
        params: AcpRestoreSessionParams,
    ) -> Result<Option<AcpSessionCardRecord>, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams("missing 'sessionId'".into()));
        }
        Ok(self
            .acp_pool
            .restore_session(session_id, params.fallback_canvas_id.as_deref())
            .await?)
    }

    pub async fn delete(
        &self,
        params: AcpDeleteSessionParams,
    ) -> Result<AcpDeleteOutcome, AcpSessionError> {
        let session_id = params.session_id.trim();
        if session_id.is_empty() {
            return Err(AcpSessionError::InvalidParams("missing 'sessionId'".into()));
        }
        if session_id == ACP_DRAWER_SESSION_ID {
            return Err(AcpSessionError::InvalidParams(
                "acp-drawer cannot be deleted".into(),
            ));
        }
        if !params.confirmed {
            return Err(AcpSessionError::ConfirmationRequired(format!(
                "acp_delete('{session_id}') requires explicit confirmed: true"
            )));
        }

        let store = &self.store;
        let stored = store.get_acp_session_with_timeline_limit(session_id, 0)?;
        let live = self.acp_pool.acp_state().get_live_session(session_id);
        let pool_status = self
            .acp_pool
            .session_status(session_id)
            .await
            .map(|info| info.status);

        if stored.is_none() && live.is_none() && pool_status.is_none() {
            return Ok(AcpDeleteOutcome {
                session_id: session_id.to_string(),
                deleted: false,
                affected_artifacts: AffectedArtifactsSummary {
                    action: params.cascade_artifacts,
                    count: 0,
                    widget_ids: Vec::new(),
                },
            });
        }

        if let Some(effective_status) = pool_status
            .or_else(|| live.as_ref().map(|meta| meta.status))
            .or_else(|| stored.as_ref().map(|rec| rec.status))
        {
            require_inactive_or_force("delete", session_id, effective_status, params.force)?;
        }

        let canvas_id = live
            .as_ref()
            .map(|meta| meta.canvas_id.clone())
            .or_else(|| stored.as_ref().map(|rec| rec.canvas_id.clone()))
            .unwrap_or_else(|| DEFAULT_CANVAS_ID.to_string());

        let engine_hint = live
            .as_ref()
            .map(|meta| meta.engine.clone())
            .or_else(|| stored.as_ref().map(|rec| rec.engine.clone()));

        let had_live = self.acp_pool.destroy_session(session_id).await?;
        if !had_live {
            if let Some(ref engine) = engine_hint {
                self.bus.remove_in_app_acp_session(engine, session_id);
            }
        }
        let deleted_store = store.delete_acp_session(session_id)?;
        let deleted = deleted_store || had_live || live.is_some();

        let _ = self
            .artifact_service
            .cleanup_feedback_rules_for_target_session(session_id, &params.origin)?;

        let affected_artifacts = if deleted {
            self.artifact_service.apply_session_artifact_cascade(
                session_id,
                params.cascade_artifacts,
                &params.origin,
            )?
        } else {
            AffectedArtifactsSummary {
                action: params.cascade_artifacts,
                count: 0,
                widget_ids: Vec::new(),
            }
        };

        if deleted {
            if params.cascade_artifacts == CascadeArtifactsPolicy::Delete {
                if let Some(ref widgets_dir) = self.widgets_dir {
                    for wid in &affected_artifacts.widget_ids {
                        if !wid.is_empty()
                            && !wid.contains('/')
                            && !wid.contains('\\')
                            && wid != "."
                            && wid != ".."
                        {
                            let dir = widgets_dir.join(wid);
                            if dir.exists() {
                                let _ = std::fs::remove_dir_all(dir);
                            }
                        }
                    }
                }
            }
            if let Some(attachments_dir) = self.effective_attachments_dir() {
                remove_managed_session_attachments(attachments_dir, session_id);
            }
            self.bus.publish_hub(
                HubEvent::AcpUpdated(HubAcpUpdatedPayload {
                    action: Some("deleted".to_string()),
                    session_id: Some(session_id.to_string()),
                    canvas_id: Some(canvas_id.clone()),
                    affected_artifacts: Some(affected_artifacts.clone()),
                    ..Default::default()
                }),
                params.origin.clone(),
            );
            tracing::info!(
                session_id = %session_id,
                canvas_id = %canvas_id,
                force = params.force,
                cascade_artifacts = %params.cascade_artifacts.as_str(),
                affected_artifact_count = affected_artifacts.count,
                origin = %params.origin,
                "deleted ACP session"
            );
        }

        Ok(AcpDeleteOutcome {
            session_id: session_id.to_string(),
            deleted,
            affected_artifacts,
        })
    }

    pub async fn reset(
        &self,
        session_id: &str,
        fallback_cwd: Option<&str>,
    ) -> Result<(), AcpSessionError> {
        self.ensure_drawer_if_needed(session_id, fallback_cwd)
            .await?;
        self.acp_pool.reset_session(session_id).await?;
        if let Some(attachments_dir) = self.effective_attachments_dir() {
            remove_managed_session_attachments(attachments_dir, session_id);
        }
        Ok(())
    }

    pub async fn disconnect(&self, session_id: &str) -> Result<bool, AcpSessionError> {
        Ok(self.acp_pool.disconnect_session(session_id).await?)
    }

    pub async fn shutdown_all_hosts(&self) -> usize {
        self.acp_pool.shutdown_all_hosts().await
    }

    pub async fn status(&self, session_id: Option<&str>) -> AcpSessionStatusSnapshot {
        let sid = session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ACP_DRAWER_SESSION_ID);
        match self.acp_pool.session_status(sid).await {
            Some(info) => AcpSessionStatusSnapshot {
                connected: info.connected,
                command: Some(info.engine),
                session_id: Some(info.session_id),
                mcp_url: info.mcp_url,
                permission_mode: info.permission_mode,
            },
            None => {
                let settings = self.store.load_desktop_settings().unwrap_or_default();
                AcpSessionStatusSnapshot {
                    connected: false,
                    command: None,
                    session_id: None,
                    mcp_url: self.acp_pool.mcp_url().to_string(),
                    permission_mode: settings
                        .default_acp_permission_mode
                        .to_acp_permission_mode(),
                }
            }
        }
    }

    pub async fn connect(
        &self,
        params: AcpConnectSessionParams,
    ) -> Result<AcpSessionStatusSnapshot, AcpSessionError> {
        let sid = params
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(ACP_DRAWER_SESSION_ID)
            .to_string();

        let engine = infer_acp_engine(&params.command, &params.args)
            .unwrap_or("custom")
            .to_string();
        let settings = self.store.load_desktop_settings().unwrap_or_default();
        let default_settings_cwd = settings.default_cwd;
        let cwd = params
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(expand_tilde_path)
            .or_else(|| {
                default_settings_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(expand_tilde_path)
            })
            .unwrap_or_else(|| params.fallback_cwd.clone());
        let (cmd, resolved_args) =
            resolve_agent_command_for_engine(&engine, Some(&params.command), Some(&params.args))?;

        let active_canvas_id = settings.active_canvas_id;
        let perm_mode = params.permission_mode.unwrap_or_else(|| {
            settings
                .default_acp_permission_mode
                .to_acp_permission_mode()
        });
        if sid == ACP_DRAWER_SESSION_ID {
            let _ = self
                .ensure_drawer(
                    AcpDrawerEnsureParams {
                        canvas_id: Some(active_canvas_id.clone()),
                        engine: Some(engine.clone()),
                        cwd: Some(cwd.clone()),
                        permission_mode: Some(perm_mode),
                        ..Default::default()
                    },
                    Some(&params.fallback_cwd),
                )
                .await?;
            let _ = self
                .acp_pool
                .update_session_config(
                    &sid,
                    AcpSessionConfigPatch {
                        title: None,
                        engine: Some(engine.clone()),
                        command: Some(cmd.clone()),
                        args: Some(resolved_args.clone()),
                        cwd: Some(cwd.clone()),
                        ..Default::default()
                    },
                )
                .await?;
        } else {
            let _ = self.acp_pool.disconnect_session(&sid).await;
        }
        let info = self
            .acp_pool
            .connect_session_in_canvas(
                AcpSessionSpec {
                    session_id: sid,
                    canvas_id: active_canvas_id.clone(),
                    engine,
                    title: "ACP Drawer".into(),
                    command: Some(cmd),
                    args: resolved_args,
                    cwd,
                    interactive_permissions: perm_mode.is_interactive(),
                    permission_mode: perm_mode,
                    ..AcpSessionSpec::default()
                },
                Some(&active_canvas_id),
            )
            .await?;

        Ok(AcpSessionStatusSnapshot {
            connected: info.connected,
            command: Some(params.command),
            session_id: Some(info.session_id),
            mcp_url: info.mcp_url,
            permission_mode: info.permission_mode,
        })
    }

    pub fn take_auto_resume_notice(&self) -> Option<AcpAutoResumeNotice> {
        self.acp_pool.take_auto_resume_notice()
    }

    pub async fn probe_engine_capabilities(
        &self,
        engine: &str,
        cwd: Option<&str>,
    ) -> Result<AcpEngineCapabilitiesProbe, AcpSessionError> {
        Ok(self.acp_pool.probe_engine_capabilities(engine, cwd).await?)
    }
}

fn require_inactive_or_force(
    action: &'static str,
    session_id: &str,
    status: AcpSessionStatus,
    force: bool,
) -> Result<(), AcpSessionError> {
    if matches!(
        status,
        AcpSessionStatus::Running | AcpSessionStatus::Waiting
    ) && !force
    {
        let status_label = match status {
            AcpSessionStatus::Running => "running",
            AcpSessionStatus::Waiting => "waiting",
            _ => "active",
        };
        return Err(AcpSessionError::ActiveSessionRequiresForce {
            action,
            session_id: session_id.to_string(),
            status: status_label,
        });
    }
    Ok(())
}
