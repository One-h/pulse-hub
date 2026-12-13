pub mod canvas_layout;
pub mod canvas_service;
pub mod error;
pub mod origin;
pub mod paths;
pub mod secret_service;
pub mod settings_service;
pub mod shared_resolver_service;
pub mod widget_service;

pub use canvas_layout::{
    compute_auto_layout, compute_auto_layout_for_canvas, compute_auto_layout_for_layouts,
    AutoLayoutOutcome, AutoLayoutStrategy,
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
