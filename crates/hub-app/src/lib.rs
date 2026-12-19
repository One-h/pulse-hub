pub mod canvas_geometry;
pub mod canvas_service;
pub mod error;
pub mod media_export;
pub mod origin;
pub mod paths;
pub mod secret_service;
pub mod settings_service;
pub mod shared_resolver_service;
pub mod widget_service;

pub use canvas_geometry::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_artifact_card_rendered_box,
    compute_auto_layout, compute_auto_layout_for_canvas, compute_auto_layout_for_layouts,
    compute_card_chrome, compute_cluster_layout_for_canvas,
    compute_gather_session_artifacts_layout, compute_next_pinned_viewport_slot,
    compute_rendered_box, compute_rendered_layout_entry, compute_restore_artifact_layout,
    compute_zone_bounds_from_boxes, find_non_overlapping_card_slot,
    find_non_overlapping_child_card_slot, is_observer_artifact, map_session_status_to_zone_color,
    task_zone_id_for_session, AutoLayoutOutcome, AutoLayoutStrategy, CardParentAnchor,
    CardPlacementKind, CardPlacementRequest, CardPlacementResult, ChildSlotParentAnchor,
    ClusterLayoutOutcome, PlaceCardViewportSize, TaskClusterZonePlan,
    ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
};
pub use canvas_service::{
    AutoLayoutInput, AutoLayoutResult, CanvasDeleteResult, CanvasDeletionHook, CanvasService,
    CreateCanvasInput, RenameCanvasInput, SaveLayoutsInput, SaveLayoutsOutcome,
};
pub use error::AppError;
pub use media_export::{
    resolve_exported_media_path_in_dir, save_exported_media_bytes_to_dir,
    validate_exported_media_filename, MAX_EXPORTED_MEDIA_BYTES,
};
pub use origin::Origin;
pub use paths::AppPaths;
pub use secret_service::SecretService;
pub use settings_service::{
    reject_unknown_rule_keys, validate_rule_upsert_payload, NotificationRuleUpsertOutcome,
    SettingsService, ALLOWED_RULE_DELETE_FIELDS, ALLOWED_RULE_LIST_FIELDS,
};
pub use shared_resolver_service::{PromoteWidgetResolverInput, SharedResolverService};
pub use widget_service::{
    remove_managed_artifact_file_if_owned, remove_widget_from_disk, write_widget_to_disk,
    ArtifactSourceSync, InstallOptions, Placement, RichStepInput, UpsertArtifactWidgetInput,
    UpsertArtifactWidgetOutcome, WidgetLifecycleHook, WidgetService,
};
