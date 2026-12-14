pub mod canvas_geometry;
pub mod canvas_service;
pub mod error;
pub mod origin;
pub mod paths;
pub mod secret_service;
pub mod settings_service;
pub mod shared_resolver_service;
pub mod widget_service;

pub use canvas_geometry::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_auto_layout,
    compute_auto_layout_for_canvas, compute_auto_layout_for_layouts, compute_card_chrome,
    compute_rendered_box, compute_rendered_layout_entry, compute_restore_artifact_layout,
    find_non_overlapping_card_slot, find_non_overlapping_child_card_slot, AutoLayoutOutcome,
    AutoLayoutStrategy, CardParentAnchor, CardPlacementKind, CardPlacementRequest,
    CardPlacementResult, ChildSlotParentAnchor, ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
};
pub use canvas_service::{
    AutoLayoutInput, AutoLayoutResult, CanvasDeleteResult, CanvasDeletionHook, CanvasService,
    CreateCanvasInput, RenameCanvasInput, SaveLayoutsInput, SaveLayoutsOutcome,
};
pub use error::AppError;
pub use origin::Origin;
pub use paths::AppPaths;
pub use secret_service::SecretService;
pub use settings_service::{NotificationRuleUpsertOutcome, SettingsService};
pub use shared_resolver_service::{PromoteWidgetResolverInput, SharedResolverService};
pub use widget_service::{
    remove_managed_artifact_file_if_owned, remove_widget_from_disk, write_widget_to_disk,
    ArtifactSourceSync, InstallOptions, Placement, RichStepInput, UpsertArtifactWidgetInput,
    UpsertArtifactWidgetOutcome, WidgetBundle, WidgetLifecycleHook, WidgetService,
};
