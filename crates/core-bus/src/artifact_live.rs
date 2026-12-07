use crate::bus::EventBus;
use crate::error::BusError;
use serde_json::json;
use widget_pkg::{
    build_artifact_live_logic_js, build_artifact_static_logic_js, ArtifactLiveStatus,
    WidgetPackage, WidgetPermissions,
};

impl EventBus {
    /// Activate a previously delivered artifact card's `liveProposal` after explicit user approval.
    /// Re-validates the proposal against all `widget-pkg` static security rules, atomically writes
    /// the granted permissions/sources/actions/logicJs into SQLite, switches `liveStatus` to `active`,
    /// and immediately registers + triggers background data sources.
    pub fn activate_artifact_live(&self, widget_id: &str) -> Result<WidgetPackage, BusError> {
        let mut pkg = self
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            ))
        })?;

        let proposal = artifact.live_proposal.clone().ok_or_else(|| {
            BusError::InvalidCanvas(format!(
                "artifact '{widget_id}' does not declare a liveProposal"
            ))
        })?;

        // Secondary strict static validation before granting any permissions or sources.
        proposal.validate(&pkg.manifest.config_schema)?;

        let non_push_sources = proposal.non_push_sources();
        if !non_push_sources.is_empty() {
            // Ensure a Tokio runtime is available before mutating SQLite so activation stays atomic.
            let _ = self.resolve_runtime_handle()?;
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
        pkg.manifest.topics = proposal.resolved_topics();
        pkg.manifest.actions = proposal.actions.clone();
        pkg.manifest.artifact = Some(updated_artifact.clone());
        pkg.logic_js = Some(live_logic_js);

        // Full package parity validation before persistence.
        pkg.validate()?;

        self.store().upsert_widget(&pkg, Self::now_ms())?;
        self.schedule_widget_sources(&pkg)?;

        self.publish(
            "hub.widget.updated",
            json!({
                "widgetId": widget_id,
                "artifactId": updated_artifact.artifact_id,
                "liveStatus": ArtifactLiveStatus::Active.as_str(),
                "activated": true,
            }),
            "ui:artifact.activate_live",
        );

        Ok(pkg)
    }

    /// Pause live refresh on an artifact card: immediately stops all running background sources,
    /// revokes active runtime permissions/sources/actions, and returns `liveStatus` to `static`
    /// while preserving `liveProposal` so the user can re-enable later.
    pub fn pause_artifact_live(&self, widget_id: &str) -> Result<WidgetPackage, BusError> {
        let mut pkg = self
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let mut artifact = pkg.manifest.artifact.clone().ok_or_else(|| {
            BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            ))
        })?;

        self.stop_widget_sources(widget_id);

        artifact.live_status = ArtifactLiveStatus::Static;
        let summary = artifact
            .live_proposal
            .as_ref()
            .and_then(|p| p.summary.as_deref());
        let static_logic_js =
            build_artifact_static_logic_js(&artifact, &pkg.manifest.name, summary)?;

        pkg.manifest.permissions = WidgetPermissions::default();
        pkg.manifest.sources.clear();
        pkg.manifest.topics.clear();
        pkg.manifest.actions.clear();
        pkg.manifest.artifact = Some(artifact.clone());
        pkg.logic_js = Some(static_logic_js);

        pkg.validate()?;
        self.store().upsert_widget(&pkg, Self::now_ms())?;

        self.publish(
            "hub.widget.updated",
            json!({
                "widgetId": widget_id,
                "artifactId": artifact.artifact_id,
                "liveStatus": ArtifactLiveStatus::Static.as_str(),
                "paused": true,
            }),
            "ui:artifact.pause_live",
        );

        Ok(pkg)
    }

    /// Trigger an immediate fresh pull for an activated artifact's polling/command sources.
    /// Returns `Ok(true)` when pull sources were re-triggered, or `Ok(false)` for push-only cards.
    pub fn refresh_artifact_live(&self, widget_id: &str) -> Result<bool, BusError> {
        let pkg = self
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        if let Some(artifact) = &pkg.manifest.artifact {
            if artifact.live_status != ArtifactLiveStatus::Active {
                return Err(BusError::InvalidCanvas(format!(
                    "artifact '{widget_id}' is not active (liveStatus: {})",
                    artifact.live_status.as_str()
                )));
            }
        }

        if pkg.manifest.sources.is_empty() {
            return Ok(false);
        }

        self.schedule_widget_sources(&pkg)?;
        Ok(true)
    }

    /// Promote an artifact card into a standard permanent widget: preserves all currently
    /// authorized sources, permissions, actions, layout, and state, and removes the temporary
    /// `manifest.artifact` marker (never silently granting unapproved `liveProposal` permissions).
    pub fn promote_artifact(&self, widget_id: &str) -> Result<WidgetPackage, BusError> {
        let mut pkg = self
            .store()
            .get_widget(widget_id)?
            .ok_or_else(|| BusError::WidgetNotFound(widget_id.to_string()))?;

        let artifact = pkg.manifest.artifact.take().ok_or_else(|| {
            BusError::InvalidCanvas(format!(
                "widget '{widget_id}' is not a deliverable artifact"
            ))
        })?;

        // Defense in depth: if the artifact had not been activated, ensure no unapproved permissions linger.
        if artifact.live_status != ArtifactLiveStatus::Active {
            self.stop_widget_sources(widget_id);
            pkg.manifest.permissions = WidgetPermissions::default();
            pkg.manifest.sources.clear();
            pkg.manifest.topics.clear();
            pkg.manifest.actions.clear();
        }

        pkg.validate()?;
        self.store().upsert_widget(&pkg, Self::now_ms())?;

        self.publish(
            "hub.widget.updated",
            json!({
                "widgetId": widget_id,
                "artifactId": artifact.artifact_id,
                "promoted": true,
            }),
            "ui:artifact.promote",
        );

        Ok(pkg)
    }
}
