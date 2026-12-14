use super::blocks::assign_missing_sketch_block_ids;
use super::{minimal_content_example, MAX_RICH_BLOCK_NORMALIZE_DEPTH};
use crate::artifact::error::ArtifactServiceError;
use hub_contracts::artifact::{validate_artifact_source_url, WidgetArtifactKind};
use hub_contracts::validation::contains_control_chars;
use serde_json::{json, Map, Value};

pub fn validate_optional_trimmed_string(
    raw: Option<&str>,
    key: &str,
    max_len: usize,
) -> Result<Option<String>, ArtifactServiceError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > max_len || contains_control_chars(trimmed) {
        return Err(ArtifactServiceError::InvalidInput(format!(
            "invalid '{key}' (exceeds {max_len} chars or contains control characters)"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn validate_rich_surface_str(raw: &str) -> Result<String, ArtifactServiceError> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(ArtifactServiceError::InvalidInput(
            "'surface' must be 'card' or 'whiteboard'".into(),
        ));
    }
    match s.to_ascii_lowercase().as_str() {
        "card" => Ok("card".into()),
        "whiteboard" => Ok("whiteboard".into()),
        _ => Err(ArtifactServiceError::InvalidInput(format!(
            "invalid 'surface' '{s}' (expected 'card' or 'whiteboard')"
        ))),
    }
}

pub fn validate_rich_surface_value(raw: &Value) -> Result<Option<String>, ArtifactServiceError> {
    if raw.is_null() {
        return Ok(None);
    }
    let s = raw
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput("'surface' must be 'card' or 'whiteboard'".into())
        })?;
    validate_rich_surface_str(s).map(Some)
}

pub fn validate_rich_ink_style_str(raw: &str) -> Result<String, ArtifactServiceError> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(ArtifactServiceError::InvalidInput(
            "'inkStyle' must be 'clean' or 'hand'".into(),
        ));
    }
    match s.to_ascii_lowercase().as_str() {
        "clean" => Ok("clean".into()),
        "hand" => Ok("hand".into()),
        _ => Err(ArtifactServiceError::InvalidInput(format!(
            "invalid 'inkStyle' '{s}' (expected 'clean' or 'hand')"
        ))),
    }
}

pub fn validate_rich_ink_style_value(raw: &Value) -> Result<Option<String>, ArtifactServiceError> {
    if raw.is_null() {
        return Ok(None);
    }
    let s = raw
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput("'inkStyle' must be 'clean' or 'hand'".into())
        })?;
    validate_rich_ink_style_str(s).map(Some)
}

pub fn validate_block_faded(
    obj: &Map<String, Value>,
    context: &str,
) -> Result<(), ArtifactServiceError> {
    if let Some(val) = obj.get("faded").filter(|v| !v.is_null()) {
        if !val.is_boolean() {
            return Err(ArtifactServiceError::InvalidInput(format!(
                "{context} 'faded' must be a boolean"
            )));
        }
    }
    Ok(())
}

pub fn map_pr_status_tone(status: &str) -> &'static str {
    match status.trim().to_ascii_lowercase().as_str() {
        "merged" | "approved" => "success",
        "draft" | "wip" => "muted",
        "closed" | "rejected" | "changes_requested" => "danger",
        "review" | "pending" => "warning",
        _ => "accent",
    }
}

pub fn map_ci_tone(ci: &str) -> &'static str {
    match ci.trim().to_ascii_lowercase().as_str() {
        "pass" | "passed" | "passing" | "success" | "green" | "ok" => "success",
        "fail" | "failed" | "failing" | "failure" | "error" | "red" => "danger",
        "running" | "pending" | "queued" | "in_progress" | "yellow" => "warning",
        _ => "muted",
    }
}

pub fn normalize_structured_content(
    kind: WidgetArtifactKind,
    raw: &Value,
) -> Result<Value, ArtifactServiceError> {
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
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "content for kind '{}' must be a JSON object (stringified JSON did not parse to an object). Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
            Err(err) => {
                return Err(ArtifactServiceError::InvalidInput(format!(
                    "content for kind '{}' must be a JSON object (failed to parse stringified JSON: {err}). Minimal valid example: {}",
                    kind.as_str(),
                    minimal_content_example(kind)
                )));
            }
        }
    }
    Ok(raw.clone())
}

pub fn normalize_table_columns(columns: &mut Vec<Value>) {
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

pub fn normalize_rich_block(block: &mut Value, depth: usize) -> Result<(), ArtifactServiceError> {
    if depth >= MAX_RICH_BLOCK_NORMALIZE_DEPTH {
        return Ok(());
    }
    let Some(obj) = block.as_object_mut() else {
        return Ok(());
    };
    validate_block_faded(obj, "content.blocks")?;
    let raw_block_type = obj
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let block_type =
        hub_contracts::flow::normalize_rich_block_type_alias(&raw_block_type).to_string();
    if raw_block_type != block_type && !raw_block_type.is_empty() {
        obj.insert("type".into(), Value::String(block_type.clone()));
    }
    if block_type == "table" {
        if let Some(cols) = obj.get_mut("columns").and_then(Value::as_array_mut) {
            normalize_table_columns(cols);
        }
        return Ok(());
    }
    if block_type == "sketch" {
        hub_contracts::sketch::validate_and_normalize_sketch_block(block, "content.blocks")?;
        return Ok(());
    }
    if block_type == "flow" {
        hub_contracts::flow::validate_and_normalize_flow_block(block, "content.blocks")?;
        return Ok(());
    }
    if block_type == "callout" {
        hub_contracts::graph::normalize_callout_block(block);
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

pub fn build_markdown_state(
    title: &str,
    content: &Value,
    summary: Option<&str>,
) -> Result<Value, ArtifactServiceError> {
    let md = content
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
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

pub fn build_html_view_and_state(
    title: &str,
    artifact_id: &str,
    version: u32,
    content: &Value,
    summary: Option<&str>,
    source_url: Option<&str>,
    source_path: Option<&str>,
) -> Result<(String, Value), ArtifactServiceError> {
    let html = content
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            ArtifactServiceError::InvalidInput(format!(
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

pub fn build_pr_state(
    title: &str,
    content: &Value,
    summary_override: Option<&str>,
    source_url_override: Option<&str>,
) -> Result<(Value, Option<String>), ArtifactServiceError> {
    let obj = content.as_object().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!(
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
            ArtifactServiceError::InvalidInput(format!(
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

pub fn build_rich_state(
    title: &str,
    content: &Value,
    summary: Option<&str>,
    source_path: Option<&str>,
) -> Result<Value, ArtifactServiceError> {
    let example = minimal_content_example(WidgetArtifactKind::Rich);
    let obj = content.as_object().ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!(
            "content for kind 'rich' must be a SchemaCard body object. Minimal valid example: {example}"
        ))
    })?;
    let blocks = obj.get("blocks").and_then(Value::as_array).ok_or_else(|| {
        ArtifactServiceError::InvalidInput(format!(
            "content for kind 'rich' must include a non-empty 'blocks' array. Minimal valid example: {example}"
        ))
    })?;
    if blocks.is_empty() || !blocks.iter().all(Value::is_object) {
        return Err(ArtifactServiceError::InvalidInput(format!(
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
