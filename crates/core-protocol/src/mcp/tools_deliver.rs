use super::tools_graph::{graph_content_object_schema, graph_enum_hint, parse_initial_graph_ops};
use super::{McpError, McpServer, ResolvedCallerSession};
use crate::acp::ACP_DRAWER_SESSION_ID;
use crate::layout::{
    compute_acp_card_rendered_box, compute_rendered_box, compute_rendered_layout_entry,
    find_non_overlapping_card_slot, find_non_overlapping_child_card_slot, ChildSlotParentAnchor,
    RenderedBox,
};
use core_bus::EventBus;
use serde_json::{json, Map, Value};
use widget_pkg::{
    build_artifact_live_logic_js, build_artifact_static_logic_js, build_graph_widget_state,
    contains_control_chars, validate_artifact_source_url, ArtifactLiveProposal, ArtifactLiveStatus,
    CanvasLayoutItem, RendererKind, ResolvedLocale, WidgetArtifactKind, WidgetArtifactMeta,
    WidgetManifest, WidgetPackage, WidgetPermissions, WidgetSize, DEFAULT_GRAPH_BRANCH_ID,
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

/// Canonical list of all 17 Rich Block types supported by SchemaCard (`src/components/schemaBlocks.ts`).
pub(super) const RICH_BLOCK_TYPES: &[&str] = &[
    "kpi",
    "progress",
    "sparkline",
    "bar_chart",
    "status_grid",
    "table",
    "checklist",
    "timeline",
    "log",
    "callout",
    "flow",
    "media_compare",
    "image",
    "markdown",
    "row",
    "grid",
    "tabs",
];

/// Canonical `SchemaTone` values accepted by SchemaCard (`src/components/schemaBlocks.ts`).
const RICH_BADGE_TONES: &[&str] = &["success", "warning", "danger", "accent", "muted"];

const MAX_RICH_BLOCK_NORMALIZE_DEPTH: usize = 16;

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

fn rich_blocks_hint() -> &'static str {
    "Data: kpi(label,value,unit?,delta?,hint?,tone?), progress(label,value,max?,detail?), sparkline(values,variant?,valueLabel?), bar_chart(items:[{label,value,compareValue?,tone?}],unit?,showDelta?); \
     Status: callout(title,detail?,badge?,tone?), flow(label?,direction?:LR|TB,nodes:[{id,label,sublabel?,tone?,targetTab?}],edges:[{from,to,label?,dashed?,tone?}]), status_grid(items,columns?), table(columns,rows,compact?), checklist(items:[{label,checked,meta?}]), timeline(items:[{title,status?,time?,detail?,badge?}],compact?), log(entries); \
     Media: media_compare(mode?:slider|gallery,before/after,items,columns?), image(src,alt?,caption?), markdown(content); \
     Layout: row(children,gap?), grid(columns?,children,gap?), tabs(tabs:[{id,label,badge?,blocks}],defaultTab?)"
}

