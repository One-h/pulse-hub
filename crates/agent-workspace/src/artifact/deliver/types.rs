use crate::artifact::content::FlowBlockSummary;
use hub_contracts::artifact::{ArtifactLiveStatus, WidgetArtifactKind};
use hub_contracts::canvas::{CanvasLayoutItem, RenderedBox};
use serde_json::Value;
use widget_pkg::ArtifactLiveProposal;

/// Strongly typed request for [`super::DeliverService::deliver`].
#[derive(Debug, Clone)]
pub struct DeliverRequest {
    pub artifact_id: String,
    pub kind: WidgetArtifactKind,
    pub title: String,
    pub content: Option<Value>,
    pub source_session_id: Option<String>,
    pub canvas_id: Option<String>,
    pub summary: Option<String>,
    pub note: Option<String>,
    pub source_url: Option<String>,
    pub source_path: Option<String>,
    pub live_proposal: Option<ArtifactLiveProposal>,
    pub schedule_id: Option<String>,
    pub series_key: Option<String>,
    pub w: Option<u32>,
    pub h: Option<u32>,
    pub caller_session_id: Option<String>,
    pub caller_is_observer: bool,
}

/// Outcome returned by [`super::DeliverService::deliver`].
#[derive(Debug, Clone)]
pub struct DeliverOutcome {
    pub widget_id: String,
    pub artifact_id: String,
    pub title: String,
    pub kind: WidgetArtifactKind,
    pub version: u32,
    pub source_session_id: Option<String>,
    pub canvas_id: String,
    pub updated: bool,
    pub live_status: ArtifactLiveStatus,
    pub has_live_proposal: bool,
    pub permission_reset: bool,
    pub reply_hint: String,
    pub layout: CanvasLayoutItem,
    pub rendered_box: RenderedBox,
    pub source_path: Option<String>,
    pub source_mtime_ms: Option<i64>,
    pub source_hash: Option<String>,
    pub source_managed: Option<bool>,
    pub step_seq: Option<u64>,
    pub series_key: Option<String>,
    pub schedule_id: Option<String>,
    pub series_snapshot_count: Option<usize>,
    pub sketch_block_ids: Vec<String>,
    pub flow_block_ids: Vec<String>,
    pub flow_blocks: Vec<FlowBlockSummary>,
    pub layout_warnings: Vec<String>,
}

/// Strongly typed request for [`super::DeliverService::patch_rich`].
#[derive(Debug, Clone)]
pub struct RichPatchRequest {
    pub artifact_id: String,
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
    pub ops: Vec<Value>,
}

/// Outcome returned by [`super::DeliverService::patch_rich`] (and [`crate::services::RichService::patch`]).
#[derive(Debug, Clone)]
pub struct RichPatchOutcome {
    pub widget_id: String,
    pub artifact_id: String,
    pub title: String,
    pub version: u32,
    pub step_seq: u64,
    pub updated_at: i64,
    pub applied_ops: usize,
    pub block_count: usize,
    pub reply_hint: String,
    pub touched_sketch_ids: Vec<String>,
    pub touched_flow_ids: Vec<String>,
    pub flow_blocks: Vec<FlowBlockSummary>,
    pub layout_warnings: Vec<String>,
}
