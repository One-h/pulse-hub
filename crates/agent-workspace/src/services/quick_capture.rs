use crate::acp::{
    detect_available_agents, prepare_attachment_from_local_path,
    read_managed_image_preview_data_url, save_managed_attachment_bytes, AcpSessionError,
    AcpSessionService, AcpSpawnParams,
};
use crate::artifact::ArtifactServiceError;
use crate::services::DeliverService;
use crate::DeliverRequest;
use core_bus::{expand_tilde_path, EventBus};
use hub_app::canvas_geometry::{compute_zone_bounds_from_boxes, task_zone_id_for_session};
use hub_app::{AppError, CanvasService, Origin, SettingsService};
use hub_contracts::acp::{validate_acp_prompt_attachments, AcpAttachmentKind, AcpDispatchSource};
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::blocks::{RichBlock, RichImageBlock, RichImageFit, RichMarkdownBlock};
use hub_contracts::canvas::{CanvasInfo, CanvasZone, CanvasZoneColor, DEFAULT_CANVAS_ID};
use hub_contracts::desktop::{ResolvedLocale, QUICK_CAPTURE_MAX_CLIPBOARD_TEXT_CHARS};
use hub_contracts::ipc::{
    QuickCaptureAttachmentPreview, QuickCaptureClipboardSnapshot, QuickCaptureContextDto,
    QuickCaptureDispatchArgs, QuickCaptureDispatchOutcome, QuickCaptureSaveNoteArgs,
    QuickCaptureSaveNoteOutcome,
};
use hub_contracts::validation::contains_control_chars;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use thiserror::Error;
use uuid::Uuid;

/// Managed attachment subdirectory under `acp-attachments/` for Quick Capture snapshots.
pub const QUICK_CAPTURE_ATTACHMENT_SCOPE: &str = "quick-capture";

const QUICK_CAPTURE_MAX_TITLE_CHARS: usize = 36;
const QUICK_CAPTURE_NOTE_DEFAULT_WIDTH: u32 = 380;
const QUICK_CAPTURE_NOTE_DEFAULT_HEIGHT: u32 = 260;

