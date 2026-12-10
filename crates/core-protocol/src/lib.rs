pub mod acp;
pub mod layout;
pub mod mcp;

pub use acp::{
    build_acp_auto_deliver_delta_prompt, build_acp_auto_deliver_delta_prompt_for_locale,
    build_acp_context_delta_prompt_for_locale, build_acp_context_prompt_for_session_for_locale,
    build_acp_context_prompt_with_options, build_acp_context_prompt_with_options_for_locale,
    build_acp_initial_wire_prompt, build_acp_initial_wire_prompt_for_session_for_locale,
    build_acp_initial_wire_prompt_with_options,
    build_acp_initial_wire_prompt_with_options_for_locale, build_acp_locale_change_notice,
    build_acp_locale_delta_prompt, build_acp_prompt_content_blocks,
    build_auto_deliver_artifacts_disabled_notice, build_auto_deliver_artifacts_guidance,
    build_auto_deliver_artifacts_guidance_for_locale,
    build_auto_deliver_artifacts_guidance_with_observer_for_locale, build_auto_resume_prompt,
    build_compact_acp_context_prompt_for_locale, build_compact_acp_initial_wire_prompt_for_locale,
    build_default_acp_context_prompt, build_default_acp_context_prompt_for_locale,
    build_mcp_external_instructions, build_mcp_generic_instructions,
    build_mcp_observer_instructions, build_mcp_session_instructions,
    build_observer_incremental_prompt, build_observer_system_prompt, build_restored_context_prompt,
    decode_base64, detect_available_agents, detect_safe_raster_image_mime, encode_base64,
    extract_raster_image_dimensions, extract_session_title_from_value, extract_structured_json,
    infer_acp_engine, infer_turn_finished_status, parse_prompt_capabilities,
    parse_thought_level_snapshot, permission_mode_for_acp_mode_id,
    prepare_attachment_from_local_path, read_managed_image_preview_data_url,
    remove_managed_session_attachments, resolve_acp_mode_id_for_permission,
    resolve_agent_command_for_engine, resolve_command_path, resolve_shared_host_base_cwd,
    run_acp_prompt_once, sanitize_acp_session_title, sanitize_managed_segment,
    save_managed_attachment_bytes, AcpAgentConfig, AcpAutoResumeCandidate, AcpAutoResumeNotice,
    AcpCancelOutcome, AcpClient, AcpClientOptions, AcpContextDeltaFlags, AcpDrawerEnsureParams,
    AcpEngineCapabilitiesProbe, AcpEngineHost, AcpEngineHostPool, AcpError, AcpEvent, AcpHostKey,
    AcpModeOption, AcpModelSetResult, AcpObserverSessionStatusSnapshot, AcpPromptRunOutput,
    AcpQueuedPromptItem, AcpRunOutcome, AcpSendOutcome, AcpSessionCapabilitiesSnapshot,
    AcpSessionClient, AcpSessionConfigPatch, AcpSessionEvent, AcpSessionPool, AcpSessionSpec,
    AcpSessionStatusInfo, AcpSessionTimelineSnapshot, AcpSpawnLayout, AcpSpawnOutcome,
    AcpSpawnParams, AcpTimelineItemRecord, BuiltAcpPromptBlocks, DetectedAcpAgent,
    McpDeliveredInstructionsSnapshot, ParsedThoughtLevelSnapshot, ACP_DRAWER_SESSION_ID,
    AUTO_DELIVER_ARTIFACTS_DISABLED_NOTICE, AUTO_RESUME_DISPATCH_KIND, MAX_AUTO_RESUME_ATTEMPTS,
};
pub use layout::{
    compute_acp_card_chrome, compute_acp_card_rendered_box, compute_auto_layout,
    compute_auto_layout_for_canvas, compute_auto_layout_for_layouts, compute_card_chrome,
    compute_rendered_box, compute_rendered_layout_entry, compute_restore_artifact_layout,
    find_non_overlapping_card_slot, find_non_overlapping_child_card_slot, AutoLayoutOutcome,
    AutoLayoutStrategy, CanvasGeometry, CardChromeMetrics, ChildSlotParentAnchor, RenderedBox,
    RenderedLayoutEntry,
};
pub use mcp::{
    build_canvas_deliver_reply_hint, build_canvas_rich_patch_reply_hint, build_mcp_router,
    fork_artifact_graph, resolve_graph_artifact_widget, resolve_rich_artifact_widget,
    ArtifactGraphForkParams, ContextEvaluator, JsonRpcRequest, JsonRpcResponse, McpCallerRole,
    McpError, McpRequestContext, McpServer, SandboxVerifier, MCP_OBSERVER_TARGET_SESSION_ID_HEADER,
    MCP_ROLE_HEADER, MCP_ROLE_OBSERVER, MCP_SESSION_ID_HEADER, OBSERVER_ALLOWED_MCP_TOOLS,
};
