mod client;
mod permissions;
mod pool;
mod prompts;
mod protocol;
mod types;

pub use client::AcpClient;
pub use permissions::{permission_mode_for_acp_mode_id, resolve_acp_mode_id_for_permission};
pub use pool::{AcpSessionPool, AUTO_RESUME_DISPATCH_KIND, MAX_AUTO_RESUME_ATTEMPTS};
pub use prompts::{
    build_acp_initial_wire_prompt, build_auto_resume_prompt, build_default_acp_context_prompt,
    build_restored_context_prompt, extract_structured_json, run_acp_prompt_once,
};
pub use protocol::{
    detect_available_agents, infer_acp_engine, infer_turn_finished_status,
    parse_thought_level_snapshot, resolve_agent_command_for_engine, resolve_command_path,
    ParsedThoughtLevelSnapshot,
};
pub use types::{
    AcpAgentConfig, AcpAutoResumeCandidate, AcpAutoResumeNotice, AcpCancelOutcome,
    AcpClientOptions, AcpDrawerEnsureParams, AcpError, AcpEvent, AcpModeOption, AcpModelSetResult,
    AcpPromptRunOutput, AcpQueuedPromptItem, AcpRunOutcome, AcpSendOutcome,
    AcpSessionCapabilitiesSnapshot, AcpSessionConfigPatch, AcpSessionEvent, AcpSessionSpec,
    AcpSessionStatusInfo, AcpSessionTimelineSnapshot, AcpSpawnLayout, AcpSpawnOutcome,
    AcpSpawnParams, AcpTimelineItemRecord, DetectedAcpAgent, ACP_DRAWER_SESSION_ID,
};