#[derive(Debug, Error)]
pub enum QuickCaptureError {
    #[error("{0}")]
    InvalidInput(String),
    #[error(transparent)]
    Acp(#[from] AcpSessionError),
    #[error(transparent)]
    Deliver(#[from] ArtifactServiceError),
    #[error(transparent)]
    App(#[from] AppError),
}

/// Pure helper that trims and bounds clipboard text safely along UTF-8 char boundaries.
pub fn sanitize_clipboard_text_preview(raw: &str) -> Option<String> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }
    let truncated: String = trimmed
        .chars()
        .take(QUICK_CAPTURE_MAX_CLIPBOARD_TEXT_CHARS)
        .collect();
    Some(truncated)
}

/// Pure helper deriving a concise single-line card/session title from Quick Capture input.
pub fn derive_quick_capture_title(
    primary: Option<&str>,
    fallback_text: Option<&str>,
    locale: ResolvedLocale,
) -> String {
    for candidate in [primary, fallback_text].into_iter().flatten() {
        if let Some(first_line) = candidate
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
        {
            let cleaned: String = first_line
                .chars()
                .filter(|c| !c.is_control())
                .take(QUICK_CAPTURE_MAX_TITLE_CHARS)
                .collect();
            let trimmed = cleaned.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if locale.is_zh() {
        "极速捕获".to_string()
    } else {
        "Quick Capture".to_string()
    }
}

/// Pure helper combining user instruction and optional clipboard context into one prompt body.
pub fn compose_quick_capture_prompt(instruction: &str, clipboard_text: Option<&str>) -> String {
    let clean_inst = instruction.trim();
    let clean_clip = clipboard_text.map(str::trim).filter(|s| !s.is_empty());
    match (clean_inst.is_empty(), clean_clip) {
        (false, Some(clip)) => format!("{clean_inst}\n\n---\n{clip}"),
        (false, None) => clean_inst.to_string(),
        (true, Some(clip)) => clip.to_string(),
        (true, None) => String::new(),
    }
}

/// Application service orchestrating Quick Capture clipboard attachment persistence,
/// background ACP task dispatch (with remembered preferences and auto task zone),
/// and quick-note canvas artifact delivery via existing services.
#[derive(Clone)]
pub struct QuickCaptureService {
    canvas: Arc<CanvasService>,
    settings: Arc<SettingsService>,
    acp_session: Arc<AcpSessionService>,
    deliver: Arc<DeliverService>,
    acp_attachments_dir: PathBuf,
}

impl QuickCaptureService {
    pub fn new(
        canvas: Arc<CanvasService>,
        settings: Arc<SettingsService>,
        acp_session: Arc<AcpSessionService>,
        deliver: Arc<DeliverService>,
        acp_attachments_dir: PathBuf,
    ) -> Self {
        Self {
            canvas,
            settings,
            acp_session,
            deliver,
            acp_attachments_dir,
        }
    }

    /// Persist raw raster image bytes (e.g. from an on-demand clipboard read) under
    /// `acp-attachments/quick-capture/` and return its attachment metadata + safe preview data URL.
    pub fn save_clipboard_image(
        &self,
        bytes: &[u8],
        name_hint: &str,
        mime_hint: &str,
    ) -> Result<QuickCaptureAttachmentPreview, QuickCaptureError> {
        let attachment = save_managed_attachment_bytes(
            &self.acp_attachments_dir,
            QUICK_CAPTURE_ATTACHMENT_SCOPE,
            name_hint,
            mime_hint,
            bytes,
            Some(AcpAttachmentKind::Image),
        )
        .map_err(|e| AcpSessionError::InvalidParams(e.to_string()))?;
        let preview_data_url = attachment.path.as_deref().and_then(|p| {
            read_managed_image_preview_data_url(&self.acp_attachments_dir, Path::new(p)).ok()
        });
        Ok(QuickCaptureAttachmentPreview {
            attachment,
            preview_data_url,
        })
    }

    /// Copy a verified screenshot raster file into `acp-attachments/quick-capture/`
    /// and return its attachment metadata + safe preview data URL.
    pub fn save_screenshot_file(
        &self,
        temp_path: &Path,
    ) -> Result<QuickCaptureAttachmentPreview, QuickCaptureError> {
        let attachment = prepare_attachment_from_local_path(
            &self.acp_attachments_dir,
            QUICK_CAPTURE_ATTACHMENT_SCOPE,
            temp_path,
        )
        .map_err(|e| AcpSessionError::InvalidParams(e.to_string()))?;
        let preview_data_url = attachment.path.as_deref().and_then(|p| {
            read_managed_image_preview_data_url(&self.acp_attachments_dir, Path::new(p)).ok()
        });
        Ok(QuickCaptureAttachmentPreview {
            attachment,
            preview_data_url,
        })
    }

    /// Build a one-shot context payload for the Quick Capture window, combining canvases,
    /// installed agents, recent working directories, remembered target preferences, and an
    /// optional freshly captured clipboard snapshot.
    pub fn get_context(
        &self,
        fallback_cwd: &str,
        clipboard: Option<QuickCaptureClipboardSnapshot>,
    ) -> Result<QuickCaptureContextDto, QuickCaptureError> {
        let settings = self.settings.load_or_default_desktop_settings();
        let canvases = self.canvas.list().unwrap_or_default();
        let agents = detect_available_agents();
        let recent_cwds = self.acp_session.list_recent_cwds().unwrap_or_default();

        let preferred_canvas_id = settings
            .quick_capture_canvas_id
            .as_deref()
            .filter(|id| canvases.iter().any(|c| c.id == *id))
            .or_else(|| {
                canvases
                    .iter()
                    .find(|c| c.id == settings.active_canvas_id)
                    .map(|c| c.id.as_str())
            })
            .or_else(|| canvases.first().map(|c| c.id.as_str()))
            .unwrap_or(DEFAULT_CANVAS_ID)
            .to_string();

        let preferred_engine = settings
            .quick_capture_engine
            .as_deref()
            .and_then(|eng| AcpSessionService::resolve_spawn_engine(Some(eng)).ok())
            .unwrap_or_else(|| {
                agents
                    .iter()
                    .find(|a| a.installed)
                    .map(|a| a.id.clone())
                    .unwrap_or_else(|| "claude".to_string())
            });

        let preferred_cwd = settings
            .quick_capture_cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| recent_cwds.first().cloned())
            .or_else(|| {
                settings
                    .default_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| fallback_cwd.to_string());

        Ok(QuickCaptureContextDto {
            canvases,
            agents,
            recent_cwds,
            default_cwd: fallback_cwd.to_string(),
            preferred_canvas_id,
            preferred_engine,
            preferred_cwd,
            quick_capture_hotkey: settings.quick_capture_hotkey,
            quick_capture_hotkey_enabled: settings.quick_capture_hotkey_enabled,
            clipboard,
        })
    }

    fn resolve_canvas_info(
        &self,
        requested: Option<&str>,
    ) -> Result<CanvasInfo, QuickCaptureError> {
        let settings = self.settings.load_or_default_desktop_settings();
        if let Some(raw_id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
            return self.canvas.get(raw_id)?.ok_or_else(|| {
                QuickCaptureError::InvalidInput(format!("unknown canvasId '{raw_id}'"))
            });
        }
        for candidate in [
            settings.quick_capture_canvas_id.as_deref(),
            Some(settings.active_canvas_id.as_str()),
            Some(DEFAULT_CANVAS_ID),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(info) = self.canvas.get(candidate)? {
                return Ok(info);
            }
        }
        Ok(CanvasInfo {
            id: DEFAULT_CANVAS_ID.to_string(),
            name: "默认画布".to_string(),
            sort_order: 0,
        })
    }

    /// Spawn a background ACP session card placed via `CanvasService::place_card`,
    /// auto-create its `zone-task-<sessionId>` cluster frame, persist remembered
    /// target preferences, and immediately send the prompt + attachments.
    pub async fn dispatch_acp_task(
        &self,
        args: QuickCaptureDispatchArgs,
        fallback_cwd: Option<&str>,
    ) -> Result<QuickCaptureDispatchOutcome, QuickCaptureError> {
        let prompt_text =
            compose_quick_capture_prompt(&args.instruction, args.clipboard_text.as_deref());
        if prompt_text.is_empty() && args.attachments.is_empty() {
            return Err(QuickCaptureError::InvalidInput(
                "instruction, clipboard context, or attachment is required".into(),
            ));
        }
        if !args.attachments.is_empty() {
            validate_acp_prompt_attachments(&args.attachments)
                .map_err(|e| QuickCaptureError::InvalidInput(e.to_string()))?;
        }

        let target_canvas = self.resolve_canvas_info(args.canvas_id.as_deref())?;
        let mut settings = self.settings.load_or_default_desktop_settings();
        let locale = self.settings.resolve_locale();
        let engine = AcpSessionService::resolve_spawn_engine(
            args.engine
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(settings.quick_capture_engine.as_deref()),
        )?;

        let recent_cwds = self.acp_session.list_recent_cwds().unwrap_or_default();
        let raw_cwd = args
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                settings
                    .quick_capture_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| recent_cwds.first().map(String::as_str))
            .or_else(|| {
                settings
                    .default_cwd
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .or(fallback_cwd)
            .unwrap_or(".");
        let expanded_cwd = expand_tilde_path(raw_cwd);
        if expanded_cwd.is_empty() || !Path::new(&expanded_cwd).is_dir() {
            return Err(QuickCaptureError::Acp(AcpSessionError::InvalidCwd(
                expanded_cwd,
            )));
        }

        let title = derive_quick_capture_title(
            Some(args.instruction.as_str()),
            args.clipboard_text.as_deref(),
            locale,
        );

        let spawn_outcome = self
            .acp_session
            .spawn(AcpSpawnParams {
                canvas_id: target_canvas.id.clone(),
                engine: engine.clone(),
                title: title.clone(),
                cwd: expanded_cwd.clone(),
                initial_prompt: None,
                system_prompt: None,
                model: None,
                thought_level: None,
                permission_mode: None,
                auto_deliver_artifacts: None,
                parent_session_id: None,
                parent_label: None,
            })
            .await?;

        let zone_id = task_zone_id_for_session(&spawn_outcome.session_id);
        if let Some((zx, zy, zw, zh)) =
            compute_zone_bounds_from_boxes(&[spawn_outcome.layout.rendered_box])
        {
            let _ = self.canvas.upsert_zone(
                &CanvasZone {
                    id: zone_id.clone(),
                    canvas_id: target_canvas.id.clone(),
                    title: title.clone(),
                    color: CanvasZoneColor::Blue,
                    x: zx,
                    y: zy,
                    w: zw,
                    h: zh,
                    z_index: 0,
                    collapsed: false,
                    updated_at: EventBus::now_ms(),
                },
                Origin::UiQuickCaptureDispatch,
            );
        }

        let source_label = if locale.is_zh() {
            "极速捕获"
        } else {
            "Quick Capture"
        };
        let send_outcome = self
            .acp_session
            .send_prompt_with_attachments(
                &spawn_outcome.session_id,
                &prompt_text,
                None,
                args.attachments,
                Some(AcpDispatchSource {
                    kind: "quick_capture".to_string(),
                    session_id: None,
                    label: Some(source_label.to_string()),
                }),
                Some(&expanded_cwd),
            )
            .await?;

        settings.quick_capture_canvas_id = Some(target_canvas.id.clone());
        settings.quick_capture_engine = Some(engine.clone());
        settings.quick_capture_cwd = Some(expanded_cwd.clone());
        let _ = self.settings.save_desktop_settings(&settings);
        let _ = self.acp_session.record_recent_cwd(&expanded_cwd);

        Ok(QuickCaptureDispatchOutcome {
            session_id: spawn_outcome.session_id,
            canvas_id: target_canvas.id,
            canvas_name: target_canvas.name,
            engine,
            title,
            zone_id,
            prompt_id: send_outcome.prompt_id,
        })
    }

    /// Persist captured text and/or verified raster image attachments as a static rich note
    /// artifact card on the target canvas via `DeliverService` (which reuses `widget-pkg`
    /// validation and `CanvasService::place_card`).
    pub fn save_canvas_note(
        &self,
        args: QuickCaptureSaveNoteArgs,
    ) -> Result<QuickCaptureSaveNoteOutcome, QuickCaptureError> {
        let primary_text = args
            .text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let clip_text = args
            .clipboard_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if primary_text.is_none() && clip_text.is_none() && args.attachments.is_empty() {
            return Err(QuickCaptureError::InvalidInput(
                "note text, clipboard context, or attachment is required".into(),
            ));
        }
        if !args.attachments.is_empty() {
            validate_acp_prompt_attachments(&args.attachments)
                .map_err(|e| QuickCaptureError::InvalidInput(e.to_string()))?;
        }

        let target_canvas = self.resolve_canvas_info(args.canvas_id.as_deref())?;
        let locale = self.settings.resolve_locale();
        let explicit_title = args
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !contains_control_chars(s));
        let title = match explicit_title {
            Some(t) => t.chars().take(120).collect::<String>(),
            None => derive_quick_capture_title(primary_text, clip_text, locale),
        };

        let mut blocks: Vec<RichBlock> = Vec::new();
        if let Some(note) = primary_text {
            blocks.push(RichBlock::Markdown(RichMarkdownBlock {
                id: Some("note-body".to_string()),
                faded: None,
                content: note.to_string(),
            }));
        }
        if let Some(clip) = clip_text {
            blocks.push(RichBlock::Markdown(RichMarkdownBlock {
                id: Some("note-clipboard".to_string()),
                faded: None,
                content: format!("```\n{clip}\n```"),
            }));
        }
        for (idx, att) in args.attachments.iter().enumerate() {
            if att.kind == AcpAttachmentKind::Image {
                if let Some(ref raw_path) = att.path {
                    let data_url = read_managed_image_preview_data_url(
                        &self.acp_attachments_dir,
                        Path::new(raw_path),
                    )
                    .map_err(|e| QuickCaptureError::InvalidInput(e.to_string()))?;
                    blocks.push(RichBlock::Image(RichImageBlock {
                        id: Some(format!("note-image-{idx}")),
                        faded: None,
                        src: data_url,
                        alt: Some(att.name.clone()),
                        caption: Some(att.name.clone()),
                        height: Some(220.0),
                        fit: Some(RichImageFit::Contain),
                    }));
                }
            }
        }
        if blocks.is_empty() {
            return Err(QuickCaptureError::InvalidInput(
                "no renderable note content or safe raster image attachments provided".into(),
            ));
        }

        let artifact_id = format!("note-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let summary = primary_text
            .or(clip_text)
            .map(|s| {
                s.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(160)
                    .collect::<String>()
            })
            .filter(|s| !s.is_empty());
        let outcome = self.deliver.deliver(
            DeliverRequest {
                artifact_id,
                title: title.clone(),
                kind: WidgetArtifactKind::Rich,
                content: Some(json!({ "blocks": blocks })),
                summary,
                note: None,
                source_url: None,
                source_path: None,
                source_session_id: None,
                canvas_id: Some(target_canvas.id.clone()),
                w: Some(QUICK_CAPTURE_NOTE_DEFAULT_WIDTH),
                h: Some(QUICK_CAPTURE_NOTE_DEFAULT_HEIGHT),
                live_proposal: None,
                schedule_id: None,
                series_key: None,
                caller_session_id: None,
                caller_is_observer: false,
            },
            Origin::UiQuickCaptureNote,
        )?;

        let mut settings = self.settings.load_or_default_desktop_settings();
        settings.quick_capture_canvas_id = Some(target_canvas.id.clone());
        let _ = self.settings.save_desktop_settings(&settings);

        Ok(QuickCaptureSaveNoteOutcome {
            widget_id: outcome.widget_id,
            artifact_id: outcome.artifact_id,
            canvas_id: outcome.canvas_id,
            canvas_name: target_canvas.name,
            title: outcome.title,
        })
    }
}
