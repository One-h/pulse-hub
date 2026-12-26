use super::{build_artifact_live_logic_js, build_artifact_static_logic_js, ArtifactService};
use core_bus::{BusError, EventBus};
use hub_app::AppError;
use hub_contracts::artifact::ArtifactLiveStatus;
use hub_contracts::events::{
    HubEvent, HubNotificationRulesUpdatedPayload, HubWidgetUpdatedPayload,
};
use hub_contracts::notifications::{
    NotificationActions, NotificationRule, RouteToAcpSessionAction,
};
use std::collections::HashSet;
use widget_pkg::{
    artifact_feedback_rule_id, is_artifact_feedback_rule_for_widget, is_artifact_feedback_rule_id,
    ResolvedArtifactAcpFeedback, WidgetPackage, WidgetPermissions,
};

fn build_managed_feedback_rule(
    widget_id: &str,
    widget_name: &str,
    index: usize,
    total: usize,
    fb: &ResolvedArtifactAcpFeedback,
    enabled: bool,
) -> NotificationRule {
    let rule_id = artifact_feedback_rule_id(widget_id, index);
    let clean_name = widget_name.trim();
    let base_name = if clean_name.is_empty() {
        widget_id
    } else {
        clean_name
    };
    let name = match fb
        .summary
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(summary) => summary.to_string(),
        None if total > 1 => format!("{base_name} #{}", index + 1),
        None => base_name.to_string(),
    };

    NotificationRule {
        id: rule_id,
        name,
        enabled,
        topic: fb.topic.clone(),
        match_mode: fb.match_mode,
        conditions: fb.conditions.clone(),
        for_sec: 0,
        cooldown_sec: fb.cooldown_sec,
        dedup_key_template: fb.dedup_key_template.clone(),
        dedup_ttl_sec: fb.dedup_ttl_sec,
        actions: NotificationActions {
            os_notification: None,
            highlight_widget_id: None,
            summon_edge: None,
            route_to_acp_session: Some(RouteToAcpSessionAction {
                enabled: true,
                target_session_id: fb.target_session_id.clone(),
                prompt_template: fb.prompt_template.clone(),
                ..Default::default()
            }),
            webhook_target_ids: Vec::new(),
        },
        source_widget_id: Some(widget_id.to_string()),
        created_at: 0,
        updated_at: 0,
    }
}

