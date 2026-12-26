mod helpers;
pub mod rich_patch;
pub mod types;

pub use rich_patch::resolve_rich_artifact_widget;
pub use types::{DeliverOutcome, DeliverRequest, RichPatchOutcome, RichPatchRequest};

use crate::acp::{AcpSessionPool, ACP_DRAWER_SESSION_ID, OBSERVER_DELIVER_AUTHOR};
use crate::artifact::content::{
    build_canvas_deliver_reply_hint, build_html_view_and_state, build_markdown_state,
    build_pr_state, build_rich_state, collect_flow_block_ids, collect_flow_block_summaries,
    collect_sketch_block_ids, collect_sketch_layout_warnings_in_blocks, compute_rich_step_diff,
    default_artifact_size, minimal_content_example, normalize_structured_content,
    parse_initial_graph_ops, parse_rich_blocks_lossy, sanitize_artifact_slug,
    validate_optional_trimmed_string, ARTIFACT_WIDGET_ID_PREFIX, MAX_ARTIFACT_HEIGHT,
    MAX_ARTIFACT_WIDTH, MIN_ARTIFACT_HEIGHT, MIN_ARTIFACT_WIDTH,
};
use crate::artifact::error::ArtifactServiceError;
use crate::artifact::series::extract_series_snapshot;
use crate::artifact::source::{
    managed_extension_for_kind, read_validated_artifact_source, sanitize_managed_path_segment,
    sha256_hex, write_managed_artifact_source,
};
use crate::services::GraphService;
use core_bus::{BusError, EventBus};
use helpers::{build_logic_js_for_meta, resolve_live_proposal_state, resolve_observer_artifact_id};
use hub_app::canvas_geometry::{compute_rendered_layout_entry, ARTIFACT_SOURCE_BAR_CHROME_HEIGHT};
use hub_app::{
    ArtifactSourceSync, CanvasService, CardParentAnchor, CardPlacementKind, CardPlacementRequest,
    Origin, RichStepInput, SettingsService, UpsertArtifactWidgetInput, WidgetService,
};
use hub_contracts::artifact::{validate_artifact_source_url, WidgetArtifactKind};
use hub_contracts::canvas::{CanvasInfo, CanvasLayoutItem, DEFAULT_CANVAS_ID};
use hub_contracts::events::HubWidgetUpdatedPayload;
use hub_contracts::series::{
    validate_schedule_id, validate_series_key, MAX_ARTIFACT_SERIES_SNAPSHOTS,
};
use hub_contracts::validation::contains_control_chars;
use hub_store::StateStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use widget_pkg::{RendererKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage};

/// Application service orchestrating artifact delivery (`deliver`) and incremental rich brief
/// patching (`patch_rich`).
#[derive(Clone)]
pub struct DeliverService {
    store: StateStore,
    widget_service: Arc<WidgetService>,
    canvas_service: Arc<CanvasService>,
    settings_service: Arc<SettingsService>,
    graph_service: Arc<GraphService>,
    acp_pool: Arc<AcpSessionPool>,
    artifacts_dir_override: Option<PathBuf>,
}

impl DeliverService {
    pub fn new(
        store: StateStore,
        widget_service: Arc<WidgetService>,
        canvas_service: Arc<CanvasService>,
        settings_service: Arc<SettingsService>,
        graph_service: Arc<GraphService>,
        acp_pool: Arc<AcpSessionPool>,
    ) -> Self {
        Self {
            store,
            widget_service,
            canvas_service,
            settings_service,
            graph_service,
            acp_pool,
            artifacts_dir_override: None,
        }
    }

