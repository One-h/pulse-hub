use crate::artifact::deliver::rich_patch::apply_rich_patch;
pub use crate::artifact::deliver::{
    resolve_rich_artifact_widget, RichPatchOutcome, RichPatchRequest,
};
use crate::artifact::error::ArtifactServiceError;
use core_bus::EventBus;
use hub_app::{Origin, WidgetService};
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::rich::{RichArtifactHistoryMeta, RichArtifactStepSnapshot};
use hub_store::StateStore;
use serde_json::Value;
use std::sync::Arc;
use widget_pkg::WidgetPackage;

#[derive(Debug, Clone)]
pub struct RichPatchInput {
    pub raw_artifact_id: String,
    pub caller_is_observer: bool,
    pub caller_session_id: Option<String>,
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub badge: Option<String>,
    pub badge_tone: Option<String>,
    pub footer: Option<String>,
    pub note: Option<String>,
    pub surface: Option<String>,
    pub ink_style: Option<String>,
    pub raw_ops: Vec<Value>,
    pub origin: Origin,
}

/// Application service orchestrating Rich Brief artifact step history reads and rich patch
/// compatibility delegation to [`crate::artifact::deliver::rich_patch::apply_rich_patch`].
#[derive(Clone)]
pub struct RichService {
    store: StateStore,
    #[allow(dead_code)]
    bus: EventBus,
    widget_service: Arc<WidgetService>,
    locale_detector: Arc<dyn Fn() -> ResolvedLocale + Send + Sync>,
}

impl RichService {
    pub fn new(store: StateStore, bus: EventBus, widget_service: Arc<WidgetService>) -> Self {
        Self {
            store,
            bus,
            widget_service,
            locale_detector: Arc::new(|| ResolvedLocale::EnUs),
        }
    }

    pub fn with_locale_detector<F>(mut self, detector: F) -> Self
    where
        F: Fn() -> ResolvedLocale + Send + Sync + 'static,
    {
        self.locale_detector = Arc::new(detector);
        self
    }

    pub fn resolve_widget(
        &self,
        raw_artifact_id: &str,
    ) -> Result<(String, WidgetPackage), ArtifactServiceError> {
        resolve_rich_artifact_widget(&self.store, raw_artifact_id)
    }

    pub fn history_meta(
        &self,
        artifact_id: &str,
    ) -> Result<RichArtifactHistoryMeta, ArtifactServiceError> {
        let (canonical_id, pkg) = self.resolve_widget(artifact_id)?;
        Ok(self
            .store
            .get_rich_history_meta(&canonical_id, &pkg.manifest.id)?)
    }

    pub fn read_step(
        &self,
        artifact_id: &str,
        up_to_seq: Option<u64>,
    ) -> Result<RichArtifactStepSnapshot, ArtifactServiceError> {
        let (canonical_id, pkg) = self.resolve_widget(artifact_id)?;
        Ok(self
            .store
            .read_rich_step_snapshot(&canonical_id, &pkg.manifest.id, up_to_seq)?)
    }

    /// Apply a Rich Brief patch; delegates to the unified `DeliverService::patch_rich` domain implementation.
    pub fn patch(&self, input: RichPatchInput) -> Result<RichPatchOutcome, ArtifactServiceError> {
        let app_locale = self
            .store
            .load_desktop_settings_with(|| (self.locale_detector)())?
            .locale
            .resolve_with(|| (self.locale_detector)());
        let req = RichPatchRequest {
            artifact_id: input.raw_artifact_id,
            caller_is_observer: input.caller_is_observer,
            caller_session_id: input.caller_session_id,
            title: input.title,
            subtitle: input.subtitle,
            badge: input.badge,
            badge_tone: input.badge_tone,
            footer: input.footer,
            note: input.note,
            surface: input.surface,
            ink_style: input.ink_style,
            ops: input.raw_ops,
        };
        apply_rich_patch(
            &self.store,
            &self.widget_service,
            app_locale,
            req,
            input.origin,
        )
    }
}
