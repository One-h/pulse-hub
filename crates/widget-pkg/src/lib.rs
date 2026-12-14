pub mod config;
pub mod error;
pub mod layout;
pub mod manifest;
pub mod package;
pub mod resolvers;
pub mod sources;

pub use config::{
    collect_source_config_keys, is_color_config_field, is_safe_css_color, is_secret_config_field,
    is_valid_config_key, is_valid_secret_key, missing_required_config_keys,
    parse_hub_analytics_window_value, parse_template_tokens, resolve_command_args,
    resolve_command_args_with_vars, resolve_effective_config, resolve_hub_analytics_canvas_id,
    resolve_hub_analytics_window_hours, resolve_source_interval_sec, resolve_source_url,
    resolve_source_url_with_vars, validate_config_schema_definition, validate_config_values,
    validate_single_config_template, validate_source_interval_spec,
    validate_url_template_against_permissions, IntervalSpec, TemplateToken, TemplateVarScope,
    WindowSpec,
};
pub use error::WidgetPkgError;
pub use layout::{compute_card_chrome, compute_rendered_box, compute_rendered_layout_entry};
pub use manifest::{
    artifact_feedback_rule_id, build_widget_context_summary, ensure_template_forbids_secrets,
    format_scalar_or_json, is_artifact_feedback_rule_for_widget, is_artifact_feedback_rule_id,
    resolve_non_secret_config_string, sanitize_json_for_prompt, validate_ai_result_target,
    validate_bus_publish_topic, ActionSpec, AiResultTarget, ArtifactAcpFeedbackProposal,
    ArtifactLiveProposal, RendererKind, ResolvedArtifactAcpFeedback, WidgetArtifactMeta,
    WidgetConfigFieldI18n, WidgetLocaleBundle, WidgetManifest, WidgetNotificationPresetI18n,
    WidgetPermissions, WidgetSize, ARTIFACT_FEEDBACK_RULE_ID_PREFIX, DANGEROUS_STATE_SEGMENTS,
    DEFAULT_ACP_FEEDBACK_COOLDOWN_SEC, MAX_ACP_FEEDBACK_RULES_PER_ARTIFACT,
};
pub use package::{
    scan_sandbox_code, ArtifactSourceReloadResult, SandboxVerifyRequest, WidgetBundle,
    WidgetPackage, MAX_PACKAGE_BYTES,
};
pub use resolvers::{
    collect_template_resolver_ids, collect_template_shared_resolver_ids, collect_value_config_keys,
    collect_value_resolver_ids, collect_value_secret_names, collect_value_shared_resolver_ids,
    is_valid_resolver_ident, lookup_json_path, parse_invalidation_target,
    rewrite_template_resolver_to_shared, rewrite_value_resolver_to_shared,
    validate_allowed_target_hosts, validate_http_body_and_content_type, validate_http_method,
    validate_invalidate_on, validate_json_path, validate_resolvers, value_contains_secret_template,
    visit_value_template_tokens, HttpContentType, JsonPathEqualsCondition,
    PromoteWidgetResolverResult, ResolverExtractSource, ResolverExtractSpec,
    ResolverInvalidationRule, ResolverSpec, ResolverStepKind, ResolverStepSpec, ResolverVarCatalog,
    SharedResolverRuntimeStatus, SharedResolverSpec, SharedResolverSummary,
    SharedResolverTestResult, SharedResolverTestVarPreview, DEFAULT_RESOLVER_CACHE_TTL_SEC,
    DEFAULT_RESOLVER_FAILURE_THRESHOLD, MAX_RESOLVERS_PER_WIDGET, MAX_RESOLVER_EXTRACT_ITEMS,
    MAX_RESOLVER_STEPS,
};
pub use sources::{
    extract_host_authority, is_forbidden_shell, validate_local_command,
    validate_url_against_allowed_hosts, validate_url_against_permissions, DataSourceSpec,
    DEFAULT_AGENT_STALE_TTL_SEC, DEFAULT_HUB_ANALYTICS_INTERVAL_SEC,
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