impl ArtifactService {
    /// Activate a previously delivered artifact card's `liveProposal` after explicit user approval.
    /// Re-validates the proposal against all `widget-pkg` static security rules, atomically writes
    /// the granted permissions/sources/actions/logicJs into SQLite, switches `liveStatus` to `active`,
    /// immediately registers + triggers background data sources, and optionally materializes/enables
    /// managed `NotificationRule` entries for `acpFeedback`.
    pub fn activate_live(
        &self,
        widget_id: &str,
        enable_feedback: bool,
    ) -> Result<WidgetPackage, AppError> {
        let mut pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;

        let artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            AppError::Bus(BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            )))
        })?;

        let proposal = artifact.live_proposal.clone().ok_or_else(|| {
            AppError::Bus(BusError::InvalidCanvas(format!(
                "artifact '{widget_id}' does not declare a liveProposal"
            )))
        })?;

        // Secondary strict static validation before granting any permissions, sources, or rules.
        proposal.validate(&pkg.manifest.config_schema)?;
        let resolved_feedback =
            proposal.resolved_acp_feedback(artifact.source_session_id.as_deref())?;

        // Pre-validate every managed feedback rule before mutating SQLite so activation stays atomic.
        let candidate_rules: Vec<NotificationRule> = resolved_feedback
            .iter()
            .enumerate()
            .map(|(idx, fb)| {
                build_managed_feedback_rule(
                    widget_id,
                    &pkg.manifest.name,
                    idx,
                    resolved_feedback.len(),
                    fb,
                    true,
                )
                .normalized()
            })
            .collect::<Result<Vec<_>, _>>()?;

        let non_push_sources = proposal.non_push_sources();
        if !non_push_sources.is_empty() {
            // Ensure a Tokio runtime is available before mutating SQLite so activation stays atomic.
            self.bus.ensure_runtime_handle()?;
        }

        let mut updated_artifact = artifact;
        updated_artifact.live_status = ArtifactLiveStatus::Active;

        let live_logic_js = build_artifact_live_logic_js(
            &updated_artifact,
            &pkg.manifest.name,
            proposal.summary.as_deref(),
            &proposal,
        )?;

        pkg.manifest.permissions = proposal.permissions.clone();
        pkg.manifest.sources = non_push_sources;
        pkg.manifest.resolvers = proposal.resolvers.clone();
        pkg.manifest.topics = proposal.resolved_topics();
        pkg.manifest.actions = proposal.actions.clone();
        pkg.manifest.artifact = Some(updated_artifact.clone());
        pkg.logic_js = Some(live_logic_js);

        // Full package parity validation before persistence.
        pkg.validate()?;

        self.store.upsert_widget(&pkg, EventBus::now_ms())?;

        let feedback_rule_ids = self.sync_managed_feedback_rules(
            widget_id,
            &candidate_rules,
            enable_feedback,
            "ui:artifact.activate_live",
        )?;

        self.bus.schedule_widget_sources(&pkg)?;

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                artifact_id: Some(updated_artifact.artifact_id.clone()),
                live_status: Some(ArtifactLiveStatus::Active.as_str().to_string()),
                activated: Some(true),
                feedback_enabled: Some(enable_feedback && !candidate_rules.is_empty()),
                feedback_rule_count: Some(feedback_rule_ids.len()),
                ..Default::default()
            }),
            "ui:artifact.activate_live",
        );

        Ok(pkg)
    }

    /// Synchronize managed `acpFeedback` rules for an active artifact card after an in-place
    /// non-escalating `canvas_deliver` update, preserving the card's current feedback enabled state.
    pub fn sync_active_artifact_feedback_rules(
        &self,
        pkg: &WidgetPackage,
        source: &str,
    ) -> Result<(), BusError> {
        let widget_id = pkg.manifest.id.as_str();
        let Some(artifact) = pkg.manifest.artifact.as_ref() else {
            return Ok(());
        };
        if artifact.live_status != ArtifactLiveStatus::Active {
            let _ = self.disable_artifact_feedback_rules(widget_id, source)?;
            return Ok(());
        }
        let Some(proposal) = artifact.live_proposal.as_ref() else {
            let _ = self.cleanup_widget_feedback_rules(widget_id, source)?;
            return Ok(());
        };
        if proposal.acp_feedback.is_empty() {
            let _ = self.cleanup_widget_feedback_rules(widget_id, source)?;
            return Ok(());
        }

        let existing = self.list_managed_feedback_rules_for_widget(widget_id)?;
        let any_enabled = existing.iter().any(|r| r.enabled);
        if existing.is_empty() && !any_enabled {
            return Ok(());
        }

        let resolved = proposal.resolved_acp_feedback(artifact.source_session_id.as_deref())?;
        let candidate_rules: Vec<NotificationRule> = resolved
            .iter()
            .enumerate()
            .map(|(idx, fb)| {
                build_managed_feedback_rule(
                    widget_id,
                    &pkg.manifest.name,
                    idx,
                    resolved.len(),
                    fb,
                    any_enabled,
                )
                .normalized()
            })
            .collect::<Result<Vec<_>, _>>()?;
        let _ =
            self.sync_managed_feedback_rules(widget_id, &candidate_rules, any_enabled, source)?;
        Ok(())
    }

    /// Quick per-card toggle to pause or resume managed `acpFeedback` rules without stopping
    /// the monitoring card's own live data collection.
    pub fn set_feedback_enabled(
        &self,
        widget_id: &str,
        enabled: bool,
    ) -> Result<Vec<NotificationRule>, AppError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;

        let artifact = pkg.manifest.artifact.as_ref().ok_or_else(|| {
            AppError::Bus(BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            )))
        })?;

        if enabled && artifact.live_status != ArtifactLiveStatus::Active {
            return Err(AppError::Bus(BusError::InvalidCanvas(format!(
                "artifact '{widget_id}' must be active before enabling auto-feedback"
            ))));
        }

        let proposal = artifact.live_proposal.as_ref().ok_or_else(|| {
            AppError::Bus(BusError::InvalidCanvas(format!(
                "artifact '{widget_id}' does not declare a liveProposal"
            )))
        })?;
        if proposal.acp_feedback.is_empty() {
            return Err(AppError::Bus(BusError::InvalidCanvas(format!(
                "artifact '{widget_id}' does not declare acpFeedback rules"
            ))));
        }

        if enabled {
            let resolved = proposal.resolved_acp_feedback(artifact.source_session_id.as_deref())?;
            let candidate_rules: Vec<NotificationRule> = resolved
                .iter()
                .enumerate()
                .map(|(idx, fb)| {
                    build_managed_feedback_rule(
                        widget_id,
                        &pkg.manifest.name,
                        idx,
                        resolved.len(),
                        fb,
                        true,
                    )
                    .normalized()
                })
                .collect::<Result<Vec<_>, _>>()?;
            let _ = self.sync_managed_feedback_rules(
                widget_id,
                &candidate_rules,
                true,
                "ui:artifact.feedback_toggle",
            )?;
        } else {
            let _ =
                self.disable_artifact_feedback_rules(widget_id, "ui:artifact.feedback_toggle")?;
        }

        Ok(self.list_managed_feedback_rules_for_widget(widget_id)?)
    }

    /// List managed `acpFeedback` notification rules belonging to a specific artifact widget.
    pub fn list_managed_feedback_rules_for_widget(
        &self,
        widget_id: &str,
    ) -> Result<Vec<NotificationRule>, BusError> {
        let rules = self.bus.notifications().list_rules()?;
        Ok(rules
            .into_iter()
            .filter(|r| is_artifact_feedback_rule_for_widget(&r.id, widget_id))
            .collect())
    }

    fn sync_managed_feedback_rules(
        &self,
        widget_id: &str,
        candidate_rules: &[NotificationRule],
        enable_feedback: bool,
        source: &str,
    ) -> Result<Vec<String>, BusError> {
        let existing = self.list_managed_feedback_rules_for_widget(widget_id)?;
        let mut changed = false;
        let mut saved_ids = Vec::new();

        if candidate_rules.is_empty() {
            for rule in existing {
                if self.bus.notifications().delete_rule(&rule.id)? {
                    changed = true;
                }
            }
        } else if enable_feedback {
            let keep_ids: HashSet<&str> = candidate_rules.iter().map(|r| r.id.as_str()).collect();
            for rule in &existing {
                if !keep_ids.contains(rule.id.as_str())
                    && self.bus.notifications().delete_rule(&rule.id)?
                {
                    changed = true;
                }
            }
            for rule in candidate_rules {
                let mut next = rule.clone();
                next.enabled = true;
                let saved = self.bus.notifications().save_rule(&next)?;
                saved_ids.push(saved.id);
                changed = true;
            }
        } else {
            for rule in &existing {
                if rule.enabled && self.bus.notifications().set_rule_enabled(&rule.id, false)? {
                    changed = true;
                }
            }
        }

        if changed {
            self.bus.publish_hub(
                HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                    action: if enable_feedback && !candidate_rules.is_empty() {
                        "synced"
                    } else {
                        "disabled"
                    }
                    .to_string(),
                    widget_id: Some(widget_id.to_string()),
                    rule_ids: Some(saved_ids.clone()),
                    ..Default::default()
                }),
                source,
            );
        }

        Ok(saved_ids)
    }

    /// Disable all managed `acpFeedback` rules owned by `widget_id` (used when pausing,
    /// archiving, or resetting an artifact card back to `pending_approval`).
    pub fn disable_artifact_feedback_rules(
        &self,
        widget_id: &str,
        source: &str,
    ) -> Result<usize, BusError> {
        let existing = self.list_managed_feedback_rules_for_widget(widget_id)?;
        let mut disabled = 0usize;
        for rule in existing {
            if rule.enabled && self.bus.notifications().set_rule_enabled(&rule.id, false)? {
                disabled += 1;
            }
        }
        if disabled > 0 {
            self.bus.publish_hub(
                HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                    action: "disabled".to_string(),
                    widget_id: Some(widget_id.to_string()),
                    count: Some(disabled),
                    ..Default::default()
                }),
                source,
            );
        }
        Ok(disabled)
    }

    /// Permanently delete all managed `acpFeedback` rules owned by `widget_id` (used on
    /// `widget_delete`, cascade deletion, and clearing archived artifacts).
    pub fn cleanup_widget_feedback_rules(
        &self,
        widget_id: &str,
        source: &str,
    ) -> Result<usize, BusError> {
        let existing = self.list_managed_feedback_rules_for_widget(widget_id)?;
        let mut deleted = 0usize;
        for rule in existing {
            if self.bus.notifications().delete_rule(&rule.id)? {
                deleted += 1;
            }
        }
        if deleted > 0 {
            self.bus.publish_hub(
                HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                    action: "deleted".to_string(),
                    widget_id: Some(widget_id.to_string()),
                    count: Some(deleted),
                    ..Default::default()
                }),
                source,
            );
        }
        Ok(deleted)
    }

    /// Disable all managed `acpFeedback` rules pointing at `target_session_id` (used when
    /// the target ACP session is archived).
    pub fn disable_feedback_rules_for_target_session(
        &self,
        target_session_id: &str,
        source: &str,
    ) -> Result<usize, BusError> {
        let target = target_session_id.trim();
        if target.is_empty() {
            return Ok(0);
        }
        let rules = self.bus.notifications().list_rules()?;
        let mut disabled = 0usize;
        for rule in rules {
            if !is_artifact_feedback_rule_id(&rule.id) || !rule.enabled {
                continue;
            }
            let targets_session = rule
                .actions
                .route_to_acp_session
                .as_ref()
                .is_some_and(|a| a.target_session_id.trim() == target);
            if targets_session && self.bus.notifications().set_rule_enabled(&rule.id, false)? {
                disabled += 1;
            }
        }
        if disabled > 0 {
            self.bus.publish_hub(
                HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                    action: "disabled_for_session".to_string(),
                    target_session_id: Some(target.to_string()),
                    count: Some(disabled),
                    ..Default::default()
                }),
                source,
            );
        }
        Ok(disabled)
    }

    /// Permanently remove all managed `acpFeedback` rules pointing at `target_session_id`
    /// (used when the target ACP session is deleted, preventing zombie routing rules).
    pub fn cleanup_feedback_rules_for_target_session(
        &self,
        target_session_id: &str,
        source: &str,
    ) -> Result<usize, BusError> {
        let target = target_session_id.trim();
        if target.is_empty() {
            return Ok(0);
        }
        let rules = self.bus.notifications().list_rules()?;
        let mut deleted = 0usize;
        for rule in rules {
            if !is_artifact_feedback_rule_id(&rule.id) {
                continue;
            }
            let targets_session = rule
                .actions
                .route_to_acp_session
                .as_ref()
                .is_some_and(|a| a.target_session_id.trim() == target);
            if targets_session && self.bus.notifications().delete_rule(&rule.id)? {
                deleted += 1;
            }
        }
        if deleted > 0 {
            self.bus.publish_hub(
                HubEvent::NotificationRulesUpdated(HubNotificationRulesUpdatedPayload {
                    action: "deleted_for_session".to_string(),
                    target_session_id: Some(target.to_string()),
                    count: Some(deleted),
                    ..Default::default()
                }),
                source,
            );
        }
        Ok(deleted)
    }

    /// Pause live refresh on an artifact card: immediately stops all running background sources,
    /// revokes active runtime permissions/sources/actions, and returns `liveStatus` to `static`
    /// while preserving `liveProposal` so the user can re-enable later.
    pub fn pause_live(&self, widget_id: &str) -> Result<WidgetPackage, AppError> {
        let mut pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;

        let mut artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            AppError::Bus(BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            )))
        })?;

        self.bus.stop_widget_sources(widget_id);
        let _ = self.disable_artifact_feedback_rules(widget_id, "ui:artifact.pause_live")?;

        artifact.live_status = ArtifactLiveStatus::Static;
        let summary = artifact
            .live_proposal
            .as_ref()
            .and_then(|p| p.summary.as_deref());
        let static_logic_js =
            build_artifact_static_logic_js(&artifact, &pkg.manifest.name, summary)?;

        pkg.manifest.permissions = WidgetPermissions::default();
        pkg.manifest.sources.clear();
        pkg.manifest.resolvers.clear();
        pkg.manifest.topics.clear();
        pkg.manifest.actions.clear();
        pkg.manifest.artifact = Some(artifact.clone());
        pkg.logic_js = Some(static_logic_js);

        pkg.validate()?;
        self.store.upsert_widget(&pkg, EventBus::now_ms())?;

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                artifact_id: Some(artifact.artifact_id),
                live_status: Some(ArtifactLiveStatus::Static.as_str().to_string()),
                paused: Some(true),
                ..Default::default()
            }),
            "ui:artifact.pause_live",
        );

        Ok(pkg)
    }

    /// Trigger an immediate fresh pull for an activated artifact's polling/command sources.
    /// Returns `Ok(true)` when pull sources were re-triggered, or `Ok(false)` for push-only cards.
    pub fn refresh_live(&self, widget_id: &str) -> Result<bool, AppError> {
        let pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;

        if let Some(artifact) = &pkg.manifest.artifact {
            if artifact.live_status != ArtifactLiveStatus::Active {
                return Err(AppError::Bus(BusError::InvalidCanvas(format!(
                    "artifact '{widget_id}' is not active (liveStatus: {})",
                    artifact.live_status.as_str()
                ))));
            }
        }

        if pkg.manifest.sources.is_empty() {
            return Ok(false);
        }

        self.bus.reset_widget_resolvers(widget_id);
        self.bus.schedule_widget_sources(&pkg)?;
        Ok(true)
    }

    /// Promote an artifact card into a standard permanent widget: preserves all currently
    /// authorized sources, permissions, actions, layout, and state, and removes the temporary
    /// `manifest.artifact` marker (never silently granting unapproved `liveProposal` permissions).
    pub fn promote(&self, widget_id: &str) -> Result<WidgetPackage, AppError> {
        let mut pkg = self
            .store
            .get_widget(widget_id)?
            .ok_or_else(|| AppError::Bus(BusError::WidgetNotFound(widget_id.to_string())))?;

        let artifact = pkg.manifest.artifact.take().ok_or_else(|| {
            AppError::Bus(BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            )))
        })?;

        // Defense in depth: if the artifact had not been activated, ensure no unapproved permissions linger.
        if artifact.live_status != ArtifactLiveStatus::Active {
            self.bus.stop_widget_sources(widget_id);
            let _ = self.disable_artifact_feedback_rules(widget_id, "ui:artifact.promote")?;
            pkg.manifest.permissions = WidgetPermissions::default();
            pkg.manifest.sources.clear();
            pkg.manifest.resolvers.clear();
            pkg.manifest.topics.clear();
            pkg.manifest.actions.clear();
        }

        pkg.validate()?;
        self.store.upsert_widget(&pkg, EventBus::now_ms())?;
        hub_app::write_widget_to_disk(&self.paths.widgets_dir, &pkg)?;

        self.bus.publish_hub(
            HubEvent::WidgetUpdated(HubWidgetUpdatedPayload {
                widget_id: Some(widget_id.to_string()),
                artifact_id: Some(artifact.artifact_id),
                promoted: Some(true),
                ..Default::default()
            }),
            "ui:artifact.promote",
        );

        Ok(pkg)
    }
}
