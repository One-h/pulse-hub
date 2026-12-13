use super::tools_graph::parse_initial_graph_ops;
use super::{McpError, McpServer, ResolvedCallerSession};
pub use crate::acp::{canonical_observer_board_artifact_id, canonical_observer_graph_artifact_id};
use crate::acp::{
    collect_sketch_summary_tags_recursive, collect_top_level_fade_summary, fnv1a_64_hex,
    normalize_artifact_slug_lossy, ACP_DRAWER_SESSION_ID, OBSERVER_DELIVER_AUTHOR,
};
use crate::layout::{
    compute_acp_card_rendered_box, compute_rendered_box, compute_rendered_layout_entry,
    find_non_overlapping_card_slot, find_non_overlapping_child_card_slot, ChildSlotParentAnchor,
    RenderedBox,
};
use core_bus::{
    managed_extension_for_kind, read_validated_artifact_source, sanitize_managed_path_segment,
    sha256_hex, write_managed_artifact_source, BusError, EventBus,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use widget_pkg::{
    build_artifact_live_logic_js, build_artifact_static_logic_js, build_graph_widget_state,
    contains_control_chars, detect_system_locale, validate_artifact_source_url,
    ArtifactLiveProposal, ArtifactLiveStatus, CanvasLayoutItem, GraphOp, RendererKind,
    ResolvedLocale, WidgetArtifactKind, WidgetArtifactMeta, WidgetManifest, WidgetPackage,
    WidgetPermissions, WidgetSize, DEFAULT_GRAPH_BRANCH_ID,
};

pub(super) const ARTIFACT_WIDGET_ID_PREFIX: &str = "com.pulsehub.artifact.";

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

/// Canonical list of all 18 Rich Block types supported by SchemaCard (`src/components/schemaBlocks.ts`).
pub(super) use widget_pkg::RICH_BLOCK_TYPES;

/// Canonical `SchemaTone` values accepted by SchemaCard (`src/components/schemaBlocks.ts`).
const RICH_BADGE_TONES: &[&str] = &["success", "warning", "danger", "accent", "muted"];

const MAX_RICH_BLOCK_NORMALIZE_DEPTH: usize = 16;

pub(super) fn validate_rich_surface_value(raw: &Value) -> Result<Option<String>, McpError> {
    if raw.is_null() {
        return Ok(None);
    }
    let s = raw
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            McpError::InvalidParams("'surface' must be 'card' or 'whiteboard'".into())
        })?;
    match s.to_ascii_lowercase().as_str() {
        "card" => Ok(Some("card".into())),
        "whiteboard" => Ok(Some("whiteboard".into())),
        _ => Err(McpError::InvalidParams(format!(
            "invalid 'surface' '{s}' (expected 'card' or 'whiteboard')"
        ))),
    }
}

pub(super) fn validate_rich_ink_style_value(raw: &Value) -> Result<Option<String>, McpError> {
    if raw.is_null() {
        return Ok(None);
    }
    let s = raw
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| McpError::InvalidParams("'inkStyle' must be 'clean' or 'hand'".into()))?;
    match s.to_ascii_lowercase().as_str() {
        "clean" => Ok(Some("clean".into())),
        "hand" => Ok(Some("hand".into())),
        _ => Err(McpError::InvalidParams(format!(
            "invalid 'inkStyle' '{s}' (expected 'clean' or 'hand')"
        ))),
    }
}

pub(super) fn validate_block_faded(
    obj: &Map<String, Value>,
    context: &str,
) -> Result<(), McpError> {
    if let Some(val) = obj.get("faded").filter(|v| !v.is_null()) {
        if !val.is_boolean() {
            return Err(McpError::InvalidParams(format!(
                "{context} 'faded' must be a boolean"
            )));
        }
    }
    Ok(())
}

pub(super) fn collect_used_block_ids_recursive(
    blocks: &[Value],
    depth: usize,
    used: &mut HashSet<String>,
) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    for block in blocks {
        let Some(obj) = block.as_object() else {
            continue;
        };
        if let Some(id) = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            used.insert(id.to_string());
        }
        for key in ["children", "blocks"] {
            if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                collect_used_block_ids_recursive(arr, depth + 1, used);
            }
        }
        if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
            for tab in tabs {
                if let Some(tab_blocks) = tab
                    .as_object()
                    .and_then(|t| t.get("blocks"))
                    .and_then(Value::as_array)
                {
                    collect_used_block_ids_recursive(tab_blocks, depth + 1, used);
                }
            }
        }
    }
}

fn next_deterministic_sketch_id(used: &mut HashSet<String>, next_num: &mut usize) -> String {
    if !used.contains("sketch-main") {
        let id = "sketch-main".to_string();
        used.insert(id.clone());
        return id;
    }
    loop {
        let candidate = format!("sketch-{}", *next_num);
        *next_num += 1;
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
}

pub(super) fn assign_missing_sketch_ids_recursive(
    blocks: &mut [Value],
    depth: usize,
    used: &mut HashSet<String>,
    next_num: &mut usize,
) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    for block in blocks.iter_mut() {
        let Some(obj) = block.as_object_mut() else {
            continue;
        };
        let block_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
        if block_type == "sketch" {
            let has_id = obj
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if !has_id {
                let assigned = next_deterministic_sketch_id(used, next_num);
                obj.insert("id".into(), Value::String(assigned));
            }
            continue;
        }
        for key in ["children", "blocks"] {
            if let Some(arr) = obj.get_mut(key).and_then(Value::as_array_mut) {
                assign_missing_sketch_ids_recursive(arr, depth + 1, used, next_num);
            }
        }
        if let Some(tabs) = obj.get_mut("tabs").and_then(Value::as_array_mut) {
            for tab in tabs.iter_mut() {
                if let Some(tab_blocks) = tab
                    .as_object_mut()
                    .and_then(|t| t.get_mut("blocks"))
                    .and_then(Value::as_array_mut)
                {
                    assign_missing_sketch_ids_recursive(tab_blocks, depth + 1, used, next_num);
                }
            }
        }
    }
}

pub(super) fn assign_missing_sketch_block_ids(blocks: &mut [Value]) {
    let mut used = HashSet::new();
    collect_used_block_ids_recursive(blocks, 0, &mut used);
    let mut next_num = 2usize;
    assign_missing_sketch_ids_recursive(blocks, 0, &mut used, &mut next_num);
}