fn deliver_content_object_schema() -> Value {
    let mut schema = graph_content_object_schema();
    if let Some(obj) = schema.as_object_mut() {
        obj.insert("additionalProperties".into(), json!(true));
        obj.insert(
            "description".into(),
            json!(
                "Structured object payload when kind is 'rich', 'pr', or 'graph'. \
                 For kind='rich', pass { blocks, subtitle?, badge?, badgeTone?, footer?, metrics?, items? }; \
                 for kind='pr', pass { url, number?, title?, status?, branch?, base?, ci?, summary?, filesChanged?, additions?, deletions?, checklist? }; \
                 for kind='graph', pass {} or initial { groups?, nodes?, edges?, milestones?, ops? }."
            ),
        );
        if let Some(props) = obj.get_mut("properties").and_then(Value::as_object_mut) {
            // SchemaCard Rich artifact top-level fields (kind='rich')
            props.insert(
                "subtitle".into(),
                json!({
                    "type": "string",
                    "description": "Optional subtitle displayed beneath the card title (kind='rich')."
                }),
            );
            props.insert(
                "badge".into(),
                json!({
                    "type": "string",
                    "description": "Optional status badge label displayed in the card header (kind='rich')."
                }),
            );
            props.insert(
                "badgeTone".into(),
                json!({
                    "type": "string",
                    "enum": RICH_BADGE_TONES,
                    "description": format!(
                        "Optional semantic tone for the header badge (kind='rich'). Allowed values: {}.",
                        RICH_BADGE_TONES.join(", ")
                    )
                }),
            );
            props.insert(
                "footer".into(),
                json!({
                    "type": "string",
                    "description": "Optional footer caption or file path displayed at the bottom of the card (kind='rich')."
                }),
            );
            props.insert(
                "metrics".into(),
                json!({
                    "type": "array",
                    "description": "Optional key-value metric rows rendered below blocks (kind='rich').",
                    "items": {
                        "type": "object",
                        "required": ["label", "value"],
                        "additionalProperties": true,
                        "properties": {
                            "label": { "type": "string" },
                            "value": { "type": "string" },
                            "tone": {
                                "type": "string",
                                "description": format!(
                                    "Optional metric tone. Recommended values: {}.",
                                    RICH_BADGE_TONES.join(", ")
                                )
                            }
                        }
                    }
                }),
            );
            props.insert(
                "items".into(),
                json!({
                    "type": "array",
                    "description": "Optional feed/activity rows rendered below blocks (kind='rich').",
                    "items": {
                        "type": "object",
                        "required": ["title"],
                        "additionalProperties": true,
                        "properties": {
                            "title": { "type": "string" },
                            "detail": { "type": "string" },
                            "level": {
                                "type": "string",
                                "description": format!(
                                    "Optional severity/tone. Recommended values: {}.",
                                    RICH_BADGE_TONES.join(", ")
                                )
                            },
                            "time": { "type": "string" }
                        }
                    }
                }),
            );
            props.insert(
                "blocks".into(),
                json!({
                    "type": "array",
                    "minItems": 1,
                    "description": format!(
                        "Ordered SchemaCard Rich Blocks (kind='rich'). Allowed block types: {}.",
                        RICH_BLOCK_TYPES.join(", ")
                    ),
                    "items": {
                        "type": "object",
                        "required": ["type"],
                        "additionalProperties": true,
                        "properties": {
                            "type": {
                                "type": "string",
                                "enum": RICH_BLOCK_TYPES,
                                "description": format!(
                                    "Rich Block discriminator. Allowed values: {}.",
                                    RICH_BLOCK_TYPES.join(", ")
                                )
                            }
                        }
                    }
                }),
            );

            // Pull Request artifact top-level fields (kind='pr')
            props.insert(
                "url".into(),
                json!({
                    "type": "string",
                    "description": "Pull Request http(s) URL (required for kind='pr' unless top-level sourceUrl is provided)."
                }),
            );
            props.insert(
                "number".into(),
                json!({
                    "oneOf": [
                        { "type": "integer", "minimum": 1 },
                        { "type": "string" }
                    ],
                    "description": "Optional Pull Request number, e.g. 257 or '#257' (kind='pr')."
                }),
            );
            props.insert(
                "title".into(),
                json!({
                    "type": "string",
                    "description": "Optional Pull Request title overriding top-level title (kind='pr')."
                }),
            );
            props.insert(
                "status".into(),
                json!({
                    "type": "string",
                    "description": "Optional PR lifecycle status (kind='pr', defaults to 'open'). Recommended values: open, draft, wip, review, pending, approved, changes_requested, merged, closed, rejected."
                }),
            );
            props.insert(
                "branch".into(),
                json!({
                    "type": "string",
                    "description": "Optional head/source branch name (kind='pr')."
                }),
            );
            props.insert(
                "base".into(),
                json!({
                    "type": "string",
                    "description": "Optional base/target branch name, e.g. 'main' (kind='pr')."
                }),
            );
            props.insert(
                "ci".into(),
                json!({
                    "type": "string",
                    "description": "Optional CI check status (kind='pr'). Recommended values: passed, passing, success, running, pending, queued, in_progress, failed, failure, error."
                }),
            );
            props.insert(
                "summary".into(),
                json!({
                    "type": "string",
                    "description": "Optional markdown summary body for the PR card (kind='pr')."
                }),
            );
            props.insert(
                "filesChanged".into(),
                json!({
                    "type": "integer",
                    "minimum": 0,
                    "description": "Optional count of changed files (kind='pr')."
                }),
            );
            props.insert(
                "additions".into(),
                json!({
                    "type": "integer",
                    "minimum": 0,
                    "description": "Optional count of added lines (kind='pr')."
                }),
            );
            props.insert(
                "deletions".into(),
                json!({
                    "type": "integer",
                    "minimum": 0,
                    "description": "Optional count of deleted lines (kind='pr')."
                }),
            );
            props.insert(
                "checklist".into(),
                json!({
                    "type": "array",
                    "description": "Optional PR review/QA checklist (kind='pr'); accepts string items or { label, checked?, id?, meta?, tone? } objects.",
                    "items": {
                        "oneOf": [
                            { "type": "string" },
                            {
                                "type": "object",
                                "required": ["label"],
                                "additionalProperties": true,
                                "properties": {
                                    "id": { "type": "string" },
                                    "label": { "type": "string" },
                                    "checked": { "type": "boolean", "default": false },
                                    "meta": { "type": "string" },
                                    "tone": {
                                        "type": "string",
                                        "description": format!(
                                            "Optional semantic tone. Recommended values: {}.",
                                            RICH_BADGE_TONES.join(", ")
                                        )
                                    }
                                }
                            }
                        ]
                    }
                }),
            );
        }
    }
    schema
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

fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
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
        return Ok(format!("a-{}", fnv1a_64_hex(trimmed)));
    }
    if trimmed_slug.len() > 72 {
        let hash = fnv1a_64_hex(trimmed);
        return Ok(format!("{}-{}", &trimmed_slug[..56], &hash[..8]));
    }
    Ok(trimmed_slug)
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

