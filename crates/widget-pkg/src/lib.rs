pub mod acp;
pub mod config;
pub mod desktop;
pub mod error;
pub mod graph;
pub mod hitl;
pub mod layout;
pub mod manifest;
pub mod notifications;
pub mod package;
pub mod resolvers;
pub mod rich_history;
pub mod search;
pub mod sketch;
pub mod sketch_check;
pub mod sources;

pub use acp::*;
pub use config::{
    collect_source_config_keys, contains_control_chars, is_color_config_field, is_safe_css_color,
    is_secret_config_field, is_valid_config_key, is_valid_secret_key, missing_required_config_keys,
    parse_hub_analytics_window_value, parse_template_tokens, resolve_command_args,
    resolve_command_args_with_vars, resolve_effective_config, resolve_hub_analytics_canvas_id,
    resolve_hub_analytics_window_hours, resolve_source_interval_sec, resolve_source_url,
    resolve_source_url_with_vars, validate_config_schema_definition, validate_config_values,
    validate_single_config_template, validate_source_interval_spec,
    validate_url_template_against_permissions, IntervalSpec, TemplateToken, TemplateVarScope,
    WindowSpec,
};
pub use desktop::{
    detect_system_locale, normalize_app_version, normalize_hotkey_spec, parse_locale_hint,
    AppUpdateProgress, AppUpdateReleaseInfo, AppUpdateState, AppUpdateStatus,
    CanvasObserverSettings, DefaultAcpPermissionMode, DesktopSettings, EdgeDirection,
    EdgeSummonConfig, EdgeSummonSlot, LocalePreference, ResolvedLocale,
    CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MAX, CANVAS_OBSERVER_MAX_UPDATES_PER_TURN_MIN,
    CANVAS_OBSERVER_MIN_DURATION_SEC_MAX, CANVAS_OBSERVER_MIN_DURATION_SEC_MIN,
    CANVAS_OBSERVER_MIN_TOOL_CALLS_MAX, CANVAS_OBSERVER_MIN_TOOL_CALLS_MIN,
    CANVAS_OBSERVER_THROTTLE_SEC_MAX, CANVAS_OBSERVER_THROTTLE_SEC_MIN,
    DEFAULT_CANVAS_OBSERVER_MAX_UPDATES_PER_TURN, DEFAULT_CANVAS_OBSERVER_MIN_DURATION_SEC,
    DEFAULT_CANVAS_OBSERVER_MIN_TOOL_CALLS, DEFAULT_CANVAS_OBSERVER_THROTTLE_SEC,
    DEFAULT_GLOBAL_HOTKEY, DEFAULT_HORIZONTAL_EDGE_SIZE_PERCENT, DEFAULT_MAX_ACTIVE_HTML_SANDBOXES,
    DEFAULT_MAX_CONCURRENT_ACP_SESSIONS, DEFAULT_RELEASES_PAGE_URL, DEFAULT_UPDATER_ENDPOINT,
    DEFAULT_VERTICAL_EDGE_SIZE_PERCENT, EDGE_SIZE_PERCENT_MAX, EDGE_SIZE_PERCENT_MIN,
};
pub use error::WidgetPkgError;
pub use graph::*;
pub use hitl::*;
pub use layout::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_card_chrome,
    compute_rendered_box, compute_rendered_layout_entry, default_canvas_id, CanvasGeometry,
    CanvasInfo, CanvasLayoutItem, CanvasViewport, CanvasZone, CanvasZoneColor, CardChromeMetrics,
    RenderedBox, RenderedLayoutEntry, CANVAS_DEFAULT_ORIGIN_X, CANVAS_DEFAULT_ORIGIN_Y,
    CANVAS_GRID_SNAP, CANVAS_RECOMMENDED_GAP, CANVAS_ZONE_MIN_HEIGHT, CANVAS_ZONE_MIN_WIDTH,
    CARD_FRAME_BORDER_PX, CARD_HEADER_HEIGHT, DEFAULT_ACTION_BAR_HEIGHT, DEFAULT_CANVAS_ID,
    VIEWPORT_MAX_PERSISTED_SCALE, VIEWPORT_MIN_PERSISTED_SCALE,
};
pub use manifest::{
    artifact_feedback_rule_id, build_artifact_live_logic_js, build_artifact_static_logic_js,
    build_widget_context_summary, expand_tilde_path, is_artifact_feedback_rule_for_widget,
    is_artifact_feedback_rule_id, render_ai_prompt_template, resolve_action_cwd,
    sanitize_json_for_prompt, validate_ai_result_target, validate_artifact_source_url,
    validate_bus_publish_topic, ActionSpec, AffectedArtifactsSummary, AiResultTarget,
    ArtifactAcpFeedbackProposal, ArtifactLiveProposal, ArtifactLiveStatus, CascadeArtifactsPolicy,
    RendererKind, ResolvedArtifactAcpFeedback, WidgetArtifactKind, WidgetArtifactMeta,
    WidgetConfigFieldI18n, WidgetLocaleBundle, WidgetManifest, WidgetNotificationPresetI18n,
    WidgetPermissions, WidgetSize, ARTIFACT_FEEDBACK_RULE_ID_PREFIX,
    DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC, MAX_ACP_FEEDBACK_RULES_PER_ARTIFACT,
};
pub use notifications::*;
pub use package::{
    scan_sandbox_code, ArtifactFileExportResult, ArtifactReloadStatus, ArtifactSourceReloadResult,
    BusEvent, SandboxContextRequest, SandboxContextResult, SandboxVerifyRequest,
    WidgetConfigRecord, WidgetPackage, WidgetStateRecord, WidgetVerifyResult, MAX_PACKAGE_BYTES,
};
pub use resolvers::*;
pub use rich_history::*;
pub use search::*;
pub use sketch::*;
pub use sketch_check::*;
pub use sources::{
    extract_host_authority, is_cloud_metadata_host, is_forbidden_shell, validate_local_command,
    validate_url_against_allowed_hosts, validate_url_against_permissions, DataSourceSpec,
    CLOUD_METADATA_HOST, DEFAULT_AGENT_STALE_TTL_SEC, DEFAULT_HUB_ANALYTICS_INTERVAL_SEC,
    DEFAULT_HUB_ANALYTICS_WINDOW_HOURS, DEFAULT_LOCAL_COMMAND_TIMEOUT_SEC,
    HUB_ANALYTICS_DEFAULT_TOPIC, MAX_HUB_ANALYTICS_WINDOW_DAYS, MAX_HUB_ANALYTICS_WINDOW_HOURS,
    MAX_LOCAL_COMMAND_TIMEOUT_SEC, MIN_AGENT_MONITOR_INTERVAL_MS, MIN_HUB_ANALYTICS_INTERVAL_SEC,
    MIN_HUB_ANALYTICS_WINDOW_HOURS, SUPPORTED_AGENT_MONITOR_ENGINES,
};

pub(crate) fn default_true() -> bool {
    true
}

pub(crate) fn is_false(value: &bool) -> bool {
    !*value
}