pub(super) fn collect_sketch_block_ids(blocks: &[Value]) -> Vec<String> {
    fn walk(items: &[Value], depth: usize, out: &mut Vec<String>) {
        if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
            return;
        }
        for block in items {
            let Some(obj) = block.as_object() else {
                continue;
            };
            if obj.get("type").and_then(Value::as_str) == Some("sketch") {
                if let Some(id) = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !out.iter().any(|existing| existing == id) {
                        out.push(id.to_string());
                    }
                }
                continue;
            }
            for key in ["children", "blocks"] {
                if let Some(arr) = obj.get(key).and_then(Value::as_array) {
                    walk(arr, depth + 1, out);
                }
            }
            if let Some(tabs) = obj.get("tabs").and_then(Value::as_array) {
                for tab in tabs {
                    if let Some(tab_blocks) = tab
                        .as_object()
                        .and_then(|t| t.get("blocks"))
                        .and_then(Value::as_array)
                    {
                        walk(tab_blocks, depth + 1, out);
                    }
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(blocks, 0, &mut out);
    out
}

fn minimal_content_example(kind: WidgetArtifactKind) -> &'static str {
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

fn deliver_content_object_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": true,
        "properties": {
            "blocks": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["type"],
                    "additionalProperties": true,
                    "properties": {
                        "type": { "type": "string", "enum": RICH_BLOCK_TYPES }
                    }
                }
            },
            "badgeTone": { "type": "string", "enum": RICH_BADGE_TONES },
            "url": { "type": "string" },
            "groups": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
            "nodes": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
            "edges": { "type": "array", "items": { "type": "object", "additionalProperties": true } },
            "ops": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["op"],
                    "additionalProperties": true,
                    "properties": { "op": { "type": "string", "enum": GraphOp::ALL_OP_NAMES } }
                }
            }
        }
    })
}
const ARTIFACT_SOURCE_BAR_CHROME_HEIGHT: f64 = 26.0;
const MIN_ARTIFACT_WIDTH: u32 = 240;
const MAX_ARTIFACT_WIDTH: u32 = 1600;
const MIN_ARTIFACT_HEIGHT: u32 = 160;
const MAX_ARTIFACT_HEIGHT: u32 = 1200;

fn default_artifact_size(kind: WidgetArtifactKind) -> (u32, u32) {
    match kind {
        WidgetArtifactKind::Markdown => (440, 360),
        WidgetArtifactKind::Html => (480, 380),
        WidgetArtifactKind::Pr => (440, 340),
        WidgetArtifactKind::Rich => (420, 320),
        WidgetArtifactKind::Graph => (560, 420),
    }
}

/// Deterministically sanitize an `artifactId` into a valid `WidgetManifest.id` suffix.
pub(crate) fn sanitize_artifact_slug(raw: &str) -> Result<String, McpError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || contains_control_chars(trimmed) {
        return Err(McpError::InvalidParams(
            "missing or invalid 'artifactId' (must be 1..=128 chars with no control characters)"
                .into(),
        ));
    }
    Ok(normalize_artifact_slug_lossy(trimmed, |orig| {
        format!("a-{}", fnv1a_64_hex(orig))
    }))
}

fn find_unarchived_observer_artifact(
    store: &core_bus::StateStore,
    main_session_id: &str,
    kind: WidgetArtifactKind,
    canonical_id: &str,
) -> Result<Option<WidgetPackage>, McpError> {
    let mut fallback: Option<WidgetPackage> = None;
    for pkg in store.list_widgets()? {
        let Some(ref art) = pkg.manifest.artifact else {
            continue;
        };
        if art.archived_at.is_some()
            || art.kind != kind
            || art.source_session_id.as_deref() != Some(main_session_id)
        {
            continue;
        }
        if art.artifact_id == canonical_id {
            return Ok(Some(pkg));
        }
        if fallback.is_none() && pkg.manifest.author == OBSERVER_DELIVER_AUTHOR {
            fallback = Some(pkg);
        }
    }
    Ok(fallback)
}

fn resolve_observer_artifact_id(
    store: &core_bus::StateStore,
    main_session_id: &str,
    kind: WidgetArtifactKind,
    raw_artifact_id: &str,
    raw_slug: &str,
) -> Result<String, McpError> {
    let canonical_id = match kind {
        WidgetArtifactKind::Rich => canonical_observer_board_artifact_id(main_session_id),
        WidgetArtifactKind::Graph => canonical_observer_graph_artifact_id(main_session_id),
        _ => return Ok(raw_artifact_id.to_string()),
    };

    let Some(existing_pkg) =
        find_unarchived_observer_artifact(store, main_session_id, kind, &canonical_id)?
    else {
        return Ok(canonical_id);
    };

    let existing_aid = existing_pkg
        .manifest
        .artifact
        .as_ref()
        .map(|a| a.artifact_id.as_str())
        .unwrap_or(canonical_id.as_str())
        .to_string();
    let existing_slug = sanitize_artifact_slug(&existing_aid)?;
    if raw_slug == existing_slug {
        return Ok(existing_aid);
    }

    if kind == WidgetArtifactKind::Graph {
        let message = format!(
            "observer single-graph rule: session '{main_session_id}' already has an active observer graph artifactId=\"{existing_aid}\"; do NOT create a second graph with artifactId=\"{raw_artifact_id}\". Use canvas_graph_patch(artifactId: \"{existing_aid}\", ops: [...]) to evolve the existing graph."
        );
        let data = json!({
            "code": "OBSERVER_SINGLE_BOARD_EXISTS",
            "kind": "graph",
            "artifactId": existing_aid,
            "requestedArtifactId": raw_artifact_id,
            "recommendedTool": "canvas_graph_patch",
        });
        return Err(McpError::ObserverSingleBoardConflict { message, data });
    }

    let mut sketch_tags = Vec::new();
    let mut sketch_ids = Vec::new();
    let mut fadeable_blocks = Vec::new();
    if let Some(st) = store.get_widget_state(&existing_pkg.manifest.id)? {
        if let Some(blocks) = st.state.get("blocks").and_then(Value::as_array) {
            sketch_ids = collect_sketch_block_ids(blocks);
            let mut anon_idx = 0usize;
            collect_sketch_summary_tags_recursive(blocks, 0, &mut anon_idx, &[], &mut sketch_tags);
            (fadeable_blocks, _) = collect_top_level_fade_summary(blocks, &[]);
        }
    }

    let sketch_hint = if sketch_tags.is_empty() {
        String::new()
    } else {
        format!(" Existing sketch: {}.", sketch_tags.join(" "))
    };
    let fade_hint = if fadeable_blocks.is_empty() {
        String::new()
    } else {
        format!(
            " Fadeable top-level blockIds: [{}].",
            fadeable_blocks.join(", ")
        )
    };
    let message = format!(
        "observer single-whiteboard rule: session '{main_session_id}' already has its canonical observer whiteboard artifactId=\"{existing_aid}\"; refusing to create a duplicate rich card with artifactId=\"{raw_artifact_id}\".{sketch_hint}{fade_hint} Use canvas_rich_patch(artifactId: \"{existing_aid}\", ...) instead: call append_items to continue drawing in-place on the same sketch, or update_block(faded: true) on old blocks + append_block for a new turn section + optional title update."
    );
    let data = json!({
        "code": "OBSERVER_SINGLE_BOARD_EXISTS",
        "kind": "rich",
        "artifactId": existing_aid,
        "requestedArtifactId": raw_artifact_id,
        "sketchBlockIds": sketch_ids,
        "sketchSummary": sketch_tags,
        "fadeableBlockIds": fadeable_blocks,
        "recommendedTool": "canvas_rich_patch",
    });
    Err(McpError::ObserverSingleBoardConflict { message, data })
}

