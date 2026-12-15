pub mod blocks;
pub mod flow;
pub mod graph_init;
pub mod graph_projection;
pub mod rich_diff;
pub mod rich_patch;
pub mod sketch;
pub mod sketch_audit;
pub mod state;

pub use blocks::{
    assign_missing_sketch_block_ids, assign_missing_sketch_ids_recursive, collect_flow_block_ids,
    collect_flow_block_summaries, collect_sketch_block_ids, collect_used_block_ids_recursive,
    find_block_by_id_mut, find_tab_by_id_mut, parse_and_validate_rich_block,
    parse_rich_blocks_lossy, validate_rich_block, FlowBlockSummary,
};
pub use flow::merge_flow_items;
pub use graph_init::parse_initial_graph_ops;
pub use graph_projection::{
    build_graph_widget_state, build_truncated_fork_context, derive_graph_edge_id, project_graph_ops,
};
pub use hub_contracts::graph::RICH_BLOCK_TYPES;
pub use rich_diff::{compute_rich_step_diff, RichStepDiff};
pub use rich_patch::apply_single_rich_op;
pub use sketch::merge_sketch_shapes;
pub use sketch_audit::{
    audit_sketch_block, collect_sketch_layout_warnings_in_blocks, MAX_SKETCH_LAYOUT_WARNINGS,
};
pub use state::{
    build_html_view_and_state, build_markdown_state, build_pr_state, build_rich_state,
    normalize_structured_content, validate_block_faded, validate_optional_trimmed_string,
    validate_rich_ink_style_str, validate_rich_ink_style_value, validate_rich_surface_str,
    validate_rich_surface_value,
};

use crate::artifact::error::ArtifactServiceError;
use hub_contracts::artifact::WidgetArtifactKind;
use hub_contracts::desktop::ResolvedLocale;
use hub_contracts::validation::contains_control_chars;

pub const ARTIFACT_WIDGET_ID_PREFIX: &str = "com.pulsehub.artifact.";

pub const MIN_ARTIFACT_WIDTH: u32 = 240;
pub const MAX_ARTIFACT_WIDTH: u32 = 1600;
pub const MIN_ARTIFACT_HEIGHT: u32 = 160;
pub const MAX_ARTIFACT_HEIGHT: u32 = 1200;

pub const MAX_RICH_PATCH_OPS: usize = 64;
pub const RICH_PATCH_OP_NAMES: &[&str] = &[
    "update_block",
    "replace_block",
    "append_block",
    "append_items",
    "upsert_tab",
];
pub const RICH_BADGE_TONES: &[&str] = &["success", "warning", "danger", "accent", "muted"];

pub(crate) const MAX_RICH_BLOCK_NORMALIZE_DEPTH: usize = 16;

/// Compute deterministic 64-bit FNV-1a hex digest for slug deduplication fallbacks.
pub fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Deterministically normalize `raw` into a slug-safe artifact ID suffix
/// (max 72 chars, lowercase ASCII `[a-z0-9_.-]`).
pub fn normalize_artifact_slug_lossy(
    raw: &str,
    empty_fallback: impl FnOnce(&str) -> String,
) -> String {
    let trimmed = raw.trim();
    let mut slug = String::with_capacity(trimmed.len());
    let mut prev_dash = false;
    for ch in trimmed.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' {
            slug.push(lower);
            prev_dash = false;
        } else if lower == '.' || lower == '-' {
            if !slug.is_empty() && !prev_dash {
                slug.push(lower);
                prev_dash = lower == '-';
            }
        } else if !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }

    let trimmed_slug = slug.trim_matches(|c| c == '-' || c == '.').to_string();
    if trimmed_slug.is_empty() {
        return empty_fallback(trimmed);
    }
    if trimmed_slug.len() > 72 {
        let hash = fnv1a_64_hex(trimmed);
        return format!("{}-{}", &trimmed_slug[..56], &hash[..8]);
    }
    trimmed_slug
}

/// Deterministically sanitize an `artifactId` into a valid `WidgetManifest.id` suffix.
pub fn sanitize_artifact_slug(raw: &str) -> Result<String, ArtifactServiceError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(ArtifactServiceError::InvalidInput(
            "missing or invalid 'artifactId' (must be 1..=128 chars with no control characters)"
                .into(),
        ));
    }
    Ok(normalize_artifact_slug_lossy(trimmed, |orig| {
        format!("a-{}", fnv1a_64_hex(orig))
    }))
}

pub fn default_artifact_size(kind: WidgetArtifactKind) -> (u32, u32) {
    match kind {
        WidgetArtifactKind::Markdown => (440, 360),
        WidgetArtifactKind::Html => (480, 380),
        WidgetArtifactKind::Pr => (440, 340),
        WidgetArtifactKind::Rich => (420, 320),
        WidgetArtifactKind::Graph => (560, 420),
    }
}

pub fn minimal_content_example(kind: WidgetArtifactKind) -> &'static str {
    match kind {
        WidgetArtifactKind::Rich => r#"{"blocks":[{"type":"kpi","label":"Status","value":"OK"}]}"#,
        WidgetArtifactKind::Pr => {
            r#"{"url":"https://github.com/org/repo/pull/1","title":"Fix bug","status":"open"}"#
        }
        WidgetArtifactKind::Graph => {
            r#"{"nodes":[{"id":"n1","title":"Root","status":"exploring"}]}"#
        }
        WidgetArtifactKind::Markdown => r##""# Report\n\nSummary text""##,
        WidgetArtifactKind::Html => {
            r#""<!doctype html><html><body><h1>Preview</h1></body></html>""#
        }
    }
}

/// Build a localized, concise final-reply nudge returned by `canvas_deliver` so agents keep
/// full content on the delivered canvas card and write only an executive brief in chat.
pub fn build_canvas_deliver_reply_hint(title: &str, locale: ResolvedLocale) -> String {
    let clean_title = title.trim();
    match locale {
        ResolvedLocale::ZhCn => format!(
            "产物卡「{clean_title}」已在画布完整呈现；最终对话回复保持极简导读（1–3 句核心结论、指向此卡片，以及待确认事项或下一步）。"
        ),
        ResolvedLocale::EnUs => format!(
            "Artifact rendered on canvas (\"{clean_title}\"); keep your final chat reply concise (1-3 sentence outcome, pointer to this card, and any decisions/next steps)."
        ),
    }
}

/// Build a localized, concise final-reply nudge returned by `canvas_rich_patch` so agents keep
/// full updates on the delivered rich brief card and write only an executive brief in chat.
pub fn build_canvas_rich_patch_reply_hint(title: &str, locale: ResolvedLocale) -> String {
    let clean_title = title.trim();
    match locale {
        ResolvedLocale::ZhCn => format!(
            "简报卡「{clean_title}」已增量更新；最终对话回复保持极简导读（1–3 句核心结论、指向此卡片，以及待确认事项或下一步）。"
        ),
        ResolvedLocale::EnUs => format!(
            "Rich brief card updated on canvas (\"{clean_title}\"); keep your final chat reply concise (1-3 sentence outcome, pointer to this card, and any decisions/next steps)."
        ),
    }
}