    pub fn with_artifacts_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.artifacts_dir_override = Some(dir.into());
        self
    }

    fn artifacts_dir(&self) -> PathBuf {
        self.artifacts_dir_override
            .clone()
            .unwrap_or_else(|| self.widget_service.paths().artifacts_dir.clone())
    }

    fn resolve_target_canvas(
        &self,
        requested_canvas_id: Option<&str>,
    ) -> Result<CanvasInfo, ArtifactServiceError> {
        if let Some(raw_id) = requested_canvas_id.map(str::trim).filter(|s| !s.is_empty()) {
            return self.canvas_service.get(raw_id)?.ok_or_else(|| {
                ArtifactServiceError::InvalidInput(format!("unknown canvasId '{raw_id}'"))
            });
        }
        let settings = self.settings_service.load_desktop_settings()?;
        let preferred_id = settings.active_canvas_id.trim();
        if !preferred_id.is_empty() {
            if let Some(canvas) = self.canvas_service.get(preferred_id)? {
                return Ok(canvas);
            }
        }
        if let Some(default_canvas) = self.canvas_service.get(DEFAULT_CANVAS_ID)? {
            return Ok(default_canvas);
        }
        Ok(CanvasInfo {
            id: DEFAULT_CANVAS_ID.into(),
            name: "默认画布".into(),
            sort_order: 0,
        })
    }

    fn resolve_delivery_canvas(
        &self,
        explicit_canvas_id: Option<&str>,
        source_session_id: Option<&str>,
    ) -> Result<CanvasInfo, ArtifactServiceError> {
        if let Some(cid) = explicit_canvas_id {
            return self.resolve_target_canvas(Some(cid));
        }
        if let Some(sid) = source_session_id {
            if sid == ACP_DRAWER_SESSION_ID {
                return self.resolve_target_canvas(None);
            }
            if let Some(live) = self.acp_pool.acp_state().get_live_session(sid) {
                if let Some(session_canvas) = self.canvas_service.get(&live.canvas_id)? {
                    return Ok(session_canvas);
                }
                return self.resolve_target_canvas(None);
            }
            if let Some(session_rec) = self.store.get_acp_session_with_timeline_limit(sid, 10)? {
                if let Some(session_canvas) = self.canvas_service.get(&session_rec.canvas_id)? {
                    return Ok(session_canvas);
                }
                return self.resolve_target_canvas(None);
            }
        }
        self.resolve_target_canvas(None)
    }

    pub fn deliver(
        &self,
        req: DeliverRequest,
        origin: Origin,
    ) -> Result<DeliverOutcome, ArtifactServiceError> {
        let raw_artifact_id = req.artifact_id.trim();
        if raw_artifact_id.is_empty() {
            return Err(ArtifactServiceError::InvalidInput(
                "missing 'artifactId'".into(),
            ));
        }
        let raw_sanitized_slug = sanitize_artifact_slug(raw_artifact_id)?;

        let title = req.title.trim();
        if title.is_empty() {
            return Err(ArtifactServiceError::InvalidInput("missing 'title'".into()));
        }
        if contains_control_chars(title) || title.len() > 200 {
            return Err(ArtifactServiceError::InvalidInput(
                "invalid 'title' (must be <= 200 chars with no control characters)".into(),
            ));
        }

        let explicit_source_path =
            validate_optional_trimmed_string(req.source_path.as_deref(), "sourcePath", 1024)?;

        let kind = req.kind;
        let fallback_empty_graph = json!({});
        let (normalized_content, loaded_file_meta, content_was_explicit) = match req
            .content
            .as_ref()
            .filter(|v| !v.is_null())
        {
            Some(raw_content) => (normalize_structured_content(kind, raw_content)?, None, true),
            None if kind == WidgetArtifactKind::Graph => (fallback_empty_graph, None, false),
            None if matches!(
                kind,
                WidgetArtifactKind::Markdown | WidgetArtifactKind::Html
            ) =>
            {
                let Some(ref raw_path) = explicit_source_path else {
                    return Err(ArtifactServiceError::InvalidInput(format!(
                            "missing 'content' (or 'sourcePath') for kind '{}'. Minimal valid example: {}",
                            kind.as_str(),
                            minimal_content_example(kind)
                        )));
                };
                let read =
                    read_validated_artifact_source(kind, raw_path).map_err(|err| match err {
                        BusError::InvalidArtifactSource(msg) => {
                            ArtifactServiceError::InvalidInput(msg)
                        }
                        other => ArtifactServiceError::Bus(other),
                    })?;
                let text = read.content.clone();
                (Value::String(text), Some(read), false)
            }
            None => {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "missing 'content' for kind '{}'. Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
        };
        let content = &normalized_content;

        let explicit_source_session_id = validate_optional_trimmed_string(
            req.source_session_id.as_deref(),
            "sourceSessionId",
            128,
        )?;
        let explicit_canvas_id =
            validate_optional_trimmed_string(req.canvas_id.as_deref(), "canvasId", 128)?;
        let summary = validate_optional_trimmed_string(req.summary.as_deref(), "summary", 400)?;
        let explicit_rich_note = if kind == WidgetArtifactKind::Rich {
            match validate_optional_trimmed_string(
                req.note.as_deref(),
                "note",
                hub_contracts::rich::MAX_RICH_NOTE_LEN,
            )? {
                Some(n) => Some(n),
                None => match content.get("note") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(ref raw)) => {
                        hub_contracts::rich::validate_rich_step_note(Some(raw))?
                    }
                    Some(_) => {
                        return Err(ArtifactServiceError::InvalidInput(
                            "'content.note' must be a string".into(),
                        ));
                    }
                },
            }
        } else {
            None
        };
        let rich_step_note = explicit_rich_note.or_else(|| summary.clone());
        let explicit_source_url =
            match validate_optional_trimmed_string(req.source_url.as_deref(), "sourceUrl", 2048)? {
                Some(raw) => Some(validate_artifact_source_url(&raw)?),
                None => None,
            };
        let explicit_schedule_id = match req
            .schedule_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => Some(validate_schedule_id(raw)?),
            None => None,
        };
        let explicit_series_key = match req
            .series_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => Some(validate_series_key(raw)?),
            None => None,
        };
        let requested_w = req
            .w
            .map(|v| v.clamp(MIN_ARTIFACT_WIDTH, MAX_ARTIFACT_WIDTH));
        let requested_h = req
            .h
            .map(|v| v.clamp(MIN_ARTIFACT_HEIGHT, MAX_ARTIFACT_HEIGHT));

        let explicit_live_proposal = match req.live_proposal {
            Some(proposal) => {
                // Strict widget-pkg static validation before anything touches SQLite or EventBus.
                proposal.validate(&json!({}))?;
                Some(proposal)
            }
            None => None,
        };

        let is_observer_caller = req.caller_is_observer;
        let effective_artifact_id = if is_observer_caller {
            let obs_sid = req.caller_session_id.as_deref().ok_or_else(|| {
                ArtifactServiceError::InvalidInput(
                    "observer request missing caller sessionId".into(),
                )
            })?;
            resolve_observer_artifact_id(
                &self.widget_service,
                obs_sid,
                kind,
                raw_artifact_id,
                &raw_sanitized_slug,
            )?
        } else {
            raw_artifact_id.to_string()
        };
        let sanitized_slug = sanitize_artifact_slug(&effective_artifact_id)?;
        let widget_id = format!("{ARTIFACT_WIDGET_ID_PREFIX}{sanitized_slug}");

        let existing_widget = self.widget_service.get(&widget_id)?;
        let updated = existing_widget.is_some();
        let next_version = existing_widget
            .as_ref()
            .and_then(|pkg| pkg.manifest.artifact.as_ref())
            .map_or(1, |meta| meta.version.saturating_add(1));
        let resolved_schedule_id = explicit_schedule_id.or_else(|| {
            existing_widget
                .as_ref()
                .and_then(|pkg| pkg.manifest.artifact.as_ref())
                .and_then(|meta| meta.schedule_id.clone())
        });
        let resolved_series_key = explicit_series_key.or_else(|| {
            existing_widget
                .as_ref()
                .and_then(|pkg| pkg.manifest.artifact.as_ref())
                .and_then(|meta| meta.series_key.clone())
        });

        let source_session_id = if is_observer_caller {
            let target_sid = req.caller_session_id.clone();
            if let Some(existing_owner) = existing_widget
                .as_ref()
                .and_then(|pkg| pkg.manifest.artifact.as_ref())
                .and_then(|meta| meta.source_session_id.as_deref())
            {
                if target_sid.as_deref() != Some(existing_owner) {
                    return Err(ArtifactServiceError::ObserverForbidden(format!(
                        "canvas_deliver: artifact '{effective_artifact_id}' belongs to another session"
                    )));
                }
            }
            target_sid
        } else {
            explicit_source_session_id
                .or_else(|| {
                    existing_widget
                        .as_ref()
                        .and_then(|pkg| pkg.manifest.artifact.as_ref())
                        .and_then(|meta| meta.source_session_id.clone())
                })
                .or_else(|| req.caller_session_id.clone())
        };

        let target_canvas = self
            .resolve_delivery_canvas(explicit_canvas_id.as_deref(), source_session_id.as_deref())?;

        let (
            source_path,
            source_mtime_ms,
            source_hash,
            source_managed,
            pending_managed_write_content,
        ) = if let Some(ref read) = loaded_file_meta {
            (
                Some(read.path.clone()),
                Some(read.mtime_ms),
                Some(read.hash.clone()),
                Some(false),
                None,
            )
        } else if matches!(
            kind,
            WidgetArtifactKind::Markdown | WidgetArtifactKind::Html
        ) {
            if let Some(ref raw_path) = explicit_source_path {
                // Backward compatibility: caller supplied both content and sourcePath (do not overwrite external file).
                let text = content.as_str().unwrap_or_default();
                let (mtime_ms, hash) = if std::path::Path::new(raw_path).is_absolute() {
                    match read_validated_artifact_source(kind, raw_path) {
                        Ok(read) if read.content == text => (Some(read.mtime_ms), Some(read.hash)),
                        _ => (None, None),
                    }
                } else {
                    (None, None)
                };
                (Some(raw_path.clone()), mtime_ms, hash, Some(false), None)
            } else if content_was_explicit {
                let text = content
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        ArtifactServiceError::InvalidInput(format!(
                            "content for kind '{}' must be a non-empty string. Minimal valid example: {}",
                            kind.as_str(),
                            minimal_content_example(kind)
                        ))
                    })?;
                let ext = managed_extension_for_kind(kind)
                    .map_err(|e| ArtifactServiceError::InvalidInput(e.to_string()))?;
                let safe_canvas = sanitize_managed_path_segment(&target_canvas.id, "default");
                let safe_slug = sanitize_managed_path_segment(&sanitized_slug, "artifact");
                let planned_path = self
                    .artifacts_dir()
                    .join(&safe_canvas)
                    .join(format!("{safe_slug}.{ext}"));
                let planned_hash = sha256_hex(text.as_bytes());
                (
                    Some(planned_path.to_string_lossy().to_string()),
                    None,
                    Some(planned_hash),
                    Some(true),
                    Some(text.to_string()),
                )
            } else {
                (None, None, None, None, None)
            }
        } else {
            (explicit_source_path, None, None, None, None)
        };

        let (default_w, default_h) = default_artifact_size(kind);
        let init_w = requested_w.unwrap_or(default_w);
        let init_h = requested_h.unwrap_or(default_h);

        let now_ms = EventBus::now_ms();
        let (renderer, view_js, view_html, initial_state, resolved_source_url, pending_graph_ops) =
            match kind {
                WidgetArtifactKind::Markdown => {
                    let state = build_markdown_state(title, content, summary.as_deref())?;
                    (
                        RendererKind::Schema,
                        "export function render() { return false; }".to_string(),
                        None,
                        state,
                        explicit_source_url,
                        None,
                    )
                }
                WidgetArtifactKind::Html => {
                    let (html, state) = build_html_view_and_state(
                        title,
                        &effective_artifact_id,
                        next_version,
                        content,
                        summary.as_deref(),
                        explicit_source_url.as_deref(),
                        source_path.as_deref(),
                    )?;
                    (
                        RendererKind::HtmlSandbox,
                        String::new(),
                        Some(html),
                        state,
                        explicit_source_url,
                        None,
                    )
                }
                WidgetArtifactKind::Pr => {
                    let (state, pr_url) = build_pr_state(
                        title,
                        content,
                        summary.as_deref(),
                        explicit_source_url.as_deref(),
                    )?;
                    (
                        RendererKind::Schema,
                        "export function render() { return false; }".to_string(),
                        None,
                        state,
                        explicit_source_url.or(pr_url),
                        None,
                    )
                }
                WidgetArtifactKind::Rich => {
                    let state = build_rich_state(
                        title,
                        content,
                        summary.as_deref(),
                        source_path.as_deref(),
                    )?;
                    (
                        RendererKind::Schema,
                        "export function render() { return false; }".to_string(),
                        None,
                        state,
                        explicit_source_url,
                        None,
                    )
                }
                WidgetArtifactKind::Graph => {
                    let initial_ops = parse_initial_graph_ops(content)?;
                    (
                        RendererKind::Schema,
                        "export function render() { return false; }".to_string(),
                        None,
                        json!({}),
                        explicit_source_url,
                        Some(initial_ops),
                    )
                }
            };

        let live_state = resolve_live_proposal_state(
            existing_widget.as_ref(),
            explicit_live_proposal,
            source_session_id.as_deref(),
        );
        let permission_reset = live_state.permission_reset;
        let should_schedule_sources = live_state.should_schedule_sources;

        let mut artifact_meta = WidgetArtifactMeta {
            kind,
            source_session_id: source_session_id.clone(),
            artifact_id: effective_artifact_id.clone(),
            version: next_version,
            source_url: resolved_source_url,
            source_path,
            source_mtime_ms,
            source_hash,
            source_managed,
            live_proposal: live_state.live_proposal,
            live_status: live_state.live_status,
            archived_at: None,
            archived_from_canvas_id: None,
            schedule_id: resolved_schedule_id.clone(),
            series_key: resolved_series_key.clone(),
        };

        let logic_js = build_logic_js_for_meta(&artifact_meta, title, summary.as_deref())?;
        let manifest = WidgetManifest {
            schema_version: "1.0".into(),
            id: widget_id.clone(),
            name: title.to_string(),
            version: format!("0.{next_version}.0"),
            author: if is_observer_caller {
                OBSERVER_DELIVER_AUTHOR.into()
            } else {
                "acp:canvas_deliver".into()
            },
            renderer,
            default_size: widget_pkg::WidgetSize {
                w: init_w,
                h: init_h,
            },
            topics: live_state.topics,
            sources: live_state.sources,
            resolvers: live_state.resolvers,
            permissions: live_state.permissions,
            config_schema: json!({}),
            actions: live_state.actions,
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: Some(artifact_meta.clone()),
        };

        let mut pkg = WidgetPackage {
            manifest,
            logic_js: Some(logic_js),
            view_js,
            view_html,
        };

        // Strict parity: 100% identical widget-pkg validation & static sandbox scan.
        pkg.validate()?;

        // Persist managed artifact file only after strict package/sandbox validation succeeds.
        if let Some(ref managed_text) = pending_managed_write_content {
            let written = write_managed_artifact_source(
                &self.artifacts_dir(),
                &target_canvas.id,
                &sanitized_slug,
                kind,
                managed_text,
            )
            .map_err(|err| match err {
                BusError::InvalidArtifactSource(msg) => ArtifactServiceError::InvalidInput(msg),
                other => ArtifactServiceError::Bus(other),
            })?;
            artifact_meta.source_path = Some(written.path);
            artifact_meta.source_mtime_ms = Some(written.mtime_ms);
            artifact_meta.source_hash = Some(written.hash);
            artifact_meta.source_managed = Some(true);
            pkg.manifest.artifact = Some(artifact_meta.clone());
            pkg.logic_js = Some(build_logic_js_for_meta(
                &artifact_meta,
                title,
                summary.as_deref(),
            )?);
            pkg.validate()?;
        }

        let existing_layouts = self
            .canvas_service
            .list_layouts_for_canvas(&target_canvas.id)?;
        let existing_layout = existing_layouts
            .iter()
            .find(|item| item.widget_id == widget_id)
            .cloned();

        let layout_item = if let Some(mut preserved) = existing_layout {
            preserved.visible = true;
            preserved
        } else {
            let placement = self.canvas_service.place_card(
                &target_canvas.id,
                CardPlacementRequest {
                    kind: CardPlacementKind::Artifact,
                    size: (init_w, init_h),
                    parent_anchor: source_session_id.as_ref().map(|sid| {
                        CardParentAnchor::Session {
                            session_id: sid.clone(),
                        }
                    }),
                    pinned: false,
                    extra_chrome_height: Some(ARTIFACT_SOURCE_BAR_CHROME_HEIGHT),
                    exclude_widget_id: None,
                    ..Default::default()
                },
            )?;

            CanvasLayoutItem {
                canvas_id: placement.canvas_id,
                widget_id: widget_id.clone(),
                x: placement.x,
                y: placement.y,
                w: placement.w,
                h: placement.h,
                visible: true,
                z_index: placement.z_index,
                pinned: placement.pinned,
            }
        };

        let (final_state, layout_warnings) = if let Some(initial_ops) = pending_graph_ops {
            let actor = match source_session_id.as_deref() {
                Some(sid) => self
                    .store
                    .get_acp_session_with_timeline_limit(sid, 10)?
                    .map(|rec| rec.title)
                    .or_else(|| {
                        self.acp_pool
                            .acp_state()
                            .get_live_session(sid)
                            .map(|m| m.title)
                    }),
                None => None,
            };
            let initial_note = content
                .get("note")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            self.graph_service.initialize_delivered_graph(
                &effective_artifact_id,
                source_session_id.as_deref(),
                actor.as_deref(),
                &initial_ops,
                initial_note,
                title,
                summary.as_deref(),
                pkg.manifest
                    .artifact
                    .as_ref()
                    .and_then(|a| a.source_path.as_deref()),
                now_ms,
            )?
        } else {
            let rich_blocks = parse_rich_blocks_lossy(&initial_state);
            let rich_warnings = collect_sketch_layout_warnings_in_blocks(&rich_blocks);
            (initial_state, rich_warnings)
        };

        let rendered_entry = compute_rendered_layout_entry(&layout_item, Some(&pkg));
        let has_live_proposal = artifact_meta.live_proposal.is_some();

        let effective_series_key = resolved_series_key
            .clone()
            .unwrap_or_else(|| effective_artifact_id.clone());
        let series_snapshot_count = if let Some(snapshot) = extract_series_snapshot(
            kind,
            &effective_series_key,
            &effective_artifact_id,
            &widget_id,
            resolved_schedule_id.as_deref(),
            next_version,
            title,
            summary.as_deref(),
            &final_state,
            now_ms,
        ) {
            let (_saved, count) = self
                .store
                .append_artifact_series_snapshot(&snapshot, MAX_ARTIFACT_SERIES_SNAPSHOTS)?;
            Some(count)
        } else {
            None
        };

        let widget_updated_payload = HubWidgetUpdatedPayload {
            widget_id: Some(widget_id.clone()),
            artifact_id: Some(effective_artifact_id.clone()),
            kind: Some(kind.as_str().to_string()),
            version: Some(next_version),
            source_session_id: source_session_id.clone(),
            canvas_id: Some(target_canvas.id.clone()),
            updated: Some(updated),
            live_status: Some(artifact_meta.live_status.as_str().to_string()),
            has_live_proposal: Some(has_live_proposal),
            permission_reset: Some(permission_reset),
            source_path: artifact_meta.source_path.clone(),
            source_mtime_ms: artifact_meta
                .source_path
                .as_ref()
                .and(artifact_meta.source_mtime_ms),
            source_hash: artifact_meta
                .source_path
                .as_ref()
                .and(artifact_meta.source_hash.clone()),
            source_managed: artifact_meta
                .source_path
                .as_ref()
                .and(artifact_meta.source_managed),
            series_key: series_snapshot_count
                .is_some()
                .then(|| effective_series_key.clone()),
            schedule_id: resolved_schedule_id.clone(),
            series_snapshot_count,
            ..Default::default()
        };

        let source_sync = if should_schedule_sources {
            ArtifactSourceSync::ActivateAndSyncRules
        } else {
            ArtifactSourceSync::Stop {
                disable_feedback_rules: permission_reset,
            }
        };
        let rich_step = if kind == WidgetArtifactKind::Rich {
            let prev_state = self
                .store
                .get_latest_rich_step_state(&effective_artifact_id)?;
            let diff = compute_rich_step_diff(prev_state.as_ref(), &final_state);
            Some(RichStepInput {
                artifact_id: effective_artifact_id.clone(),
                note: rich_step_note.clone(),
                added_block_ids: diff.added_block_ids,
                added_shape_ids: diff.added_shape_ids,
            })
        } else {
            None
        };
        let outcome = self
            .widget_service
            .upsert_artifact_widget(UpsertArtifactWidgetInput {
                package: pkg,
                state: Some(final_state.clone()),
                rich_step,
                layout: Some(layout_item.clone()),
                source_sync,
                now_ms: Some(now_ms),
                event_payload: widget_updated_payload,
                origin,
            })?;

        tracing::info!(
            widget_id = %widget_id,
            artifact_id = %effective_artifact_id,
            kind = %kind.as_str(),
            version = next_version,
            canvas_id = %target_canvas.id,
            updated,
            live_status = %artifact_meta.live_status.as_str(),
            permission_reset,
            "delivered canvas artifact card via DeliverService"
        );

        let app_locale = self.settings_service.resolve_locale_strict()?;
        let base_reply_hint = build_canvas_deliver_reply_hint(title, app_locale);
        let reply_hint = if layout_warnings
            .first()
            .is_some_and(|w| w.starts_with("SEVERE SKETCH OVERLAP"))
        {
            format!(
                "[WARNING] Severe sketch overlap detected — see layoutWarnings[0] (prefer type: \"flow\" or suggested coordinates). {base_reply_hint}"
            )
        } else {
            base_reply_hint
        };
        let (sketch_block_ids, flow_block_ids, flow_blocks) = if kind == WidgetArtifactKind::Rich {
            let b = parse_rich_blocks_lossy(&final_state);
            (
                collect_sketch_block_ids(&b),
                collect_flow_block_ids(&b),
                collect_flow_block_summaries(&b),
            )
        } else {
            (Vec::new(), Vec::new(), Vec::new())
        };

        Ok(DeliverOutcome {
            widget_id,
            artifact_id: effective_artifact_id,
            title: title.to_string(),
            kind,
            version: next_version,
            source_session_id,
            canvas_id: target_canvas.id,
            updated,
            live_status: artifact_meta.live_status,
            has_live_proposal,
            permission_reset,
            reply_hint,
            layout: layout_item,
            rendered_box: rendered_entry.rendered_box,
            source_path: artifact_meta.source_path,
            source_mtime_ms: artifact_meta.source_mtime_ms,
            source_hash: artifact_meta.source_hash,
            source_managed: artifact_meta.source_managed,
            step_seq: outcome.rich_step_seq,
            series_key: series_snapshot_count
                .is_some()
                .then_some(effective_series_key),
            schedule_id: resolved_schedule_id,
            series_snapshot_count,
            sketch_block_ids,
            flow_block_ids,
            flow_blocks,
            layout_warnings,
        })
    }

    pub fn patch_rich(
        &self,
        req: RichPatchRequest,
        origin: Origin,
    ) -> Result<RichPatchOutcome, ArtifactServiceError> {
        let app_locale = self.settings_service.resolve_locale_strict()?;
        rich_patch::apply_rich_patch(&self.store, &self.widget_service, app_locale, req, origin)
    }
}