fn read_optional_trimmed_string(
    args: &Value,
    key: &str,
    max_len: usize,
) -> Result<Option<String>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > max_len || contains_control_chars(trimmed) {
                return Err(McpError::InvalidParams(format!(
                    "invalid '{key}' (exceeds {max_len} chars or contains control characters)"
                )));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(McpError::InvalidParams(format!("'{key}' must be a string"))),
    }
}

fn read_optional_dimension(
    args: &Value,
    key: &str,
    min: u32,
    max: u32,
) -> Result<Option<u32>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(val) => {
            let raw = val.as_u64().ok_or_else(|| {
                McpError::InvalidParams(format!("'{key}' must be a positive integer"))
            })?;
            let clamped = (raw.min(u64::from(max)) as u32).max(min);
            Ok(Some(clamped))
        }
    }
}

fn map_pr_status_tone(status: &str) -> &'static str {
    match status.trim().to_ascii_lowercase().as_str() {
        "merged" | "approved" => "success",
        "draft" | "wip" => "muted",
        "closed" | "rejected" | "changes_requested" => "danger",
        "review" | "pending" => "warning",
        _ => "accent",
    }
}

fn map_ci_tone(ci: &str) -> &'static str {
    match ci.trim().to_ascii_lowercase().as_str() {
        "pass" | "passed" | "passing" | "success" | "green" | "ok" => "success",
        "fail" | "failed" | "failing" | "failure" | "error" | "red" => "danger",
        "running" | "pending" | "queued" | "in_progress" | "yellow" => "warning",
        _ => "muted",
    }
}

fn normalize_structured_content(kind: WidgetArtifactKind, raw: &Value) -> Result<Value, McpError> {
    if !matches!(
        kind,
        WidgetArtifactKind::Rich | WidgetArtifactKind::Pr | WidgetArtifactKind::Graph
    ) {
        return Ok(raw.clone());
    }
    if let Some(raw_str) = raw.as_str() {
        let trimmed = raw_str.trim();
        if trimmed.is_empty() && kind == WidgetArtifactKind::Graph {
            return Ok(json!({}));
        }
        match serde_json::from_str::<Value>(trimmed) {
            Ok(parsed) if parsed.is_object() => return Ok(parsed),
            Ok(_) => {
                return Err(McpError::InvalidParams(format!(
                    "content for kind '{}' must be a JSON object (stringified JSON did not parse to an object). Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
            Err(err) => {
                return Err(McpError::InvalidParams(format!(
                    "content for kind '{}' must be a JSON object (failed to parse stringified JSON: {err}). Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
        }
    }
    Ok(raw.clone())
}

fn normalize_table_columns(columns: &mut Vec<Value>) {
    let mut normalized = Vec::with_capacity(columns.len());
    for col in columns.drain(..) {
        match col {
            Value::String(raw) => {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    normalized.push(json!({
                        "key": trimmed,
                        "label": trimmed,
                    }));
                }
            }
            Value::Object(mut rec) => {
                let key_opt = rec
                    .get("key")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let label_opt = rec
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                match (key_opt, label_opt) {
                    (Some(k), None) => {
                        rec.insert("label".into(), Value::String(k));
                    }
                    (None, Some(l)) => {
                        rec.insert("key".into(), Value::String(l));
                    }
                    _ => {}
                }
                normalized.push(Value::Object(rec));
            }
            other => normalized.push(other),
        }
    }
    *columns = normalized;
}

fn normalize_rich_block(block: &mut Value, depth: usize) -> Result<(), McpError> {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return Ok(());
    }
    let Some(obj) = block.as_object_mut() else {
        return Ok(());
    };
    validate_block_faded(obj, "content.blocks")?;
    let block_type = obj
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if block_type == "table" {
        if let Some(cols) = obj.get_mut("columns").and_then(Value::as_array_mut) {
            normalize_table_columns(cols);
        }
        return Ok(());
    }
    if block_type == "sketch" {
        widget_pkg::validate_and_normalize_sketch_block(block, "content.blocks")?;
        return Ok(());
    }
    if block_type == "callout" {
        widget_pkg::normalize_callout_block(block);
        return Ok(());
    }
    if let Some(children) = obj.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            normalize_rich_block(child, depth + 1)?;
        }
    }
    if let Some(nested_blocks) = obj.get_mut("blocks").and_then(Value::as_array_mut) {
        for child in nested_blocks {
            normalize_rich_block(child, depth + 1)?;
        }
    }
    if let Some(tabs) = obj.get_mut("tabs").and_then(Value::as_array_mut) {
        for tab in tabs {
            if let Some(tab_blocks) = tab
                .as_object_mut()
                .and_then(|t| t.get_mut("blocks"))
                .and_then(Value::as_array_mut)
            {
                for child in tab_blocks {
                    normalize_rich_block(child, depth + 1)?;
                }
            }
        }
    }
    Ok(())
}

fn build_markdown_state(
    title: &str,
    content: &Value,
    summary: Option<&str>,
) -> Result<Value, McpError> {
    let md = content
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            McpError::InvalidParams(format!(
                "content for kind 'markdown' must be a non-empty markdown string. Minimal valid example: {}",
                minimal_content_example(WidgetArtifactKind::Markdown)
            ))
        })?;

    let mut state = Map::new();
    state.insert("title".into(), json!(title));
    if let Some(sub) = summary {
        state.insert("subtitle".into(), json!(sub));
    }
    state.insert("badge".into(), json!("MD"));
    state.insert("badgeTone".into(), json!("accent"));
    state.insert(
        "blocks".into(),
        json!([
            {
                "type": "markdown",
                "content": md
            }
        ]),
    );
    Ok(Value::Object(state))
}

fn build_html_view_and_state(
    title: &str,
    artifact_id: &str,
    version: u32,
    content: &Value,
    summary: Option<&str>,
    source_url: Option<&str>,
    source_path: Option<&str>,
) -> Result<(String, Value), McpError> {
    let html = content
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            McpError::InvalidParams(format!(
                "content for kind 'html' must be a non-empty HTML string. Minimal valid example: {}",
                minimal_content_example(WidgetArtifactKind::Html)
            ))
        })?;

    let mut state = Map::new();
    state.insert("title".into(), json!(title));
    state.insert("artifactId".into(), json!(artifact_id));
    state.insert("version".into(), json!(version));
    if let Some(sub) = summary {
        state.insert("summary".into(), json!(sub));
    }
    if let Some(url) = source_url {
        state.insert("sourceUrl".into(), json!(url));
    }
    if let Some(path) = source_path {
        state.insert("sourcePath".into(), json!(path));
    }
    Ok((html.to_string(), Value::Object(state)))
}