fn normalize_rich_block(block: &mut Value, depth: usize) {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return;
    }
    let Some(obj) = block.as_object_mut() else {
        return;
    };
    let block_type = obj.get("type").and_then(Value::as_str).unwrap_or_default();
    if block_type == "table" {
        if let Some(cols) = obj.get_mut("columns").and_then(Value::as_array_mut) {
            normalize_table_columns(cols);
        }
        return;
    }
    if let Some(children) = obj.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            normalize_rich_block(child, depth + 1);
        }
    }
    if let Some(nested_blocks) = obj.get_mut("blocks").and_then(Value::as_array_mut) {
        for child in nested_blocks {
            normalize_rich_block(child, depth + 1);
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
                    normalize_rich_block(child, depth + 1);
                }
            }
        }
    }
}

fn build_markdown_state(
    title: &str,
    content: &Value,
    summary: Option<&str>,
    source_path: Option<&str>,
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
    if let Some(path) = source_path {
        state.insert("footer".into(), json!(path));
    }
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
    if let Some(normalized_blocks) = state.get_mut("blocks").and_then(Value::as_array_mut) {
        for block in normalized_blocks {
            normalize_rich_block(block, 0);
        }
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
            "description": "Deliver or update an independent artifact card (markdown, html, pr, rich, or graph) on a Pulse Hub canvas as a standard sandboxed Widget Package, linked to an optional sourceSessionId with automatic parent-adjacent placement and in-place version updates by artifactId. Optionally attach a liveProposal (local_command, http_poll, or push + optional controlled actions) which always lands in zero-permission pending_approval state until the user explicitly approves it on the desktop canvas. Minimal valid content by kind: rich={\"blocks\":[{\"type\":\"kpi\",\"label\":\"Status\",\"value\":\"OK\"}]}, pr={\"url\":\"https://github.com/org/repo/pull/1\",\"status\":\"open\"}, graph={\"nodes\":[{\"id\":\"n1\",\"title\":\"Root\"}]} or {}, markdown=\"# Title\", html=\"<!doctype html>...\". Use canvas_deliver to hold full reports, tables, charts, plans, PRs, and graphs, then keep the final chat reply to a concise brief (1-3 sentence outcome, card pointer, and decisions/next steps). Write user-facing display fields (title, summary, group/node titles & summaries, chart/KPI labels, timeline notes) in the language explicitly requested by the user, or otherwise match the active app locale (see [Pulse Hub Context] or canvas_context.appLocale); keep code symbols, file paths, and commands verbatim.",
            "inputSchema": {
                "type": "object",
                "required": ["artifactId", "kind", "title", "content"],
                "properties": {
                    "artifactId": {
                        "type": "string",
                        "description": "Stable artifact slug/ID; re-delivering the same artifactId updates the existing card in place, increments version (v2, v3...), and preserves user position/size"
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["markdown", "html", "pr", "rich", "graph"],
                        "description": "Artifact payload type: 'rich' (SchemaCard with 17 native UI blocks), 'html' (self-contained interactive html-sandbox string), 'graph' (Living Graph causal/topology object), 'pr' (structured PR card object), or 'markdown' (markdown document string)"
                    },
                    "title": {
                        "type": "string",
                        "description": "Display title for the delivered artifact card"
                    },
                    "content": {
                        "description": format!(
                            "Payload matching kind: \
                             'rich' -> {{ blocks, subtitle?, badge?, badgeTone?, footer?, metrics?, items? }} (17 blocks — {}); \
                             'html' -> self-contained single-file HTML string (interactive charts/prototypes in html-sandbox); \
                             'pr' -> {{ url, number?, title?, status?, branch?, base?, ci?, summary?, filesChanged?, additions?, deletions?, checklist? }}; \
                             'graph' -> {{}} or {{ groups?, nodes?, edges?, milestones?, ops? }} (graph enums — {}); \
                             'markdown' -> non-empty markdown string",
                            rich_blocks_hint(),
                            graph_enum_hint()
                        ),
                        "oneOf": [
                            {
                                "type": "string",
                                "description": "Non-empty markdown or single-file HTML string when kind is 'markdown' or 'html'."
                            },
                            deliver_content_object_schema()
                        ]
                    },
                    "sourceSessionId": {
                        "type": "string",
                        "description": "Optional originating ACP sessionId for canvas delivery lineage connector and adjacent placement"
                    },
                    "canvasId": {
                        "type": "string",
                        "description": "Optional target canvas ID (defaults to sourceSessionId's canvas when available, else active canvas)"
                    },
                    "summary": {
                        "type": "string",
                        "description": "Optional concise one-line summary/subtitle"
                    },
                    "sourceUrl": {
                        "type": "string",
                        "description": "Optional external http:// or https:// reference link"
                    },
                    "sourcePath": {
                        "type": "string",
                        "description": "Optional local source file path metadata"
                    },
                    "liveProposal": {
                        "type": "object",
                        "description": "Optional live refresh / control-plane proposal ({ topics?, sources?, permissions?, actions?, acpFeedback?, logicJs?, summary? }). Supports local_command, http_poll, push, controlled actions, and optional acpFeedback (routes monitor updates to an ACP session). Always lands in pending_approval until user confirms; expanding permissions or loosening acpFeedback resets to pending_approval.",
                        "properties": {
                            "topics": {
                                "type": "array",
                                "items": { "type": "string" }
                            },
                            "sources": {
                                "type": "array",
                                "items": { "type": "object", "additionalProperties": true }
                            },
                            "permissions": {
                                "type": "object",
                                "properties": {
                                    "commands": { "type": "array", "items": { "type": "string" } },
                                    "network": { "type": "array", "items": { "type": "string" } }
                                }
                            },
                            "actions": {
                                "type": "array",
                                "items": { "type": "object", "additionalProperties": true }
                            },
                            "acpFeedback": {
                                "description": "Optional auto-feedback rule(s) routing monitor updates to an ACP session ({ topic?, targetSessionId?, matchMode?, conditions?, promptTemplate?, cooldownSec?, dedupKeyTemplate?, dedupTtlSec?, summary? }).",
                                "oneOf": [
                                    { "type": "object", "additionalProperties": true },
                                    {
                                        "type": "array",
                                        "items": { "type": "object", "additionalProperties": true }
                                    }
                                ]
                            },
                            "logicJs": { "type": "string" },
                            "summary": { "type": "string" }
                        }
                    },
                    "w": {
                        "type": "integer",
                        "minimum": 240,
                        "maximum": 1600,
                        "description": "Optional initial content width in logical px (ignored on in-place updates)"
                    },
                    "h": {
                        "type": "integer",
                        "minimum": 160,
                        "maximum": 1200,
                        "description": "Optional initial content height in logical px (ignored on in-place updates)"
                    }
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
        let sanitized_slug = sanitize_artifact_slug(raw_artifact_id)?;
        let widget_id = format!("{ARTIFACT_WIDGET_ID_PREFIX}{sanitized_slug}");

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

        let fallback_empty_graph = json!({});
        let raw_content = match args.get("content").filter(|v| !v.is_null()) {
            Some(v) => v,
            None if kind == WidgetArtifactKind::Graph => &fallback_empty_graph,
            None => {
                return Err(McpError::InvalidParams(format!(
                    "missing 'content' for kind '{}'. Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
        };
        let normalized_content = normalize_structured_content(kind, raw_content)?;
        let content = &normalized_content;

        let explicit_source_session_id =
            read_optional_trimmed_string(&args, "sourceSessionId", 128)?;
        let explicit_canvas_id = read_optional_trimmed_string(&args, "canvasId", 128)?;
        let summary = read_optional_trimmed_string(&args, "summary", 400)?;
        let explicit_source_url = match read_optional_trimmed_string(&args, "sourceUrl", 2048)? {
            Some(raw) => Some(validate_artifact_source_url(&raw)?),
            None => None,
        };
        let source_path = read_optional_trimmed_string(&args, "sourcePath", 1024)?;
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
        let existing_widget = store.get_widget(&widget_id)?;
        let updated = existing_widget.is_some();
        let next_version = existing_widget
            .as_ref()
            .and_then(|pkg| pkg.manifest.artifact.as_ref())
            .map_or(1, |meta| meta.version.saturating_add(1));

        let source_session_id = explicit_source_session_id
            .or_else(|| {
                existing_widget
                    .as_ref()
                    .and_then(|pkg| pkg.manifest.artifact.as_ref())
                    .and_then(|meta| meta.source_session_id.clone())
            })
            .or_else(|| caller.map(|c| c.session_id.clone()));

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
            } else if let Some(session_rec) = store.get_acp_session(sid)? {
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

        let (default_w, default_h) = default_artifact_size(kind);
        let init_w = requested_w.unwrap_or(default_w);
        let init_h = requested_h.unwrap_or(default_h);

        let now_ms = EventBus::now_ms();
        let (renderer, view_js, view_html, initial_state, resolved_source_url, pending_graph_ops) =
            match kind {
                WidgetArtifactKind::Markdown => {
                    let state = build_markdown_state(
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
                WidgetArtifactKind::Html => {
                    let (html, state) = build_html_view_and_state(
                        title,
                        raw_artifact_id,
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
            resolved_topics,
            resolved_actions,
            permission_reset,
            should_schedule_sources,
        ) = match explicit_live_proposal {
            Some(proposal) => {
                if was_active {
                    let granted = &existing_widget
                        .as_ref()
                        .expect("active artifact must exist")
                        .manifest
                        .permissions;
                    let prev_art = existing_artifact.expect("active artifact metadata");
                    let perms_ok = proposal.permissions.is_subset_of(granted);
                    let feedback_ok = proposal.is_acp_feedback_within_approved(
                        prev_art.live_proposal.as_ref(),
                        prev_art.source_session_id.as_deref(),
                        source_session_id.as_deref(),
                    );
                    if perms_ok && feedback_ok {
                        let non_push = proposal.non_push_sources();
                        let topics = proposal.resolved_topics();
                        let perms = proposal.permissions.clone();
                        let actions = proposal.actions.clone();
                        (
                            Some(proposal),
                            ArtifactLiveStatus::Active,
                            perms,
                            non_push,
                            topics,
                            actions,
                            false,
                            true,
                        )
                    } else {
                        // Privilege scope or acpFeedback expanded/relaxed: revoke active sources & feedback and require re-approval.
                        (
                            Some(proposal),
                            ArtifactLiveStatus::PendingApproval,
                            WidgetPermissions::default(),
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
                        false,
                        false,
                    )
                }
            }
        };

        let artifact_meta = WidgetArtifactMeta {
            kind,
            source_session_id: source_session_id.clone(),
            artifact_id: raw_artifact_id.to_string(),
            version: next_version,
            source_url: resolved_source_url,
            source_path,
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
            author: "acp:canvas_deliver".into(),
            renderer,
            default_size: WidgetSize {
                w: init_w,
                h: init_h,
            },
            topics: resolved_topics,
            sources: resolved_sources,
            permissions: resolved_permissions,
            config_schema: json!({}),
            actions: resolved_actions,
            notification_presets: vec![],
            i18n: None,
            allow_ai_read: true,
            default_pinned: false,
            artifact: Some(artifact_meta.clone()),
        };

        let pkg = WidgetPackage {
            manifest,
            logic_js: Some(logic_js),
            view_js,
            view_html,
        };

        // Strict parity: 100% identical widget-pkg validation & static sandbox scan.
        pkg.validate()?;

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
            let acp_cards = store.list_acp_sessions(Some(&target_canvas.id))?;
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

        let final_state = if let Some(initial_ops) = pending_graph_ops {
            let actor = match source_session_id.as_deref() {
                Some(sid) => store
                    .get_acp_session(sid)?
                    .map(|rec| rec.title)
                    .or_else(|| self.bus.acp_state().get_live_session(sid).map(|m| m.title)),
                None => None,
            };
            store.ensure_graph_branch(
                raw_artifact_id,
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
                    raw_artifact_id,
                    DEFAULT_GRAPH_BRANCH_ID,
                    source_session_id.as_deref(),
                    actor.as_deref(),
                    initial_note,
                    &initial_ops,
                    now_ms,
                )?;
            }
            let snapshot =
                store.get_graph_snapshot(raw_artifact_id, Some(DEFAULT_GRAPH_BRANCH_ID))?;
            build_graph_widget_state(
                title,
                summary.as_deref(),
                pkg.manifest
                    .artifact
                    .as_ref()
                    .and_then(|a| a.source_path.as_deref()),
                &snapshot,
            )
        } else {
            initial_state
        };

        store.upsert_widget(&pkg, now_ms)?;
        store.save_widget_state(&widget_id, &final_state, now_ms)?;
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

        self.bus.publish(
            "hub.widget.updated",
            json!({
                "widgetId": widget_id,
                "artifactId": raw_artifact_id,
                "kind": kind.as_str(),
                "version": next_version,
                "sourceSessionId": source_session_id,
                "canvasId": target_canvas.id,
                "updated": updated,
                "liveStatus": artifact_meta.live_status.as_str(),
                "hasLiveProposal": has_live_proposal,
                "permissionReset": permission_reset,
            }),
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
            artifact_id = %raw_artifact_id,
            kind = %kind.as_str(),
            version = next_version,
            canvas_id = %target_canvas.id,
            updated,
            live_status = %artifact_meta.live_status.as_str(),
            permission_reset,
            "delivered canvas artifact card via MCP"
        );

        let app_locale = store.load_desktop_settings()?.locale.resolve();
        let reply_hint = build_canvas_deliver_reply_hint(title, app_locale);

        Ok(json!({
            "ok": true,
            "widgetId": widget_id,
            "artifactId": raw_artifact_id,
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
        }))
    }
}
