pub mod error;
pub mod origin;
pub mod paths;
pub mod widget_service;

pub use error::AppError;
pub use origin::Origin;
pub use paths::AppPaths;
pub use widget_service::{
    remove_managed_artifact_file_if_owned, remove_widget_from_disk, write_widget_to_disk,
    ArtifactSourceSync, InstallOptions, Placement, RichStepInput, UpsertArtifactWidgetInput,
    UpsertArtifactWidgetOutcome, WidgetService,
};