fn build_pr_state(
    title: &str,
    content: &Value,
    summary_override: Option<&str>,
    source_url_override: Option<&str>,
) -> Result<(Value, Option<String>), McpError> {
    let obj = content.as_object().ok_or_else(|| {
        McpError::InvalidParams(format!(
            "content for kind 'pr' must be a JSON object. Minimal valid example: {}",
            minimal_content_example(WidgetArtifactKind::Pr)
        ))
    })?;

    let pr_url_raw = obj
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(source_url_override)
        .ok_or_else(|| {
            McpError::InvalidParams(format!(
                "content for kind 'pr' must include a valid http(s) 'url' (or top-level sourceUrl). Minimal valid example: {}",
                minimal_content_example(WidgetArtifactKind::Pr)
            ))
        })?;
    let validated_url = validate_artifact_source_url(pr_url_raw)?;

    let number = obj.get("number").and_then(|v| {
        v.as_u64().map(|n| n.to_string()).or_else(|| {
            v.as_str()
                .map(|s| s.trim().trim_start_matches('#').to_string())
        })
    });
    let pr_title = obj
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(title);
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("open");
    let branch = obj
        .get("branch")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let base = obj
        .get("base")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ci = obj
        .get("ci")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let pr_summary = obj
        .get("summary")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(summary_override);
    let files_changed = obj.get("filesChanged").and_then(Value::as_u64);
    let additions = obj.get("additions").and_then(Value::as_u64);
    let deletions = obj.get("deletions").and_then(Value::as_u64);

    let mut subtitle_parts = Vec::new();
    if let Some(ref num) = number {
        subtitle_parts.push(format!("#{num}"));
    }
    match (branch, base) {
        (Some(b), Some(target)) => subtitle_parts.push(format!("{b} → {target}")),
        (Some(b), None) => subtitle_parts.push(b.to_string()),
        (None, Some(target)) => subtitle_parts.push(format!("→ {target}")),
        (None, None) => {}
    }

    let mut blocks: Vec<Value> = Vec::new();

    let mut kpi_children: Vec<Value> = Vec::new();
    if let Some(files) = files_changed {
        kpi_children.push(json!({
            "type": "kpi",
            "label": "Files",
            "value": files,
            "tone": "accent"
        }));
    }
    if additions.is_some() || deletions.is_some() {
        let add = additions.unwrap_or(0);
        let del = deletions.unwrap_or(0);
        kpi_children.push(json!({
            "type": "kpi",
            "label": "Diff",
            "value": format!("+{add} / -{del}"),
            "tone": if del > add * 2 { "warning" } else { "success" }
        }));
    }
    if let Some(ci_state) = ci {
        kpi_children.push(json!({
            "type": "kpi",
            "label": "CI",
            "value": ci_state,
            "tone": map_ci_tone(ci_state)
        }));
    }
    if !kpi_children.is_empty() {
        blocks.push(json!({
            "type": "row",
            "gap": "sm",
            "children": kpi_children
        }));
    }

    if let Some(summary_text) = pr_summary {
        blocks.push(json!({
            "type": "markdown",
            "content": summary_text
        }));
    }

    if let Some(raw_checklist) = obj.get("checklist").and_then(Value::as_array) {
        let mut checklist_items = Vec::new();
        for (idx, item) in raw_checklist.iter().enumerate() {
            if let Some(label) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                checklist_items.push(json!({
                    "id": format!("chk-{idx}"),
                    "label": label,
                    "checked": false
                }));
            } else if let Some(rec) = item.as_object() {
                let Some(label) = rec
                    .get("label")
                    .or_else(|| rec.get("text"))
                    .or_else(|| rec.get("title"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let mut entry = Map::new();
                entry.insert(
                    "id".into(),
                    json!(rec
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or(&format!("chk-{idx}"))),
                );
                entry.insert("label".into(), json!(label));
                entry.insert(
                    "checked".into(),
                    json!(rec.get("checked").and_then(Value::as_bool).unwrap_or(false)),
                );
                if let Some(meta) = rec.get("meta").and_then(Value::as_str) {
                    entry.insert("meta".into(), json!(meta));
                }
                if let Some(tone) = rec.get("tone").and_then(Value::as_str) {
                    entry.insert("tone".into(), json!(tone));
                }
                checklist_items.push(Value::Object(entry));
            }
        }
        if !checklist_items.is_empty() {
            blocks.push(json!({
                "type": "checklist",
                "label": "Checklist",
                "items": checklist_items
            }));
        }
    }

    let link_label = match &number {
        Some(num) => format!("Pull Request #{num}"),
        None => "Pull Request".to_string(),
    };
    blocks.push(json!({
        "type": "markdown",
        "content": format!("[{link_label} ↗]({validated_url})")
    }));

    let mut state = Map::new();
    state.insert("title".into(), json!(pr_title));
    if !subtitle_parts.is_empty() {
        state.insert("subtitle".into(), json!(subtitle_parts.join(" · ")));
    }
    state.insert("badge".into(), json!(status.to_ascii_uppercase()));
    state.insert("badgeTone".into(), json!(map_pr_status_tone(status)));
    state.insert("blocks".into(), Value::Array(blocks));
    state.insert("pr".into(), Value::Object(obj.clone()));

    Ok((Value::Object(state), Some(validated_url)))
}

fn build_rich_state(
    title: &str,
    content: &Value,
    summary: Option<&str>,
    source_path: Option<&str>,
) -> Result<Value, McpError> {
    let example = minimal_content_example(WidgetArtifactKind::Rich);
    let obj = content.as_object().ok_or_else(|| {
        McpError::InvalidParams(format!(
            "content for kind 'rich' must be a SchemaCard body object. Minimal valid example: {example}"
        ))
    })?;
    let blocks = obj.get("blocks").and_then(Value::as_array).ok_or_else(|| {
        McpError::InvalidParams(format!(
            "content for kind 'rich' must include a non-empty 'blocks' array. Minimal valid example: {example}"
        ))
    })?;
    if blocks.is_empty() || !blocks.iter().all(Value::is_object) {
        return Err(McpError::InvalidParams(format!(
            "content.blocks for kind 'rich' must be a non-empty array of block objects. Minimal valid example: {example}"
        )));
    }

    let mut state = obj.clone();
    if let Some(raw_surface) = state.get("surface").cloned() {
        match validate_rich_surface_value(&raw_surface)? {
            Some(norm) => {
                state.insert("surface".into(), json!(norm));
            }
            None => {
                state.remove("surface");
            }
        }
    }
    if let Some(raw_ink) = state.get("inkStyle").cloned() {
        match validate_rich_ink_style_value(&raw_ink)? {
            Some(norm) => {
                state.insert("inkStyle".into(), json!(norm));
            }
            None => {
                state.remove("inkStyle");
            }
        }
    }
    if let Some(normalized_blocks) = state.get_mut("blocks").and_then(Value::as_array_mut) {
        for block in normalized_blocks.iter_mut() {
            normalize_rich_block(block, 0)?;
        }
        assign_missing_sketch_block_ids(normalized_blocks);
    }
    state
        .entry("title".to_string())
        .or_insert_with(|| json!(title));
    if !state.contains_key("subtitle") {
        if let Some(sub) = summary {
            state.insert("subtitle".into(), json!(sub));
        }
    }
    if !state.contains_key("footer") {
        if let Some(path) = source_path {
            state.insert("footer".into(), json!(path));
        }
    }
    Ok(Value::Object(state))
}

impl McpServer {
    pub(super) fn canvas_deliver_tool_definition() -> Value {
        json!({
            "name": "canvas_deliver",
            "description": "Deliver/update an artifact card by artifactId to hold full reports, then keep chat to a concise brief (1-3 sentence). Minimal valid content by kind: rich={\"blocks\":[{\"type\":\"kpi\",\"label\":\"Status\",\"value\":\"OK\"}]}, pr={\"url\":\"https://...\",\"status\":\"open\"}, graph={}, markdown=\"# Title\", html=\"<html>...</html>\" (or sourcePath). Match [Pulse Hub Context] or canvas_context.appLocale unless explicitly requested by the user; keep code/paths verbatim.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId", "kind", "title"],
                "properties": {
                    "artifactId": { "type": "string", "description": "Stable ID for updates" },
                    "kind": { "type": "string", "enum": ["markdown", "html", "pr", "rich", "graph"] },
                    "title": { "type": "string" },
                    "content": {
                        "description": "rich={blocks,surface?,inkStyle?,subtitle?,badge?,badgeTone?,footer?,metrics?,items?}; pr={url,number?,status?,branch?,base?,ci?,summary?,filesChanged?,additions?,deletions?,checklist?}; graph={groups?,nodes?,edges?,milestones?,ops?}; markdown/html=string",
                        "oneOf": [
                            { "type": "string" },
                            deliver_content_object_schema()
                        ]
                    },
                    "sourceSessionId": { "type": "string" },
                    "canvasId": { "type": "string" },
                    "summary": { "type": "string" },
                    "sourceUrl": { "type": "string" },
                    "sourcePath": { "type": "string", "description": "Local file path (md/html can omit content)" },
                    "liveProposal": {
                        "type": "object",
                        "additionalProperties": true,
                        "description": "Live proposal ({resolvers?,sources?,topics?,permissions?,actions?,acpFeedback?})"
                    },
                    "w": { "type": "integer", "minimum": 240, "maximum": 1600 },
                    "h": { "type": "integer", "minimum": 160, "maximum": 1200 }
                }
            }
        })
    }

    pub(super) fn tool_canvas_deliver(
        &self,
        args: Value,
        caller: Option<&ResolvedCallerSession>,
    ) -> Result<Value, McpError> {
        let raw_artifact_id = args
            .get("artifactId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'artifactId'".into()))?;
        let raw_sanitized_slug = sanitize_artifact_slug(raw_artifact_id)?;

        let raw_kind = args
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(|| McpError::InvalidParams("missing 'kind'".into()))?;
        let kind = WidgetArtifactKind::parse(raw_kind).ok_or_else(|| {
            McpError::InvalidParams(format!(
                "unsupported artifact kind '{raw_kind}' (expected markdown, html, pr, rich, or graph)"
            ))
        })?;

        let title = args
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| McpError::InvalidParams("missing 'title'".into()))?;
        if contains_control_chars(title) || title.len() > 200 {
            return Err(McpError::InvalidParams(
                "invalid 'title' (must be <= 200 chars with no control characters)".into(),
            ));
        }

        let explicit_source_path = read_optional_trimmed_string(&args, "sourcePath", 1024)?;

        let fallback_empty_graph = json!({});
        let (normalized_content, loaded_file_meta, content_was_explicit) = match args
            .get("content")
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
                    return Err(McpError::InvalidParams(format!(
                            "missing 'content' (or 'sourcePath') for kind '{}'. Minimal valid example: {}",
                            kind.as_str(),
                            minimal_content_example(kind)
                        )));
                };
                let read =
                    read_validated_artifact_source(kind, raw_path).map_err(|err| match err {
                        BusError::InvalidArtifactSource(msg) => McpError::InvalidParams(msg),
                        other => McpError::Bus(other),
                    })?;
                let text = read.content.clone();
                (Value::String(text), Some(read), false)
            }
            None => {
                return Err(McpError::InvalidParams(format!(
                    "missing 'content' for kind '{}'. Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
        };
        let content = &normalized_content;

        let explicit_source_session_id =
            read_optional_trimmed_string(&args, "sourceSessionId", 128)?;
        let explicit_canvas_id = read_optional_trimmed_string(&args, "canvasId", 128)?;
        let summary = read_optional_trimmed_string(&args, "summary", 400)?;
        let explicit_rich_note = if kind == WidgetArtifactKind::Rich {
            match read_optional_trimmed_string(&args, "note", widget_pkg::MAX_RICH_NOTE_LEN)? {
                Some(n) => Some(n),
                None => match content.get("note") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(ref raw)) => widget_pkg::sanitize_rich_step_note(Some(raw))?,
                    Some(_) => {
                        return Err(McpError::InvalidParams(
                            "'content.note' must be a string".into(),
                        ));
                    }
                },
            }
        } else {
            None
        };
        let rich_step_note = explicit_rich_note.or_else(|| summary.clone());
        let explicit_source_url = match read_optional_trimmed_string(&args, "sourceUrl", 2048)? {
            Some(raw) => Some(validate_artifact_source_url(&raw)?),
            None => None,
        };
        let requested_w =
            read_optional_dimension(&args, "w", MIN_ARTIFACT_WIDTH, MAX_ARTIFACT_WIDTH)?;
        let requested_h =
            read_optional_dimension(&args, "h", MIN_ARTIFACT_HEIGHT, MAX_ARTIFACT_HEIGHT)?;

        let explicit_live_proposal: Option<ArtifactLiveProposal> = match args.get("liveProposal") {
            None | Some(Value::Null) => None,
            Some(raw_proposal) => {
                if !raw_proposal.is_object() {
                    return Err(McpError::InvalidParams(
                        "'liveProposal' must be a JSON object".into(),
                    ));
                }
                let parsed: ArtifactLiveProposal = serde_json::from_value(raw_proposal.clone())
                    .map_err(|e| McpError::InvalidParams(format!("invalid 'liveProposal': {e}")))?;
                // Strict widget-pkg static validation before anything touches SQLite or EventBus.
                parsed.validate(&json!({}))?;
                Some(parsed)
            }
        };

        let store = self.bus.store();
        let is_observer_caller = caller.is_some_and(|c| c.is_observer);
        let effective_artifact_id = if let Some(obs) = caller.filter(|c| c.is_observer) {
            resolve_observer_artifact_id(
                store,
                &obs.session_id,
                kind,
                raw_artifact_id,
                &raw_sanitized_slug,
            )?
        } else {
            raw_artifact_id.to_string()
        };
        let sanitized_slug = sanitize_artifact_slug(&effective_artifact_id)?;
        let widget_id = format!("{ARTIFACT_WIDGET_ID_PREFIX}{sanitized_slug}");

        let existing_widget = store.get_widget(&widget_id)?;
        let updated = existing_widget.is_some();
        let next_version = existing_widget
            .as_ref()
            .and_then(|pkg| pkg.manifest.artifact.as_ref())
            .map_or(1, |meta| meta.version.saturating_add(1));

        let source_session_id = if is_observer_caller {
            let target_sid = caller.map(|c| c.session_id.clone());
            if let Some(existing_owner) = existing_widget
                .as_ref()
                .and_then(|pkg| pkg.manifest.artifact.as_ref())
                .and_then(|meta| meta.source_session_id.as_deref())
            {
                if target_sid.as_deref() != Some(existing_owner) {
                    return Err(McpError::ObserverToolForbidden(format!(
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
                .or_else(|| caller.map(|c| c.session_id.clone()))
        };

        let target_canvas = if let Some(ref cid) = explicit_canvas_id {
            self.resolve_target_canvas(Some(cid))?
        } else if let Some(ref sid) = source_session_id {
            if sid == ACP_DRAWER_SESSION_ID {
                self.resolve_target_canvas(None)?
            } else if let Some(live) = self.bus.acp_state().get_live_session(sid) {
                if let Some(session_canvas) = store.get_canvas(&live.canvas_id)? {
                    session_canvas
                } else {
                    self.resolve_target_canvas(None)?
                }
            } else if let Some(session_rec) = self.acp_service.get_stored_session(sid, 10)? {
                if let Some(session_canvas) = store.get_canvas(&session_rec.canvas_id)? {
                    session_canvas
                } else {
                    self.resolve_target_canvas(None)?
                }
            } else {
                self.resolve_target_canvas(None)?
            }
        } else {
            self.resolve_target_canvas(None)?
        };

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
                        McpError::InvalidParams(format!(
                            "content for kind '{}' must be a non-empty string. Minimal valid example: {}",
                            kind.as_str(),
                            minimal_content_example(kind)
                        ))
                    })?;
                let ext = managed_extension_for_kind(kind)
                    .map_err(|e| McpError::InvalidParams(e.to_string()))?;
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

        let existing_artifact = existing_widget
            .as_ref()
            .and_then(|pkg| pkg.manifest.artifact.as_ref());
        let was_active =
            existing_artifact.is_some_and(|meta| meta.live_status == ArtifactLiveStatus::Active);

        let (
            resolved_live_proposal,
            resolved_live_status,
            resolved_permissions,
            resolved_sources,
            resolved_resolvers,
            resolved_topics,
            resolved_actions,
            permission_reset,
            should_schedule_sources,
        ) = match explicit_live_proposal {
            Some(proposal) => {
                if was_active {
                    let prev_pkg = existing_widget
                        .as_ref()
                        .expect("active artifact must exist");
                    let granted = &prev_pkg.manifest.permissions;
                    let prev_art = existing_artifact.expect("active artifact metadata");
                    let perms_ok = proposal.permissions.is_subset_of(granted);
                    let resolvers_ok = proposal.resolvers.is_empty()
                        || proposal.resolvers == prev_pkg.manifest.resolvers;
                    let feedback_ok = proposal.is_acp_feedback_within_approved(
                        prev_art.live_proposal.as_ref(),
                        prev_art.source_session_id.as_deref(),
                        source_session_id.as_deref(),
                    );
                    if perms_ok && resolvers_ok && feedback_ok {
                        let non_push = proposal.non_push_sources();
                        let topics = proposal.resolved_topics();
                        let perms = proposal.permissions.clone();
                        let resolvers = proposal.resolvers.clone();
                        let actions = proposal.actions.clone();
                        (
                            Some(proposal),
                            ArtifactLiveStatus::Active,
                            perms,
                            non_push,
                            resolvers,
                            topics,
                            actions,
                            false,
                            true,
                        )
                    } else {
                        // Privilege scope, resolvers, or acpFeedback expanded/changed: revoke active sources & feedback and require re-approval.
                        (
                            Some(proposal),
                            ArtifactLiveStatus::PendingApproval,
                            WidgetPermissions::default(),
                            vec![],
                            vec![],
                            vec![],
                            vec![],
                            true,
                            false,
                        )
                    }
                } else {
                    // Always land new or inactive live proposals with zero permissions and no running sources.
                    (
                        Some(proposal),
                        ArtifactLiveStatus::PendingApproval,
                        WidgetPermissions::default(),
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        false,
                        false,
                    )
                }
            }
            None => {
                if was_active {
                    let prev_pkg = existing_widget
                        .as_ref()
                        .expect("active artifact must exist");
                    let prev_art = existing_artifact.expect("active artifact metadata");
                    (
                        prev_art.live_proposal.clone(),
                        ArtifactLiveStatus::Active,
                        prev_pkg.manifest.permissions.clone(),
                        prev_pkg.manifest.sources.clone(),
                        prev_pkg.manifest.resolvers.clone(),
                        prev_pkg.manifest.topics.clone(),
                        prev_pkg.manifest.actions.clone(),
                        false,
                        true,
                    )
                } else if let Some(prev_art) = existing_artifact {
                    (
                        prev_art.live_proposal.clone(),
                        prev_art.live_status,
                        WidgetPermissions::default(),
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        false,
                        false,
                    )
                } else {
                    (
                        None,
                        ArtifactLiveStatus::Static,
                        WidgetPermissions::default(),
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        false,
                        false,
                    )
                }
            }
        };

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
            live_proposal: resolved_live_proposal,
            live_status: resolved_live_status,
            archived_at: None,
            archived_from_canvas_id: None,
        };

        let logic_js = if artifact_meta.live_status == ArtifactLiveStatus::Active {
            if let Some(proposal) = artifact_meta.live_proposal.as_ref() {
                build_artifact_live_logic_js(
                    &artifact_meta,
                    title,
                    summary.as_deref().or(proposal.summary.as_deref()),
                    proposal,
                )?
            } else {
                build_artifact_static_logic_js(&artifact_meta, title, summary.as_deref())?
            }
        } else {
            build_artifact_static_logic_js(&artifact_meta, title, summary.as_deref())?
        };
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
            default_size: WidgetSize {
                w: init_w,
                h: init_h,
            },
            topics: resolved_topics,
            sources: resolved_sources,
            resolvers: resolved_resolvers,
            permissions: resolved_permissions,
            config_schema: json!({}),
            actions: resolved_actions,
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
                BusError::InvalidArtifactSource(msg) => McpError::InvalidParams(msg),
                other => McpError::Bus(other),
            })?;
            artifact_meta.source_path = Some(written.path);
            artifact_meta.source_mtime_ms = Some(written.mtime_ms);
            artifact_meta.source_hash = Some(written.hash);
            artifact_meta.source_managed = Some(true);
            pkg.manifest.artifact = Some(artifact_meta.clone());
            let refreshed_logic_js = if artifact_meta.live_status == ArtifactLiveStatus::Active {
                if let Some(proposal) = artifact_meta.live_proposal.as_ref() {
                    build_artifact_live_logic_js(
                        &artifact_meta,
                        title,
                        summary.as_deref().or(proposal.summary.as_deref()),
                        proposal,
                    )?
                } else {
                    build_artifact_static_logic_js(&artifact_meta, title, summary.as_deref())?
                }
            } else {
                build_artifact_static_logic_js(&artifact_meta, title, summary.as_deref())?
            };
            pkg.logic_js = Some(refreshed_logic_js);
            pkg.validate()?;
        }

        let existing_layouts = store.list_layouts_for_canvas(&target_canvas.id)?;
        let existing_layout = existing_layouts
            .iter()
            .find(|item| item.widget_id == widget_id)
            .cloned();

        let layout_item = if let Some(mut preserved) = existing_layout {
            preserved.visible = true;
            preserved
        } else {
            let mut occupied: Vec<RenderedBox> = Vec::new();
            let mut sibling_boxes: Vec<RenderedBox> = Vec::new();
            let mut max_z: i32 = 0;

            for layout in &existing_layouts {
                if !layout.visible {
                    continue;
                }
                let existing_pkg = store.get_widget(&layout.widget_id)?;
                let mut rbox = compute_rendered_box(layout, existing_pkg.as_ref());
                if existing_pkg
                    .as_ref()
                    .and_then(|p| p.manifest.artifact.as_ref())
                    .is_some()
                {
                    rbox.height += ARTIFACT_SOURCE_BAR_CHROME_HEIGHT;
                }
                if let Some(ref sid) = source_session_id {
                    if existing_pkg
                        .as_ref()
                        .and_then(|p| p.manifest.artifact.as_ref())
                        .and_then(|a| a.source_session_id.as_deref())
                        == Some(sid.as_str())
                    {
                        sibling_boxes.push(rbox);
                    }
                }
                occupied.push(rbox);
                max_z = max_z.max(layout.z_index);
            }

            let mut parent_anchor: Option<(RenderedBox, bool)> = None;
            let acp_cards = self
                .acp_service
                .list_stored_sessions(Some(&target_canvas.id))?;
            for card in acp_cards {
                if !card.visible
                    || card.archived
                    || card.archived_at.is_some()
                    || card.session_id == ACP_DRAWER_SESSION_ID
                {
                    continue;
                }
                let card_box = compute_acp_card_rendered_box(&card);
                if let Some(ref sid) = source_session_id {
                    if card.session_id == *sid {
                        parent_anchor = Some((card_box, card.pinned));
                    } else if card.parent_session_id.as_deref() == Some(sid.as_str()) {
                        sibling_boxes.push(card_box);
                    }
                }
                occupied.push(card_box);
                max_z = max_z.max(card.z_index);
            }

            let (x, y) = match parent_anchor {
                Some((parent_box, parent_pinned)) => find_non_overlapping_child_card_slot(
                    &occupied,
                    ChildSlotParentAnchor {
                        rendered_box: parent_box,
                        pinned: parent_pinned,
                        sibling_boxes: &sibling_boxes,
                    },
                    init_w,
                    init_h,
                    ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
                    None,
                ),
                None => find_non_overlapping_card_slot(
                    &occupied,
                    init_w,
                    init_h,
                    ARTIFACT_SOURCE_BAR_CHROME_HEIGHT,
                    None,
                ),
            };

            CanvasLayoutItem {
                canvas_id: target_canvas.id.clone(),
                widget_id: widget_id.clone(),
                x,
                y,
                w: init_w,
                h: init_h,
                visible: true,
                z_index: max_z + 1,
                pinned: false,
            }
        };

        let (final_state, layout_warnings) = if let Some(initial_ops) = pending_graph_ops {
            let actor = match source_session_id.as_deref() {
                Some(sid) => self
                    .acp_service
                    .get_stored_session(sid, 10)?
                    .map(|rec| rec.title)
                    .or_else(|| self.bus.acp_state().get_live_session(sid).map(|m| m.title)),
                None => None,
            };
            store.ensure_graph_branch(
                &effective_artifact_id,
                DEFAULT_GRAPH_BRANCH_ID,
                DEFAULT_GRAPH_BRANCH_ID,
                source_session_id.as_deref(),
                now_ms,
            )?;
            if !initial_ops.is_empty() {
                let initial_note = content
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                store.append_graph_ops(
                    &effective_artifact_id,
                    DEFAULT_GRAPH_BRANCH_ID,
                    source_session_id.as_deref(),
                    actor.as_deref(),
                    initial_note,
                    &initial_ops,
                    now_ms,
                )?;
            }
            let snapshot =
                store.get_graph_snapshot(&effective_artifact_id, Some(DEFAULT_GRAPH_BRANCH_ID))?;
            let mut graph_warnings = Vec::new();
            for node in &snapshot.projection.nodes {
                for w in widget_pkg::collect_sketch_layout_warnings_in_blocks(&node.blocks) {
                    if graph_warnings.len() < widget_pkg::MAX_SKETCH_LAYOUT_WARNINGS {
                        graph_warnings.push(w);
                    }
                }
            }
            (
                build_graph_widget_state(
                    title,
                    summary.as_deref(),
                    pkg.manifest
                        .artifact
                        .as_ref()
                        .and_then(|a| a.source_path.as_deref()),
                    &snapshot,
                ),
                graph_warnings,
            )
        } else {
            let rich_warnings = initial_state
                .get("blocks")
                .and_then(Value::as_array)
                .map(|b| widget_pkg::collect_sketch_layout_warnings_in_blocks(b))
                .unwrap_or_default();
            (initial_state, rich_warnings)
        };

        store.upsert_widget(&pkg, now_ms)?;
        store.save_widget_state(&widget_id, &final_state, now_ms)?;
        let rich_step_meta = if kind == WidgetArtifactKind::Rich {
            Some(store.append_rich_step(
                &effective_artifact_id,
                rich_step_note.as_deref(),
                &final_state,
                now_ms,
            )?)
        } else {
            None
        };
        store.upsert_layout(&layout_item)?;

        if should_schedule_sources {
            if pkg.manifest.sources.is_empty() {
                self.bus.stop_widget_sources(&widget_id);
            } else {
                self.bus.schedule_widget_sources(&pkg)?;
            }
            self.bus
                .sync_active_artifact_feedback_rules(&pkg, "mcp:canvas_deliver")?;
        } else {
            self.bus.stop_widget_sources(&widget_id);
            if permission_reset {
                let _ = self
                    .bus
                    .disable_artifact_feedback_rules(&widget_id, "mcp:canvas_deliver")?;
            }
        }

        let rendered_entry = compute_rendered_layout_entry(&layout_item, Some(&pkg));
        let has_live_proposal = artifact_meta.live_proposal.is_some();

        let mut widget_updated_payload = json!({
            "widgetId": widget_id,
            "artifactId": effective_artifact_id,
            "kind": kind.as_str(),
            "version": next_version,
            "sourceSessionId": source_session_id,
            "canvasId": target_canvas.id,
            "updated": updated,
            "liveStatus": artifact_meta.live_status.as_str(),
            "hasLiveProposal": has_live_proposal,
            "permissionReset": permission_reset,
        });
        if let Some(ref sp) = artifact_meta.source_path {
            if let Some(obj) = widget_updated_payload.as_object_mut() {
                obj.insert("sourcePath".into(), json!(sp));
                if let Some(mtime) = artifact_meta.source_mtime_ms {
                    obj.insert("sourceMtimeMs".into(), json!(mtime));
                }
                if let Some(ref hash) = artifact_meta.source_hash {
                    obj.insert("sourceHash".into(), json!(hash));
                }
                if let Some(managed) = artifact_meta.source_managed {
                    obj.insert("sourceManaged".into(), json!(managed));
                }
            }
        }
        if let (Some(obj), Some(ref step)) =
            (widget_updated_payload.as_object_mut(), &rich_step_meta)
        {
            obj.insert("stepSeq".into(), json!(step.seq));
        }
        self.bus.publish(
            "hub.widget.updated",
            widget_updated_payload,
            "mcp:canvas_deliver",
        );
        self.bus.publish(
            "hub.layout.updated",
            json!({
                "canvasId": target_canvas.id,
                "items": [&layout_item],
            }),
            "mcp:canvas_deliver",
        );

        tracing::info!(
            widget_id = %widget_id,
            artifact_id = %effective_artifact_id,
            kind = %kind.as_str(),
            version = next_version,
            canvas_id = %target_canvas.id,
            updated,
            live_status = %artifact_meta.live_status.as_str(),
            permission_reset,
            "delivered canvas artifact card via MCP"
        );

        let app_locale = store
            .load_desktop_settings()?
            .locale
            .resolve_with(detect_system_locale);
        let reply_hint = build_canvas_deliver_reply_hint(title, app_locale);

        let mut response = json!({
            "ok": true,
            "widgetId": widget_id,
            "artifactId": effective_artifact_id,
            "title": title,
            "kind": kind.as_str(),
            "version": next_version,
            "sourceSessionId": source_session_id,
            "canvasId": target_canvas.id,
            "updated": updated,
            "liveStatus": artifact_meta.live_status.as_str(),
            "hasLiveProposal": has_live_proposal,
            "permissionReset": permission_reset,
            "replyHint": reply_hint,
            "layout": {
                "canvasId": layout_item.canvas_id,
                "widgetId": layout_item.widget_id,
                "x": layout_item.x,
                "y": layout_item.y,
                "w": layout_item.w,
                "h": layout_item.h,
                "visible": layout_item.visible,
                "zIndex": layout_item.z_index,
                "pinned": layout_item.pinned,
                "renderedBox": rendered_entry.rendered_box,
            }
        });
        if let Some(ref sp) = artifact_meta.source_path {
            if let Some(obj) = response.as_object_mut() {
                obj.insert("sourcePath".into(), json!(sp));
                if let Some(mtime) = artifact_meta.source_mtime_ms {
                    obj.insert("sourceMtimeMs".into(), json!(mtime));
                }
                if let Some(ref hash) = artifact_meta.source_hash {
                    obj.insert("sourceHash".into(), json!(hash));
                }
                if let Some(managed) = artifact_meta.source_managed {
                    obj.insert("sourceManaged".into(), json!(managed));
                }
            }
        }
        if let (Some(obj), Some(ref step)) = (response.as_object_mut(), &rich_step_meta) {
            obj.insert("stepSeq".into(), json!(step.seq));
        }
        if kind == WidgetArtifactKind::Rich {
            if let Some(blocks) = final_state.get("blocks").and_then(Value::as_array) {
                let sketch_ids = collect_sketch_block_ids(blocks);
                if !sketch_ids.is_empty() {
                    if let Some(obj) = response.as_object_mut() {
                        obj.insert("sketchBlockIds".into(), json!(sketch_ids));
                    }
                }
            }
        }
        if !layout_warnings.is_empty() {
            if let Some(obj) = response.as_object_mut() {
                obj.insert("layoutWarnings".into(), json!(layout_warnings));
            }
        }
        Ok(response)
    }
}
