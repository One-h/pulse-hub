mod attachments;
mod client;
mod host;
mod live_state;
mod permissions;
mod pool;
mod prompts;
mod protocol;
mod service;
mod session;
mod types;

pub use attachments::{
    build_acp_prompt_content_blocks, decode_base64, detect_safe_raster_image_mime, encode_base64,
    extract_raster_image_dimensions, parse_prompt_capabilities, prepare_attachment_from_local_path,
    read_managed_image_preview_data_url, remove_managed_session_attachments,
    sanitize_managed_segment, save_managed_attachment_bytes, BuiltAcpPromptBlocks,
};
pub use client::AcpClient;
pub use host::{resolve_shared_host_base_cwd, AcpEngineHost, AcpEngineHostPool, AcpHostKey};
pub use live_state::{AcpLiveSessionMeta, AcpLiveStore, AcpPermissionDelta, AcpToolCallDelta};
pub use permissions::{permission_mode_for_acp_mode_id, resolve_acp_mode_id_for_permission};
pub use pool::{
    build_existing_artifacts_summary_for_session, canonical_observer_board_artifact_id,
    canonical_observer_graph_artifact_id, format_observer_delta_entries,
    format_observer_delta_entries_with_budget, shorten_head_tail, AcpSessionPool,
    McpDeliveredInstructionsSnapshot, AUTO_RESUME_DISPATCH_KIND, MAX_AUTO_RESUME_ATTEMPTS,
    MAX_OBSERVER_DELTA_CHARS, OBSERVER_ROTATION_CHAR_THRESHOLD,
};
pub(crate) use pool::{
    collect_sketch_summary_tags_recursive, collect_top_level_fade_summary, OBSERVER_DELIVER_AUTHOR,
};
pub use prompts::{
    build_acp_auto_deliver_delta_prompt, build_acp_auto_deliver_delta_prompt_for_locale,
    build_acp_context_delta_prompt_for_locale, build_acp_context_prompt_for_session_for_locale,
    build_acp_context_prompt_with_options, build_acp_context_prompt_with_options_for_locale,
    build_acp_initial_wire_prompt, build_acp_initial_wire_prompt_for_session_for_locale,
    build_acp_initial_wire_prompt_with_options,
    build_acp_initial_wire_prompt_with_options_for_locale, build_acp_locale_change_notice,
    build_acp_locale_delta_prompt, build_auto_deliver_artifacts_disabled_notice,
    build_auto_deliver_artifacts_guidance, build_auto_deliver_artifacts_guidance_for_locale,
    build_auto_deliver_artifacts_guidance_with_observer_for_locale, build_auto_resume_prompt,
    build_compact_acp_context_prompt_for_locale, build_compact_acp_initial_wire_prompt_for_locale,
    build_default_acp_context_prompt, build_default_acp_context_prompt_for_locale,
    build_mcp_external_instructions, build_mcp_generic_instructions,
    build_mcp_observer_instructions, build_mcp_session_instructions,
    build_observer_incremental_prompt, build_observer_system_prompt, build_restored_context_prompt,
    extract_structured_json, run_acp_prompt_once, strip_injected_acp_prompt_context,
    summarize_acp_preview, AcpContextDeltaFlags, AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE,
};
pub use protocol::{
    detect_available_agents, extract_session_title_from_value, infer_acp_engine,
    infer_turn_finished_status, parse_thought_level_snapshot, resolve_agent_command_for_engine,
    resolve_command_path, sanitize_acp_session_title, ParsedThoughtLevelSnapshot,
};
pub use service::{
    default_acp_cwd, normalize_cwd_for_history, record_recent_cwd_list, remove_recent_cwd_list,
    resolve_acp_cwd, AcpArchiveBatchParams, AcpArchiveOutcome, AcpArchiveSessionParams,
    AcpConnectSessionParams, AcpCreateSessionParams, AcpDeleteOutcome, AcpDeleteSessionParams,
    AcpListForMcpParams, AcpReadForMcpParams, AcpRestoreSessionParams, AcpSessionError,
    AcpSessionService, AcpSessionStatusSnapshot, AcpUpdateSessionLayoutParams, MergedAcpSession,
};
pub use session::AcpSessionClient;
pub use types::{
    derive_default_acp_title, extract_cwd_basename, AcpAgentConfig, AcpAutoResumeCandidate,
    AcpClientOptions, AcpDrawerEnsureParams, AcpError, AcpModeOption, AcpPromptRunOutput,
    AcpRunOutcome, AcpSessionCapabilitiesSnapshot, AcpSessionConfigPatch, AcpSessionSpec,
    AcpSessionStatusInfo, AcpSpawnParams, ACP_DRAWER_SESSION_ID,
    MCP_OBSERVER_TARGET_SESSION_ID_HEADER, MCP_ROLE_HEADER, MCP_ROLE_OBSERVER,
    MCP_SESSION_ID_HEADER,
};
