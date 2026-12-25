pub mod analytics;
pub mod artifact;
pub mod canvas_context;
pub mod container;
pub mod deliver;
pub mod graph;
pub mod quick_capture;
pub mod rich;
pub mod search;
pub mod widget_ai_action;

pub use analytics::AnalyticsService;
pub use artifact::{default_artifact_export_filename, ArtifactService, PreparedArtifactExport};
pub use canvas_context::{
    build_canvas_context_summary, build_widget_context_detail, resolve_target_canvas,
    resolve_target_canvas_for_caller, ContextEvaluator, WsContextEvaluator,
};
pub use container::Services;
pub use deliver::{
    DeliverOutcome, DeliverRequest, DeliverService, RichPatchOutcome, RichPatchRequest,
};
pub use graph::{
    fork_artifact_graph, load_graph_snapshot_via_ops, project_graph_at_step_via_ops,
    resolve_graph_artifact_widget, ArtifactGraphForkParams, GraphMcpReadOutcome, GraphPatchInput,
    GraphPatchOutcome, GraphService,
};
pub use quick_capture::{
    compose_quick_capture_prompt, derive_quick_capture_title, sanitize_clipboard_text_preview,
    QuickCaptureError, QuickCaptureService, QUICK_CAPTURE_ATTACHMENT_SCOPE,
};
pub use rich::{resolve_rich_artifact_widget, RichPatchInput, RichService};
pub use search::SearchService;
pub use widget_ai_action::{
    render_ai_prompt_template, AdoptWidgetAiActionInput, StartWidgetAiActionInput,
    WidgetAiActionService,
};
